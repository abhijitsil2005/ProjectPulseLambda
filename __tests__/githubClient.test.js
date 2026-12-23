function load(env = {}) {
  jest.resetModules();
  Object.assign(process.env, { DB_HOST: 'h', DB_NAME: 'd', DB_USER: 'u', DB_PASSWORD: 'p' });
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  Object.assign(process.env, env);
  const created = [];
  jest.doMock('@octokit/rest', () => ({ Octokit: jest.fn().mockImplementation((opts) => { created.push(opts); return { opts }; }) }));
  return { client: require('../src/services/githubClient'), created };
}

const APP_ENV = { GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: 'pem' };

describe('createGithubClientForConnection', () => {
  afterAll(() => {
    delete process.env.GITHUB_APP_ID;
    delete process.env.GITHUB_APP_PRIVATE_KEY;
  });

  it('keeps using the stored token for a connection without an installation', async () => {
    const { client, created } = load(APP_ENV);
    const getToken = jest.fn();
    await client.createGithubClientForConnection({ id: 'a', github_token: 'ghp_old', installation_id: null }, { getToken });
    expect(getToken).not.toHaveBeenCalled();
    expect(created[0].auth).toBe('ghp_old');
  });

  it('uses an installation token when the repo is linked through the GitHub App', async () => {
    const { client, created } = load(APP_ENV);
    const getToken = jest.fn().mockResolvedValue('ghs_new');
    await client.createGithubClientForConnection({ id: 'a', github_token: 'ghp_old', installation_id: '99' }, { getToken });
    expect(getToken).toHaveBeenCalledWith('99');
    expect(created[0].auth).toBe('ghs_new');
  });

  it('falls back to the stored token when the app keys are not set on this service', async () => {
    const { client, created } = load();
    const getToken = jest.fn();
    await client.createGithubClientForConnection({ id: 'a', github_token: 'ghp_old', installation_id: '99' }, { getToken });
    expect(getToken).not.toHaveBeenCalled();
    expect(created[0].auth).toBe('ghp_old');
  });

  it('explains what is missing when a connection has no way in', async () => {
    const { client } = load();
    await expect(client.createGithubClientForConnection({ id: 'a', github_token: null, installation_id: '99' }))
      .rejects.toThrow('GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY');
    await expect(client.createGithubClientForConnection({ id: 'b', github_token: null, installation_id: null }))
      .rejects.toThrow('neither a GitHub token nor a GitHub App installation');
  });
});
