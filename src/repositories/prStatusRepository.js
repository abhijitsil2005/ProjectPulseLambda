/**
 * Finds a project's configured pr_statuses row whose name case-insensitively
 * matches `candidateName` (e.g. "Merged", derived from a GitHub PR's state).
 * Returns the row's exact name (to preserve the tenant's configured casing),
 * or undefined if the project has no matching status.
 *
 * Must run on a client already inside a withProjectContext transaction —
 * pr_statuses is row-level-security scoped to current_project_id().
 */
async function findMatchingStatusName(client, candidateName) {
  if (!candidateName) return undefined;

  const { rows } = await client.query(
    `SELECT name FROM pr_statuses
     WHERE deleted_at IS NULL AND lower(name) = lower($1)
     LIMIT 1`,
    [candidateName]
  );

  return rows[0]?.name;
}

module.exports = { findMatchingStatusName };
