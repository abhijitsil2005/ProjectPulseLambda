// A pull request from GitHub's list API, as a message-contract v1 message
// (ProjectPulse-DBWriter-Lambda docs/message-contract.md). The list API has
// merged_at but no "merged" flag.
const MAX_BODY = 65536;

function pullToMessage(pr, { installationId, repository, source }) {
  return {
    version: 1,
    type: 'pull_request',
    source,
    deliveryId: null,
    installationId,
    repository: { id: repository.id, fullName: repository.full_name },
    pullRequest: {
      id: pr.id,
      number: pr.number,
      title: pr.title ?? null,
      body: typeof pr.body === 'string' ? pr.body.slice(0, MAX_BODY) : null,
      state: pr.state,
      draft: Boolean(pr.draft),
      merged: Boolean(pr.merged_at),
      createdAt: pr.created_at,
      updatedAt: pr.updated_at,
      mergedAt: pr.merged_at ?? null,
      closedAt: pr.closed_at ?? null,
      headRef: pr.head?.ref ?? null,
      baseRef: pr.base?.ref ?? null,
      headSha: pr.head?.sha ?? null,
      htmlUrl: pr.html_url ?? null,
      author: pr.user?.login ?? null,
      labels: (pr.labels || []).map(l => l.name).filter(Boolean),
      requestedReviewers: (pr.requested_reviewers || []).map(u => u.login).filter(Boolean),
    },
  };
}

module.exports = { pullToMessage };
