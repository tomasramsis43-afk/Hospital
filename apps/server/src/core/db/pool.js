/**
 * Database Pool + Transaction Helper
 * حسب الخطة: PostgreSQL + Connection Pooling + Optimistic Locking support
 */

const { logger } = require('../logger/logger');

// Note: In production we use `pg` package.
// For now we create the interface so modules can be built against it.

let pool = null;

async function createPool(config) {
  // Placeholder - will be replaced with real `pg` Pool
  logger.info('Database pool interface ready (waiting for real connection)');
  return {
    query: async (text, params) => {
      logger.debug('DB Query', { text: text.substring(0, 80) });
      // Mock for foundation stage
      return { rows: [], rowCount: 0 };
    },
    connect: async () => ({
      query: async () => ({ rows: [], rowCount: 0 }),
      release: () => {}
    })
  };
}

/**
 * Run a function inside a transaction
 * Critical for Outbox + Ledger consistency
 */
async function withTransaction(fn) {
  const client = await pool.connect();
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

async function initDb(config) {
  pool = await createPool(config);
  return pool;
}

function getPool() {
  if (!pool) throw new Error('Database not initialized');
  return pool;
}

module.exports = { initDb, getPool, withTransaction };
