const crypto = require('crypto');
const { runSweep } = require('../src/sweep/handler');
const { nextLink, makeRequest } = require('../src/sweep/github');
const { createAppJwt, getPrivateKey, clearCaches } = require('../src/sweep/appAuth');
const { parseMessage } = require('../test-fixtures/processor-contract');

process.env.LOG_LEVEL = 'error';

const NOW = Date.parse('2026-12-28T12:00:00Z');

function pr(number, updatedAt, extra = {}) {
  return {
    id: 1000 + number, number, title: `PR ${number}`, body: 'b', state: 'open', draft: false,
    created_at: '2026-12-01T00:00:00Z', updated_at: updatedAt, merged_at: null, closed_at: null,
    head: { ref: 'f', sha: 'abc' }, base: { ref: 'main' }, html_url: `https://github.com/acme/web/pull/${number}`,
    user: { login: 'dev1' }, labels: [], requested_reviewers: [], ...extra,
  };
}

// A fake GitHub: routes keyed by path (query string included).
function fakeGithub(routes) {
  const calls = [];
  const request = async (path, opts = {}) => {
    calls.push({ path, token: opts.token });
    const r = routes[path];
    if (!r) throw Object.assign(new Error(`no route ${path}`), { status: 404 });
    return typeof r === 'function' ? r() : r;
  };
  return { request, calls };
}

const pullsPath = repo => `/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=100`;

function deps(routes, extra = {}) {
  const gh = fakeGithub(routes);
  const sent = [];
  return {
    gh,
    sent,
    deps: {
      request: gh.request,
      sendBatch: async batch => { expect(batch.length).toBeLessThanOrEqual(10); sent.push(...batch); },
      appJwt: async () => 'app-jwt',
      installationToken: async id => `token-${id}`,
      now: NOW,
      ...extra,
    },
  };
}

test('the hourly catch-up queues pull requests updated in the window, for every active installation', async () => {
  const { gh, sent, deps: d } = deps({
    '/app/installations?per_page=100': { body: [{ id: 1 }, { id: 2, suspended_at: '2026-12-01T00:00:00Z' }] },
    '/installation/repositories?per_page=100': { body: { repositories: [{ id: 55, full_name: 'acme/web' }] } },
    [pullsPath('acme/web')]: { body: [pr(3, '2026-12-28T11:30:00Z'), pr(2, '2026-12-28T10:30:00Z'), pr(1, '2026-12-20T00:00:00Z')] },
  });
  const stats = await runSweep({ windowHours: 2 }, {}, d);
  expect(stats).toMatchObject({ installations: 1, skippedInstallations: 1, repos: 1, pullRequests: 2, stoppedEarly: false });
  expect(sent.map(m => m.pullRequest.number)).toEqual([3, 2]);
  expect(sent[0]).toMatchObject({ source: 'sweep', installationId: 1, repository: { id: 55, fullName: 'acme/web' } });
  // The suspended installation was never asked for a token or repos.
  expect(gh.calls.filter(c => c.token === 'token-2')).toHaveLength(0);
  // App JWT only for listing installations; installation token for the rest.
  expect(gh.calls[0]).toEqual({ path: '/app/installations?per_page=100', token: 'app-jwt' });
  expect(gh.calls.slice(1).every(c => c.token === 'token-1')).toBe(true);
});

test('every queued message passes the processor contract', async () => {
  const { sent, deps: d } = deps({
    '/app/installations?per_page=100': { body: [{ id: 1 }] },
    '/installation/repositories?per_page=100': { body: { repositories: [{ id: 55, full_name: 'acme/web' }] } },
    [pullsPath('acme/web')]: { body: [pr(1, '2026-12-28T11:00:00Z', { state: 'closed', merged_at: '2026-12-28T11:00:00Z', closed_at: '2026-12-28T11:00:00Z', requested_reviewers: [{ login: 'rev1' }], labels: [{ name: 'bug' }] })] },
  });
  await runSweep({ windowDays: 90 }, {}, d);
  expect(sent).toHaveLength(1);
  const parsed = parseMessage(JSON.stringify(sent[0]));
  expect(parsed.pullRequest).toMatchObject({ merged: true, labels: ['bug'], requestedReviewers: ['rev1'] });
  expect(parsed.source).toBe('backfill');
});

test('pages are followed until a page reaches past the window, and sent in batches of 10', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => pr(200 - i, '2026-12-27T00:00:00Z'));
  const page2 = [pr(100, '2026-12-26T00:00:00Z'), pr(99, '2026-01-01T00:00:00Z')];
  const { gh, sent, deps: d } = deps({
    '/app/installations?per_page=100': { body: [{ id: 1 }] },
    '/installation/repositories?per_page=100': { body: { repositories: [{ id: 55, full_name: 'acme/web' }] } },
    [pullsPath('acme/web')]: { body: page1, next: 'https://api.github.com/page2' },
    'https://api.github.com/page2': { body: page2, next: 'https://api.github.com/page3' },
  });
  const stats = await runSweep({ windowDays: 30 }, {}, d);
  expect(stats.pullRequests).toBe(101);
  expect(sent).toHaveLength(101);
  expect(gh.calls.some(c => c.path.endsWith('page3'))).toBe(false);
});

test('a single-repo backfill reads only that repo', async () => {
  const { gh, sent, deps: d } = deps({
    '/installation/repositories?per_page=100': { body: { repositories: [{ id: 55, full_name: 'acme/web' }, { id: 56, full_name: 'acme/api' }] } },
    [pullsPath('acme/web')]: { body: [pr(1, '2026-12-27T00:00:00Z')] },
  });
  const stats = await runSweep({ windowDays: 90, installationId: 1, repository: 'Acme/Web' }, {}, d);
  expect(stats.repos).toBe(1);
  expect(sent).toHaveLength(1);
  expect(gh.calls.some(c => c.path.startsWith('/app/installations'))).toBe(false);
  await expect(runSweep({ windowDays: 90, repository: 'acme/web' }, {}, d)).rejects.toThrow(/installationId/);
  await expect(runSweep({ windowDays: 90, installationId: 1, repository: '../x' }, {}, d)).rejects.toThrow();
});

test('one failing repo does not stop the others', async () => {
  const { sent, deps: d } = deps({
    '/app/installations?per_page=100': { body: [{ id: 1 }] },
    '/installation/repositories?per_page=100': { body: { repositories: [{ id: 1, full_name: 'acme/gone' }, { id: 2, full_name: 'acme/web' }] } },
    [pullsPath('acme/web')]: { body: [pr(1, '2026-12-28T11:00:00Z')] },
  });
  const stats = await runSweep({ windowHours: 2 }, {}, d);
  expect(stats.failedRepos).toBe(1);
  expect(sent).toHaveLength(1);
});

test('it stops cleanly when the Lambda is about to run out of time', async () => {
  const { deps: d } = deps({
    '/app/installations?per_page=100': { body: [{ id: 1 }] },
    '/installation/repositories?per_page=100': { body: { repositories: [{ id: 2, full_name: 'acme/web' }] } },
  });
  const stats = await runSweep({ windowHours: 2 }, { getRemainingTimeInMillis: () => 30_000 }, d);
  expect(stats.stoppedEarly).toBe(true);
  expect(stats.repos).toBe(0);
});

test('window settings are checked', async () => {
  const { deps: d } = deps({});
  await expect(runSweep({ windowDays: 400 }, {}, d)).rejects.toThrow(/range/);
  await expect(runSweep({ windowHours: -1 }, {}, d)).rejects.toThrow(/range/);
});

test('the client sends tokens only to the GitHub API, retries once on a server error, and reads the next page link', async () => {
  let n = 0;
  const fetchImpl = async () => {
    n += 1;
    if (n === 1) return { ok: false, status: 502, headers: new Map(), json: async () => ({}) };
    return { ok: true, status: 200, headers: new Map([['link', '<https://api.github.com/x?page=2>; rel="next"']]), json: async () => ([1]) };
  };
  const request = makeRequest({ fetchImpl, sleep: async () => {} });
  const out = await request('/x', { token: 't' });
  expect(n).toBe(2);
  expect(out.next).toBe('https://api.github.com/x?page=2');
  await expect(request('https://evil.example/steal', { token: 't' })).rejects.toThrow(/host/);
  expect(nextLink('<https://a/1>; rel="prev", <https://a/3>; rel="next"')).toBe('https://a/3');
});

test('the private key comes from Secrets Manager with line breaks restored, and signs a valid app JWT', async () => {
  clearCaches();
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).replace(/\n/g, '\\n');
  const key = await getPrivateKey({ fetchSecret: async () => pem });
  expect(key).toContain('\n');
  const jwt = createAppJwt('6356242', key, 1_800_000_000);
  const [h, p, s] = jwt.split('.');
  expect(JSON.parse(Buffer.from(p, 'base64url'))).toEqual({ iat: 1_800_000_000 - 60, exp: 1_800_000_000 + 540, iss: '6356242' });
  expect(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, 'base64url'))).toBe(true);
});
