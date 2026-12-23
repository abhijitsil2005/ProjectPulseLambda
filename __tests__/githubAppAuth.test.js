const crypto = require('crypto');

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

function load(env = {}) {
  jest.resetModules();
  Object.assign(process.env, { DB_HOST: 'h', DB_NAME: 'd', DB_USER: 'u', DB_PASSWORD: 'p' });
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  Object.assign(process.env, env);
  return require('../src/services/githubAppAuth');
}

const APP_ENV = { GITHUB_APP_ID: '12345', GITHUB_APP_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n') };

function decode(part) {
  return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
}

describe('githubAppAuth', () => {
  afterAll(() => {
    delete process.env.GITHUB_APP_ID;
    delete process.env.GITHUB_APP_PRIVATE_KEY;
  });

  it('is off until both the app id and private key are set', () => {
    expect(load().isAppConfigured()).toBe(false);
    expect(load({ GITHUB_APP_ID: '1' }).isAppConfigured()).toBe(false);
    expect(load(APP_ENV).isAppConfigured()).toBe(true);
  });

  it('signs an RS256 app JWT that the public key verifies', () => {
    const auth = load(APP_ENV);
    const now = 1800000000;
    const [h, p, s] = auth.createAppJwt(now).split('.');
    expect(decode(h)).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = decode(p);
    expect(claims.iss).toBe('12345');
    expect(claims.exp - now).toBeLessThanOrEqual(600);
    const sig = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    expect(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, sig)).toBe(true);
  });

  it('caches an installation token until 5 minutes before it expires', async () => {
    const auth = load(APP_ENV);
    let calls = 0;
    const fetchImpl = async (url, opts) => {
      calls += 1;
      expect(url).toBe('https://api.github.com/app/installations/42/access_tokens');
      expect(opts.method).toBe('POST');
      return { ok: true, json: async () => ({ token: `ghs_${calls}`, expires_at: new Date(Date.now() + 3600000).toISOString() }) };
    };
    await expect(auth.getInstallationToken(42, { fetchImpl })).resolves.toBe('ghs_1');
    await expect(auth.getInstallationToken(42, { fetchImpl })).resolves.toBe('ghs_1');
    expect(calls).toBe(1);
    await expect(auth.getInstallationToken(42, { fetchImpl, now: Date.now() + 56 * 60000 })).resolves.toBe('ghs_2');
  });

  it('reports a refused installation token without leaking the response body', async () => {
    const auth = load(APP_ENV);
    const fetchImpl = async () => ({ ok: false, status: 404, json: async () => ({}) });
    await expect(auth.getInstallationToken(7, { fetchImpl })).rejects.toThrow('installation 7 (404)');
  });
});
