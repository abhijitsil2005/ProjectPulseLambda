function load(queryImpl) {
  jest.resetModules();
  const calls = [];
  jest.doMock('../src/db/pool', () => ({
    getPool: () => ({ query: async (sql, params) => { calls.push(sql); return queryImpl(sql, params); } }),
  }));
  return { repo: require('../src/repositories/githubConnectionRepository'), calls };
}

describe('githubConnectionRepository', () => {
  it('reads the linked installation alongside the stored token', async () => {
    const { repo, calls } = load(async () => ({ rows: [{ id: 'c', github_token: null, installation_id: '99' }] }));
    const conn = await repo.getConnection('p1', { owner: 'acme', repo: 'web' });
    expect(conn.installation_id).toBe('99');
    expect(calls[0]).toMatch(/JOIN github_installations gi/);
    expect(calls[0]).toMatch(/gi\.removed_at IS NULL AND gi\.suspended_at IS NULL/);
  });

  it('still works before the ProjectPulse migration adds the installation tables', async () => {
    let first = true;
    const { repo, calls } = load(async () => {
      if (first) { first = false; const e = new Error('relation "github_installations" does not exist'); e.code = '42P01'; throw e; }
      return { rows: [{ id: 'c', github_token: 'ghp_old', installation_id: null }] };
    });
    const rows = await repo.listAllActiveConnections();
    expect(rows[0].github_token).toBe('ghp_old');
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatch(/NULL::bigint AS installation_id/);
  });

  it('does not hide other database errors', async () => {
    const { repo } = load(async () => { const e = new Error('connection refused'); e.code = 'ECONNREFUSED'; throw e; });
    await expect(repo.listAllActiveConnections()).rejects.toThrow('connection refused');
  });
});
