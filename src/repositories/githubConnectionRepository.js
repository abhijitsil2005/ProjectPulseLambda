const { getPool } = require('../db/pool');

const BASE_COLUMNS = 'id, project_id, github_owner, github_repo, github_token';

// The Agiteq ProjectPulse GitHub App installation covering this connection's
// repo, if the ProjectPulse app has verified and linked one (repos.installation_id,
// set by the ProjectPulse app only after it confirms which company the
// installation belongs to). Removed or suspended installations don't count.
const INSTALLATION_COLUMN = `(
  SELECT r.installation_id
  FROM repos r
  JOIN github_installations gi
    ON gi.installation_id = r.installation_id
   AND gi.removed_at IS NULL AND gi.suspended_at IS NULL
  WHERE r.project_id = github_connections.project_id
    AND r.provider = 'github'
    AND lower(r.full_name) = lower(github_connections.github_owner || '/' || github_connections.github_repo)
  LIMIT 1
) AS installation_id`;

// Until the ProjectPulse app's GitHub App migration has run, repos.installation_id
// and github_installations don't exist yet. Fall back to the token-only query
// then, so this service keeps working in either deploy order.
const MISSING_TABLE_OR_COLUMN = new Set(['42P01', '42703']);

async function queryWithInstallation(sql, params) {
  const pool = getPool();
  try {
    return await pool.query(sql.replace('__COLUMNS__', `${BASE_COLUMNS}, ${INSTALLATION_COLUMN}`), params);
  } catch (err) {
    if (!MISSING_TABLE_OR_COLUMN.has(err.code)) throw err;
    return pool.query(sql.replace('__COLUMNS__', `${BASE_COLUMNS}, NULL::bigint AS installation_id`), params);
  }
}

/**
 * Looks up a project's stored GitHub connection (token/owner/repo, and the
 * GitHub App installation when one covers the repo).
 * When a project has multiple connections, pass owner+repo to disambiguate;
 * otherwise the project's sole active connection is used.
 */
async function getConnection(projectId, { owner, repo } = {}) {
  if (owner && repo) {
    const { rows } = await queryWithInstallation(
      `SELECT __COLUMNS__
       FROM github_connections
       WHERE project_id = $1 AND github_owner = $2 AND github_repo = $3 AND is_active = true`,
      [projectId, owner, repo]
    );
    return rows[0] || null;
  }

  const { rows } = await queryWithInstallation(
    `SELECT __COLUMNS__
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
  const { rows } = await queryWithInstallation(
    `SELECT __COLUMNS__
     FROM github_connections
     WHERE is_active = true`
  );
  return rows;
}

module.exports = { getConnection, listAllActiveConnections };
