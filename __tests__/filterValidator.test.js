const { validateFilters, ValidationError } = require('../src/validators/filterValidator');

describe('validateFilters', () => {
  it('applies defaults and normalizes an empty status', () => {
    const result = validateFilters({ fromDate: '2026-01-01', toDate: '2026-01-31' });
    expect(result).toEqual({
      dateRangeField: 'updated',
      fromDate: '2026-01-01',
      toDate: '2026-01-31',
      status: undefined,
      searchText: undefined,
      sourceBranch: undefined,
      targetBranch: undefined,
    });
  });

  it('accepts a valid full filter set', () => {
    const result = validateFilters({
      dateRangeField: 'merged',
      fromDate: '2026-01-01',
      toDate: '2026-01-31',
      status: 'MERGED',
      searchText: '  fix login bug  ',
      sourceBranch: 'feature/login',
      targetBranch: 'main',
    });
    expect(result.dateRangeField).toBe('merged');
    expect(result.status).toBe('merged');
    expect(result.searchText).toBe('fix login bug');
  });

  it('rejects an invalid dateRangeField', () => {
    expect(() => validateFilters({ dateRangeField: 'bogus', fromDate: '2026-01-01', toDate: '2026-01-31' })).toThrow(
      ValidationError
    );
  });

  it('rejects missing fromDate/toDate', () => {
    expect(() => validateFilters({})).toThrow(ValidationError);
  });

  it('rejects fromDate after toDate', () => {
    expect(() => validateFilters({ fromDate: '2026-02-01', toDate: '2026-01-01' })).toThrow(ValidationError);
  });

  it('rejects an invalid status', () => {
    expect(() =>
      validateFilters({ fromDate: '2026-01-01', toDate: '2026-01-31', status: 'archived' })
    ).toThrow(ValidationError);
  });
});
