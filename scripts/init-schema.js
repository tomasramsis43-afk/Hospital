/**
 * Applies pending SQL migrations in order, each in its own transaction.
 * Safe for Render startCommand: clear errors if DATABASE_URL is missing.
 *
 * Migrations change the schema, so they run as the table owner. When the application connects as its own
 * restricted role (hospital_app, see migration 0108), set MIGRATION_DATABASE_URL to the owner's connection
 * string; without it the migrations use DATABASE_URL, as before.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const dir = path.join(__dirname, '../apps/server/src/db/migrations');

setTimeout(() => {
  console.error('migrations timed out after 90s');
  process.exit(1);
}, 90000).unref();

async function run() {
  const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!url || !String(url).trim()) {
    console.error('DATABASE_URL is not set. On Render: Dashboard → Environment → add DATABASE_URL (Neon connection string).');
    process.exit(1);
  }

  const sslDisabled = /[?&]sslmode=disable/.test(url) || process.env.DATABASE_SSL === 'false';
  const client = new Client({
    connectionString: url,
    ssl: sslDisabled ? false : { rejectUnauthorized: true },
    connectionTimeoutMillis: 25000
  });

  try {
    await client.connect();
  } catch (err) {
    console.error('Cannot connect to DATABASE_URL:', err.message);
    console.error('Check Neon is active and the URL includes ?sslmode=require if needed.');
    process.exit(1);
  }

  try {
    // Transaction-level locks only: a session lock stays held on a pooled (pgbouncer)
    // backend after client.end() and blocks every later deploy.
    const locked = async (work) => {
      await client.query('BEGIN');
      try {
        await client.query('SELECT pg_advisory_xact_lock(727002)');
        await work();
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    };

    await locked(() => client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(200) PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const name of files) {
      await locked(async () => {
        const done = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [name]);
        if (done.rowCount) {
          console.log('Skip', name);
          return;
        }
        try {
          await client.query(fs.readFileSync(path.join(dir, name), 'utf8'));
        } catch (err) {
          throw new Error(`${name}: ${err.message}`);
        }
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
        console.log('Applied', name);
      });
    }
    console.log('Schema up to date (' + files.length + ' migration files)');
  } finally {
    try { await client.end(); } catch (_) {}
  }
}

run().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
