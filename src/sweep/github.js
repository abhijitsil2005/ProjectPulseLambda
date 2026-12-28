// A small GitHub REST client for the sweep: one retry on a server error,
// a wait when GitHub asks for one, and paging by the Link header.
const API = (process.env.GITHUB_API_BASE_URL || 'https://api.github.com').replace(/\/$/, '');

class GithubError extends Error {
  constructor(status, path) {
    super(`GitHub ${path} failed with ${status}`);
    this.status = status;
  }
}

function nextLink(link) {
  if (!link) return null;
  const m = link.split(',').map(s => s.trim()).find(s => s.endsWith('rel="next"'));
  return m ? m.slice(m.indexOf('<') + 1, m.indexOf('>')) : null;
}

function makeRequest({ fetchImpl = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  return async function request(pathOrUrl, { method = 'GET', token } = {}) {
    const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `${API}${pathOrUrl}`;
    // Only ever send a token to GitHub's own API host.
    if (!url.startsWith(`${API}/`)) throw new Error('Refusing to call a host other than the GitHub API');
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetchImpl(url, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'Agiteq-ProjectPulse-Sweep',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const retryAfter = Number(res.headers.get('retry-after'));
      if ((res.status >= 500 || ((res.status === 403 || res.status === 429) && retryAfter)) && attempt === 0) {
        await sleep(Math.min((retryAfter || 2) * 1000, 30_000));
        continue;
      }
      if (!res.ok) throw new GithubError(res.status, new URL(url).pathname);
      return {
        body: await res.json(),
        next: nextLink(res.headers.get('link')),
        remaining: Number(res.headers.get('x-ratelimit-remaining') ?? NaN),
      };
    }
    throw new GithubError(503, new URL(url).pathname);
  };
}

async function listInstallations(request, appJwt) {
  const all = [];
  let next = '/app/installations?per_page=100';
  while (next) {
    const page = await request(next, { token: appJwt });
    all.push(...page.body);
    next = page.next;
  }
  return all;
}

async function listInstallationRepos(request, token) {
  const all = [];
  let next = '/installation/repositories?per_page=100';
  while (next) {
    const page = await request(next, { token });
    all.push(...(page.body.repositories || []));
    next = page.next;
  }
  return all;
}

/**
 * Pull requests in one repo updated at or after `sinceIso`, newest first.
 * Lists by update time (not the search API, which allows only 30 calls a
 * minute) and stops at the first page that reaches past the window.
 * Calls onPage(prs) for each page, so messages go out as pages arrive.
 */
async function forEachPullUpdatedSince(request, token, fullName, sinceIso, onPage) {
  const since = Date.parse(sinceIso);
  let next = `/repos/${fullName}/pulls?state=all&sort=updated&direction=desc&per_page=100`;
  let count = 0;
  while (next) {
    const page = await request(next, { token });
    const fresh = page.body.filter(pr => Date.parse(pr.updated_at) >= since);
    if (fresh.length) {
      await onPage(fresh);
      count += fresh.length;
    }
    if (fresh.length < page.body.length) break;
    if (Number.isFinite(page.remaining) && page.remaining < 50) {
      throw Object.assign(new Error(`GitHub rate limit nearly used up for ${fullName}`), { code: 'RATE_LIMIT_LOW' });
    }
    next = page.next;
  }
  return count;
}

module.exports = { makeRequest, listInstallations, listInstallationRepos, forEachPullUpdatedSince, nextLink, GithubError };
