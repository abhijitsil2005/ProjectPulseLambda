const { getPool } = require('../db/pool');

/**
 * Looks up a project's stored GitHub connection (token/owner/repo).
 * When a project has multiple connections, pass owner+repo to disambiguate;
 * otherwise the project's sole active connection is used.
 */
async function getConnection(projectId, { owner, repo } = {}) {
  const pool = getPool();

  if (owner && repo) {
    const { rows } = await pool.query(
      `SELECT id, project_id, github_owner, github_repo, github_token
       FROM github_connections
       WHERE project_id = $1 AND github_owner = $2 AND github_repo = $3 AND is_active = true`,
      [projectId, owner, repo]
    );
    return rows[0] || null;
  }

  const { rows } = await pool.query(
    `SELECT id, project_id, github_owner, github_repo, github_token
     FROM github_connections
     WHERE project_id = $1 AND is_active = true
     ORDER BY created_at ASC`,
    [projectId]
  );

  if (rows.length > 1) {
    throw new Error(
      `Project ${projectId} has multiple active GitHub connections; specify owner and repo to disambiguate.`
    );
  }

  return rows[0] || null;
}

async function listAllActiveConnections() {
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT id, project_id, github_owner, github_repo, github_token
     FROM github_connections
     WHERE is_active = true`
  );
  return rows;
}

module.exports = { getConnection, listAllActiveConnections };
