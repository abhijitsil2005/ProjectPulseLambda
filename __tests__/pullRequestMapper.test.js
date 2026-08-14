const { mapPullRequestToRecord, deriveStatusCandidate } = require('../src/services/pullRequestMapper');

describe('mapPullRequestToRecord', () => {
  const samplePr = {
    id: 987654,
    number: 42,
    title: 'Fix login bug',
    body: 'Fixes the login redirect loop.',
    base: { repo: { full_name: 'acme/widgets' }, ref: 'main' },
    head: { ref: 'feature/login', sha: 'abc123' },
    user: { login: 'octocat' },
    state: 'closed',
    draft: false,
    merged_at: '2026-01-15T10:00:00Z',
    created_at: '2026-01-10T09:00:00Z',
    updated_at: '2026-01-15T10:00:00Z',
    closed_at: '2026-01-15T10:00:00Z',
    html_url: 'https://github.com/acme/widgets/pull/42',
    labels: [{ name: 'bug' }, { name: 'priority:high' }],
    requested_reviewers: [{ login: 'reviewer-one' }],
  };

  it('maps all required fields', () => {
    const record = mapPullRequestToRecord(samplePr, ['opened', 'labeled', 'merged']);
    expect(record).toEqual({
      ghPrId: 987654,
      number: 42,
      title: 'Fix login bug',
      description: 'Fixes the login redirect loop.',
      repository: 'acme/widgets',
      author: 'octocat',
      state: 'closed',
      draft: false,
      merged: true,
      createdAt: '2026-01-10T09:00:00Z',
      updatedAt: '2026-01-15T10:00:00Z',
      mergedAt: '2026-01-15T10:00:00Z',
      closedAt: '2026-01-15T10:00:00Z',
      sourceBranch: 'feature/login',
      targetBranch: 'main',
      url: 'https://github.com/acme/widgets/pull/42',
      labels: ['bug', 'priority:high'],
      requestedReviewers: ['reviewer-one'],
      commitSha: 'abc123',
      activityTypes: ['opened', 'labeled', 'merged'],
      statusCandidate: 'Merged',
    });
  });

  it('treats a PR without merged_at as not merged', () => {
    const record = mapPullRequestToRecord({ ...samplePr, merged_at: null }, []);
    expect(record.merged).toBe(false);
  });

  it('defaults labels/reviewers to empty arrays when absent', () => {
    const { labels, requested_reviewers, ...rest } = samplePr;
    const record = mapPullRequestToRecord(rest, []);
    expect(record.labels).toEqual([]);
    expect(record.requestedReviewers).toEqual([]);
  });
});

describe('deriveStatusCandidate', () => {
  it('prioritizes draft over everything else', () => {
    expect(deriveStatusCandidate({ state: 'closed', draft: true, merged: true })).toBe('Draft');
  });

  it('prioritizes merged over plain closed', () => {
    expect(deriveStatusCandidate({ state: 'closed', draft: false, merged: true })).toBe('Merged');
  });

  it('maps closed-and-unmerged to Closed', () => {
    expect(deriveStatusCandidate({ state: 'closed', draft: false, merged: false })).toBe('Closed');
  });

  it('maps open to Open', () => {
    expect(deriveStatusCandidate({ state: 'open', draft: false, merged: false })).toBe('Open');
  });
});
