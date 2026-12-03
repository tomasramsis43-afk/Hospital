/**
 * Applies pending SQL migrations in order, each in its own transaction
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const dir = path.join(__dirname, '../apps/server/src/db/migrations');

// Never hang a build
setTimeout(() => { console.error('migrations timed out'); process.exit(1); }, 90000).unref();

async function run() {
  const url = process.env.DATABASE_URL;
  const sslDisabled = /[?&]sslmode=disable/.test(url || '') || process.env.DATABASE_SSL === 'false';
  const client = new Client({
    connectionString: url,
    ssl: sslDisabled ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 20000
  });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(727001)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(200) PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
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
    console.log('Schema up to date');
  } finally {
    await client.end();
  }
}

run().catch((err) => { console.error(err.message); process.exitCode = 1; });
