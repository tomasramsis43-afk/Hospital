/**
 * Database Pool (PostgreSQL / Neon)
 * Fails fast: the server never silently falls back to a fake database.
 */
const { logger } = require('../logger/logger');
const { buildPoolConfig } = require('./poolConfig');

let pool = null;

async function initDb() {
  try { require('dotenv').config(); } catch (e) { /* optional */ }
  const { Pool } = require('pg');
  const p = new Pool(buildPoolConfig());
  const res = await p.query('SELECT NOW() AS now, current_database() AS db');
  logger.info('Connected to PostgreSQL', { database: res.rows[0].db });
  pool = p;
  return pool;
}

function getPool() {
  if (!pool) throw new Error('Database not initialized. Call initDb first.');
  return pool;
}

async function withTransaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function closeDb() {
  if (pool) { await pool.end(); pool = null; }
}

// Kept for backward compatibility with older callers: there is no mock anymore.
function isDatabaseMock() { return false; }

module.exports = { initDb, getPool, withTransaction, closeDb, isDatabaseMock };
