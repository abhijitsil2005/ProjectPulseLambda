const crypto = require('crypto');
const env = require('../config/env');

// Installation tokens from the Agiteq ProjectPulse GitHub App. A token lasts
// one hour; each is cached until 5 minutes before it expires so one sync run
// doesn't mint a token per request.
//
// Needs GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY (keep the key in AWS
// Secrets Manager or the Lambda's encrypted environment, never in the repo).

const tokenCache = new Map();

function isAppConfigured() {
  return !!(env.githubApp.appId && env.githubApp.privateKey);
}

function base64url(input) {
  return Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

// RS256 JWT identifying the app itself. GitHub allows at most 10 minutes;
// iat is backdated 60s for clock drift.
function createAppJwt(now = Math.floor(Date.now() / 1000)) {
  if (!isAppConfigured()) throw new Error('GitHub App is not configured (GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY)');
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: String(env.githubApp.appId) }));
  const signature = crypto
    .sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), env.githubApp.privateKey)
    .toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${header}.${payload}.${signature}`;
}

async function getInstallationToken(installationId, { fetchImpl = fetch, now = Date.now() } = {}) {
  const key = String(installationId);
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt - 5 * 60 * 1000 > now) return cached.token;

  const baseUrl = (env.github.baseUrl || 'https://api.github.com').replace(/\/$/, '');
  const res = await fetchImpl(`${baseUrl}/app/installations/${encodeURIComponent(key)}/access_tokens`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${createAppJwt()}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Agiteq-ProjectPulse',
    },
  });
  if (!res.ok) {
    throw new Error(`GitHub refused an installation token for installation ${key} (${res.status})`);
  }
  const data = await res.json();
  tokenCache.set(key, { token: data.token, expiresAt: Date.parse(data.expires_at) });
  return data.token;
}

function clearTokenCache() {
  tokenCache.clear();
}

module.exports = { isAppConfigured, createAppJwt, getInstallationToken, clearTokenCache };
