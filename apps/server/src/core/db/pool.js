/**
 * Database Pool - Neon PostgreSQL Ready
 * Supports DATABASE_URL (recommended for Neon) or individual vars
 */

const { logger } = require('../logger/logger');

let pool = null;
let isMock = true;

async function createPool(config) {
  // Try to load real pg
  let pg;
  try {
    pg = require('pg');
  } catch (err) {
    logger.warn('pg package not installed yet - using mock pool');
    logger.warn('Run: npm install pg dotenv');
    return createMockPool();
  }

  const connectionString = process.env.DATABASE_URL;
  const sslDisabled = /[?&]sslmode=disable/.test(connectionString || '')
    || process.env.DATABASE_SSL === 'false';

  const poolConfig = connectionString
    ? {
        connectionString,
        ssl: sslDisabled ? false : { rejectUnauthorized: false }, // required for Neon
        max: 10,
        idleTimeoutMillis: 30000
      }
    : {
        host: config.host || process.env.DB_HOST || 'localhost',
        port: config.port || parseInt(process.env.DB_PORT || '5432', 10),
        database: config.database || process.env.DB_NAME || 'hospital',
        user: config.user || process.env.DB_USER || 'hospital',
        password: config.password || process.env.DB_PASSWORD || '',
        ssl: (config.ssl || process.env.DB_SSL === 'true')
          ? { rejectUnauthorized: false }
          : false,
        max: 10
      };

  const realPool = new pg.Pool(poolConfig);
  // Neon drops idle connections; without a listener that error kills the process
  realPool.on('error', (err) => logger.error('Idle database client error', { message: err.message }));

  // Test connection
  try {
    const client = await realPool.connect();
    const res = await client.query('SELECT NOW() as now, current_database() as db');
    client.release();
    isMock = false;
    logger.info('Connected to Neon PostgreSQL', {
      database: res.rows[0].db,
      time: res.rows[0].now
    });
  } catch (err) {
    logger.error('Failed to connect to database', { message: err.message });
    logger.warn('Falling back to mock pool');
    return createMockPool();
  }

  return realPool;
}

function createMockPool() {
  isMock = true;
  return {
    query: async (text, params) => {
      logger.debug('MOCK DB Query', { text: text.substring(0, 80) });
      return { rows: [], rowCount: 0 };
    },
    connect: async () => ({
      query: async () => ({ rows: [], rowCount: 0 }),
      release: () => {}
    })
  };
}

// Transaction-local tenant context for Row Level Security.
// set_config(..., true) is reset automatically on COMMIT/ROLLBACK.
async function setTenant(client, user) {
  if (!user) return;
  await client.query(
    `SELECT set_config('app.user_id', $1, true),
            set_config('app.branch_id', $2, true),
            set_config('app.roles', $3, true)`,
    [String(user.id ?? ''), String(user.branchId || 1), (user.roles || []).join(',')]);
}

async function withTransaction(fn, user) {
  if (!pool) throw new Error('Database not initialized');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (user) await setTenant(client, user);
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

// Read helper that is safe under RLS: same tenant context as a transaction.
async function queryAs(user, text, params) {
  return withTransaction((client) => client.query(text, params), user);
}

async function initDb(config = {}) {
  // Load .env if available
  try {
    require('dotenv').config();
  } catch (e) {
    // dotenv not installed yet
  }

  pool = await createPool(config);
  if (isMock && process.env.NODE_ENV === 'production') {
    throw new Error('Database unavailable: refusing to run on the mock pool in production');
  }
  return pool;
}

function getPool() {
  if (!pool) throw new Error('Database not initialized. Call initDb first.');
  return pool;
}

function isDatabaseMock() {
  return isMock;
}

module.exports = {
  initDb,
  getPool,
  withTransaction,
  setTenant,
  queryAs,
  isDatabaseMock
};
