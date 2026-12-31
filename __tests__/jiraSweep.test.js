const { runJiraSweep, _internals } = require('../src/sweep/jira');

const INST = 'ari:cloud:ecosystem::installation/11111111-2222-3333-4444-555555555555';
const CLOUD = 'cccccccc-dddd-eeee-ffff-000000000000';
const API = `https://api.atlassian.com/ex/jira/${CLOUD}`;

function issue(n) {
  return { id: String(10000 + n), key: `PAY-${n}`, fields: { summary: `Issue ${n}`, description: 'not kept', issuetype: { name: 'Task' }, status: { name: 'Open', statusCategory: { key: 'new' } }, updated: '2026-12-31T10:00:00.000+0000' } };
}

function event(o = {}) {
  return { mode: 'jira', installationId: INST, cloudId: CLOUD, apiBaseUrl: API, token: 'tok-secret-123', windowHours: 2, ...o };
}

test('pages through the search and queues one message per issue, in batches of 10', async () => {
  const calls = [];
  const batches = [];
  const pages = [
    { issues: Array.from({ length: 15 }, (_, i) => issue(i)), nextPageToken: 'p2', isLast: false },
    { issues: [issue(20)], isLast: true },
  ];
  const stats = await runJiraSweep(event(), {}, {
    search: async args => { calls.push(args); return pages[calls.length - 1]; },
    sendBatch: async m => { batches.push(m); },
  });
  expect(stats).toEqual({ issues: 16, pages: 2, stoppedEarly: false });
  expect(calls.map(c => c.nextPageToken)).toEqual([null, 'p2']);
  expect(calls[0]).toMatchObject({ apiBaseUrl: API, token: 'tok-secret-123', jql: 'updated >= "-2h" ORDER BY updated ASC' });
  expect(batches.map(b => b.length)).toEqual([10, 5, 1]);
  const m = batches[0][0];
  expect(m).toEqual({ version: 1, type: 'jira_issue', source: 'sweep', deliveryId: null, installationId: INST, cloudId: CLOUD,
    issue: { id: '10000', key: 'PAY-0', summary: 'Issue 0', issueType: 'Task', statusName: 'Open', statusCategory: 'new', parentKey: null, updatedAt: '2026-12-31T10:00:00.000Z', deleted: false } });
  expect(JSON.stringify(batches)).not.toContain('not kept');
  expect(JSON.stringify(batches)).not.toContain('tok-secret-123');
});

test('the daily pass searches 90 days and marks messages as backfill', () => {
  expect(_internals.jqlFor({ windowDays: 90 })).toEqual({ jql: 'updated >= "-90d" ORDER BY updated ASC', source: 'backfill' });
  expect(() => _internals.jqlFor({ windowDays: 9999 })).toThrow();
});

test('refuses a non-Atlassian address or a missing token without searching', async () => {
  const search = jest.fn();
  await expect(runJiraSweep(event({ apiBaseUrl: 'https://evil.example.com' }), {}, { search })).rejects.toThrow(/Atlassian/);
  await expect(runJiraSweep(event({ token: '' }), {}, { search })).rejects.toThrow(/token/);
  await expect(runJiraSweep(event({ installationId: '77' }), {}, { search })).rejects.toThrow(/installationId/);
  expect(search).not.toHaveBeenCalled();
});

test('stops cleanly near the time limit', async () => {
  const stats = await runJiraSweep(event(), { getRemainingTimeInMillis: () => 10_000 }, { search: jest.fn(), sendBatch: jest.fn() });
  expect(stats.stoppedEarly).toBe(true);
});
