// Candidate pr_statuses name derived from a GitHub PR's state, in priority
// order most-specific first. Draft/merged take precedence over plain open/closed.
function deriveStatusCandidate({ state, draft, merged }) {
  if (draft) return 'Draft';
  if (merged) return 'Merged';
  return state === 'closed' ? 'Closed' : 'Open';
}

/**
 * Maps a GitHub REST "get pull request" response (plus its timeline event
 * types) into the flat shape the `prs` table upsert expects.
 */
function mapPullRequestToRecord(pr, activityTypes = []) {
  const draft = Boolean(pr.draft);
  const merged = Boolean(pr.merged_at);

  return {
    ghPrId: pr.id,
    number: pr.number,
    title: pr.title,
    description: pr.body || null,
    repository: pr.base?.repo?.full_name || null,
    author: pr.user?.login || null,
    state: pr.state,
    draft,
    merged,
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    mergedAt: pr.merged_at,
    closedAt: pr.closed_at,
    sourceBranch: pr.head?.ref || null,
    targetBranch: pr.base?.ref || null,
    url: pr.html_url,
    labels: (pr.labels || []).map((label) => label.name),
    requestedReviewers: (pr.requested_reviewers || []).map((reviewer) => reviewer.login),
    commitSha: pr.head?.sha || null,
    activityTypes,
    statusCandidate: deriveStatusCandidate({ state: pr.state, draft, merged }),
  };
}

module.exports = { mapPullRequestToRecord, deriveStatusCandidate };
