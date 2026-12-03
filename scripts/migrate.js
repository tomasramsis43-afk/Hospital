/**
 * Migration runner: applies apps/server/src/db/migrations/*.sql in order.
 * Usage: node scripts/migrate.js
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { buildPoolConfig } = require('../apps/server/src/core/db/poolConfig');

const dir = path.join(__dirname, '../apps/server/src/db/migrations');

async function run() {
  const pool = new Pool(buildPoolConfig());
  const client = await pool.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(100) PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map(r => r.name));
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (done.has(f)) { console.log('skip ', f); continue; }
      await client.query('BEGIN');
      try {
        await client.query(fs.readFileSync(path.join(dir, f), 'utf8'));
        await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [f]);
        await client.query('COMMIT');
        console.log('apply', f);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`${f}: ${e.message}`);
      }
    }
  } finally {
    client.release();
    await pool.end();
  }
}
run().catch(e => { console.error('Migration failed:', e.message); process.exit(1); });
