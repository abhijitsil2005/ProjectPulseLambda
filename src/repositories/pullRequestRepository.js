const { withProjectContext } = require('../db/pool');
const { findMatchingStatusName } = require('./prStatusRepository');

// prs intentionally allows multiple rows sharing (project_id, pr_number) —
// sync updates every non-deleted row matching that pair with the latest
// GitHub data, and only inserts a new row when none exist yet. Manual
// workflow fields (type, developer, sprints, task, etc.) are never touched.
// `status` only moves when a matching pr_statuses name was resolved
// upstream (COALESCE keeps whatever was already there otherwise).
const UPDATE_SQL = `
  UPDATE prs SET
    github_connection_id = $3,
    gh_pr_id = $4,
    title = $5,
    description = $6,
    repository = $7,
    github_author = $8,
    github_state = $9,
    is_draft = $10,
    is_merged = $11,
    raised_date = $12,
    github_updated_at = $13,
    merged_date = $14,
    closed_date = $15,
    source_branch = $16,
    target_branch = $17,
    github_url = $18,
    labels = $19::jsonb,
    commit_sha = $20,
    activity_types = $21::jsonb,
    status = COALESCE($22, status),
    github_synced_at = now()
  WHERE project_id = $1 AND pr_number = $2 AND deleted_at IS NULL
  RETURNING id
`;

const INSERT_SQL = `
  INSERT INTO prs (
    project_id, pr_number, github_connection_id, gh_pr_id, title, description,
    repository, github_author, github_state, is_draft, is_merged,
    raised_date, github_updated_at, merged_date, closed_date,
    source_branch, target_branch, github_url, labels, commit_sha, activity_types,
    status, github_synced_at
  ) VALUES (
    $1, $2, $3, $4, $5, $6,
    $7, $8, $9, $10, $11,
    $12, $13, $14, $15,
    $16, $17, $18, $19::jsonb, $20, $21::jsonb,
    $22, now()
  )
  RETURNING id
`;

// Additive only: inserts requested reviewers GitHub reports, never removes
// existing rows, since pr_reviewers doesn't distinguish manually-added
// reviewers from GitHub-derived ones.
const INSERT_REVIEWER_SQL = `
  INSERT INTO pr_reviewers (project_id, pr_id, reviewer_name)
  VALUES ($1, $2, $3)
  ON CONFLICT (pr_id, reviewer_name) DO NOTHING
`;

function buildParams(projectId, githubConnectionId, pr) {
  return [
    projectId,
    pr.number,
    githubConnectionId,
    pr.ghPrId,
    pr.title,
    pr.description,
    pr.repository,
    pr.author,
    pr.state,
    pr.draft,
    pr.merged,
    pr.createdAt,
    pr.updatedAt,
    pr.mergedAt,
    pr.closedAt,
    pr.sourceBranch,
    pr.targetBranch,
    pr.url,
    JSON.stringify(pr.labels),
    pr.commitSha,
    JSON.stringify(pr.activityTypes),
    pr.status,
  ];
}

// Returns the ids of every prs row written for this PR (one for a fresh
// insert, potentially several when duplicate pr_numbers already existed).
async function writePullRequest(client, projectId, githubConnectionId, pr) {
  const params = buildParams(projectId, githubConnectionId, pr);

  const updated = await client.query(UPDATE_SQL, params);
  if (updated.rowCount > 0) {
    return updated.rows.map((row) => row.id);
  }

  const inserted = await client.query(INSERT_SQL, params);
  return [inserted.rows[0].id];
}

/**
 * Writes a batch of mapped pull request records inside a single
 * RLS-scoped transaction (see withProjectContext), resolving each record's
 * `status` from its `statusCandidate` along the way. Returns the total
 * number of prs rows written (may exceed records.length if duplicate
 * pr_numbers existed and all were updated).
 */
async function upsertPullRequests(projectId, githubConnectionId, records) {
  if (records.length === 0) return 0;

  let rowsWritten = 0;
  const statusCache = new Map();

  await withProjectContext(projectId, async (client) => {
    for (const pr of records) {
      if (!statusCache.has(pr.statusCandidate)) {
        statusCache.set(pr.statusCandidate, await findMatchingStatusName(client, pr.statusCandidate));
      }
      pr.status = statusCache.get(pr.statusCandidate);

      const prIds = await writePullRequest(client, projectId, githubConnectionId, pr);
      rowsWritten += prIds.length;

      for (const prId of prIds) {
        for (const reviewerName of pr.requestedReviewers) {
          await client.query(INSERT_REVIEWER_SQL, [projectId, prId, reviewerName]);
        }
      }
    }
  });

  return rowsWritten;
}

module.exports = { upsertPullRequests };
