/**
 * Applies pending SQL migrations in order, each in its own transaction.
 * Safe for Render startCommand: clear errors if DATABASE_URL is missing.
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
  const url = process.env.DATABASE_URL;
  if (!url || !String(url).trim()) {
    console.error('DATABASE_URL is not set. On Render: Dashboard → Environment → add DATABASE_URL (Neon connection string).');
    process.exit(1);
  }

  const sslDisabled = /[?&]sslmode=disable/.test(url) || process.env.DATABASE_SSL === 'false';
  const client = new Client({
    connectionString: url,
    ssl: sslDisabled ? false : { rejectUnauthorized: false },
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
    await client.query('SELECT pg_advisory_lock(727001)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(200) PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    const done = new Set(
      (await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name)
    );
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const name of files) {
      if (done.has(name)) {
        console.log('Skip', name);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(fs.readFileSync(path.join(dir, name), 'utf8'));
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
        await client.query('COMMIT');
        console.log('Applied', name);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`${name}: ${err.message}`);
      }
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
