// GitHub App sign-in for the sweep: an app JWT signed with the private key
// (kept in Secrets Manager), and one-hour installation tokens made from it.
// The sweep reads GitHub only; it has no database access at all.
const crypto = require('crypto');

const KEY_TTL_MS = 5 * 60 * 1000;
let keyCache = null;
const tokenCache = new Map();
let smClient = null;

function base64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function defaultFetchSecret(arn) {
  if (!arn) throw new Error('GITHUB_APP_PRIVATE_KEY_SECRET_ARN is not set');
  const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
  smClient = smClient || new SecretsManagerClient({});
  const out = await smClient.send(new GetSecretValueCommand({ SecretId: arn }));
  return out.SecretString;
}

// The key is stored on one line with literal "\n", as Elastic Beanstalk
// needs it; turn those back into line breaks.
async function getPrivateKey({ now = Date.now(), fetchSecret = defaultFetchSecret } = {}) {
  if (keyCache && keyCache.expires > now) return keyCache.value;
  const raw = await fetchSecret(process.env.GITHUB_APP_PRIVATE_KEY_SECRET_ARN);
  const value = String(raw || '').replace(/\\n/g, '\n');
  keyCache = { value, expires: now + KEY_TTL_MS };
  return value;
}

// RS256 JWT for the app itself. GitHub allows at most 10 minutes; iat is
// backdated 60 s for clock drift.
function createAppJwt(appId, privateKey, now = Math.floor(Date.now() / 1000)) {
  if (!appId || !privateKey) throw new Error('GitHub App id or private key missing');
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: String(appId) }));
  const sig = base64url(crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey));
  return `${header}.${payload}.${sig}`;
}

async function appJwt(deps = {}) {
  return createAppJwt(process.env.GITHUB_APP_ID, await getPrivateKey(deps));
}

async function installationToken(installationId, { request, now = Date.now(), ...deps } = {}) {
  const key = String(installationId);
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt - 5 * 60 * 1000 > now) return cached.token;
  const data = await request(`/app/installations/${encodeURIComponent(key)}/access_tokens`, {
    method: 'POST',
    token: await appJwt(deps),
  });
  tokenCache.set(key, { token: data.body.token, expiresAt: Date.parse(data.body.expires_at) });
  return data.body.token;
}

function clearCaches() {
  keyCache = null;
  tokenCache.clear();
}

module.exports = { getPrivateKey, createAppJwt, appJwt, installationToken, clearCaches };
