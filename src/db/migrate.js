require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

// Migrations run DDL (CREATE TABLE, ALTER TABLE), which the app's runtime
// role typically can't do. Prefer an admin role for this script and fall
// back to the runtime credentials for environments where that role already
// has DDL rights (e.g. a local dev Postgres).
function buildAdminPool() {
  return new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.PG_ADMIN_USER || process.env.DB_USER,
    password: process.env.PG_ADMIN_PASSWORD || process.env.DB_PASSWORD,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
  });
}

async function migrate() {
  const migrationsDir = path.join(__dirname, 'migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const pool = buildAdminPool();

  try {
    for (const file of files) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      console.log(`Applying migration: ${file}`);
      await pool.query(sql);
    }

    const appUser = process.env.DB_USER;
    if (appUser && process.env.PG_ADMIN_USER && appUser !== process.env.PG_ADMIN_USER) {
      if (!IDENTIFIER_RE.test(appUser)) {
        throw new Error(`Refusing to GRANT to unexpected DB_USER value: ${appUser}`);
      }
      console.log(`Granting runtime privileges on github_connections to ${appUser}`);
      await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON github_connections TO ${appUser}`);
    }

    console.log('Migrations complete.');
  } finally {
    await pool.end();
  }
}

migrate().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
