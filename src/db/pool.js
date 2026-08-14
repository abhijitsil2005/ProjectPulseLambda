const { Pool } = require('pg');
const env = require('../config/env');

// Reused across warm Lambda invocations instead of opening a new connection each time.
let pool;

function getPool() {
  if (!pool) {
    pool = new Pool({
      host: env.db.host,
      port: env.db.port,
      database: env.db.database,
      user: env.db.user,
      password: env.db.password,
      ssl: env.db.ssl,
      max: 5,
      idleTimeoutMillis: 30000,
    });
  }
  return pool;
}

// `prs`/`pr_reviewers`/`pr_statuses` enforce row-level security scoped to
// current_setting('app.project_id') (see current_project_id() in the DB).
// set_config(..., true) is transaction-local, so on a pooled connection the
// setting can never leak into a later request that reuses the same
// connection for a different project.
async function withProjectContext(projectId, work) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT set_config($1, $2, true)', ['app.project_id', projectId]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { getPool, withProjectContext };
