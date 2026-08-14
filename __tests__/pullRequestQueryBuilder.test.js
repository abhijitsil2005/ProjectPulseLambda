const { buildSearchQuery } = require('../src/services/pullRequestQueryBuilder');
const { validateFilters } = require('../src/validators/filterValidator');

describe('buildSearchQuery', () => {
  it('builds a minimal query from just the required date range', () => {
    const filters = validateFilters({ fromDate: '2026-01-01', toDate: '2026-01-31' });
    const q = buildSearchQuery({ owner: 'acme', repo: 'widgets', filters });
    expect(q).toBe('repo:acme/widgets is:pr updated:2026-01-01..2026-01-31');
  });

  it('includes status, branches, and search text', () => {
    const filters = validateFilters({
      dateRangeField: 'merged',
      fromDate: '2026-01-01',
      toDate: '2026-01-31',
      status: 'merged',
      sourceBranch: 'feature/login',
      targetBranch: 'main',
      searchText: 'fix login bug',
    });
    const q = buildSearchQuery({ owner: 'acme', repo: 'widgets', filters });
    expect(q).toBe(
      'repo:acme/widgets is:pr merged:2026-01-01..2026-01-31 is:merged head:feature/login base:main "fix login bug" in:title,body'
    );
  });

  it('maps status "draft" to the draft:true qualifier instead of is:draft', () => {
    const filters = validateFilters({
      fromDate: '2026-01-01',
      toDate: '2026-01-31',
      status: 'draft',
    });
    const q = buildSearchQuery({ owner: 'acme', repo: 'widgets', filters });
    expect(q).toContain('draft:true');
    expect(q).not.toContain('is:draft');
  });

  it('does not quote single-word search text', () => {
    const filters = validateFilters({ fromDate: '2026-01-01', toDate: '2026-01-31', searchText: 'login' });
    const q = buildSearchQuery({ owner: 'acme', repo: 'widgets', filters });
    expect(q).toContain('login in:title,body');
    expect(q).not.toContain('"login"');
  });
});
