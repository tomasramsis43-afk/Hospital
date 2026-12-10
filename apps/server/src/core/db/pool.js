/**
 * Database Pool - Neon PostgreSQL Ready
 * Supports DATABASE_URL (recommended for Neon) or individual vars.
 * Mock only when ALLOW_MOCK_DB=true (local UI-only experiments).
 */

const { logger } = require('../logger/logger');
const { BUSINESS_TIME_ZONE } = require('../time/businessDay');

let pool = null;
let isMock = true;

async function createPool(config) {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_MOCK_DB === 'true') {
    throw new Error('ALLOW_MOCK_DB must never be enabled in production');
  }
  let pg;
  try {
    pg = require('pg');
  } catch (err) {
    if (process.env.ALLOW_MOCK_DB === 'true') {
      logger.warn('pg not installed — mock pool (ALLOW_MOCK_DB=true)');
      return createMockPool();
    }
    throw new Error('Package "pg" is required. Run: npm install');
  }

  const connectionString = process.env.DATABASE_URL;
  const sslDisabled = /[?&]sslmode=disable/.test(connectionString || '')
    || process.env.DATABASE_SSL === 'false';

  const poolConfig = connectionString
    ? {
        connectionString,
        ssl: sslDisabled ? false : { rejectUnauthorized: true },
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
          ? { rejectUnauthorized: true }
          : false,
        max: 10
      };

  if (!connectionString && !process.env.DB_HOST && process.env.ALLOW_MOCK_DB !== 'true') {
    const msg = 'DATABASE_URL is not set. Configure Neon/Postgres or set ALLOW_MOCK_DB=true for empty demo.';
    if (process.env.NODE_ENV === 'production') throw new Error(msg);
    logger.error(msg);
  }

  const realPool = new pg.Pool(poolConfig);
  realPool.on('error', (err) => logger.error('Idle database client error', { message: err.message }));
  // Every session works in the hospital's business time zone (F-TZ-01); migration 0085 sets the same database default.
  realPool.on('connect', (client) => {
    client.query(`SET TIME ZONE '${BUSINESS_TIME_ZONE}'`).catch((err) => logger.error('Cannot set session time zone', { message: err.message }));
  });

  try {
    const client = await realPool.connect();
    const res = await client.query('SELECT NOW() as now, current_database() as db');
    client.release();
    isMock = false;
    logger.info('Connected to PostgreSQL', {
      database: res.rows[0].db,
      time: res.rows[0].now
    });
  } catch (err) {
    logger.error('Failed to connect to database', { message: err.message });
    if (process.env.ALLOW_MOCK_DB === 'true') {
      logger.warn('Falling back to mock pool (ALLOW_MOCK_DB=true)');
      try { await realPool.end(); } catch (_) {}
      return createMockPool();
    }
    throw new Error(
      `Database connection failed: ${err.message}. Set a valid DATABASE_URL or ALLOW_MOCK_DB=true`
    );
  }

  return realPool;
}

function createMockPool() {
  isMock = true;
  return {
    query: async (text, params = []) => {
      logger.debug('MOCK DB Query', { text: String(text).substring(0, 80), params });
      return { rows: [], rowCount: 0 };
    },
    connect: async () => ({
      query: async (text, params = []) => ({ rows: [], rowCount: 0 }),
      release: () => {}
    }),
    end: async () => {}
  };
}

async function initDb(config = {}) {
  pool = await createPool(config);
  return pool;
}

function getPool() {
  if (!pool) throw new Error('Database not initialized — call initDb() first');
  return pool;
}

function isDatabaseMock() {
  return isMock;
}

async function applyUserContext(client, user) {
  if (!user) return;
  const roles = Array.isArray(user.roles) ? user.roles.join(',') : '';
  const branchNum = Number(user.branchId ?? user.branch_id ?? 1);
  const branch = Number.isFinite(branchNum) && branchNum > 0 ? String(branchNum) : '1';
  await client.query(`SELECT set_config('app.user_id', $1, true)`, [String(user.id || '')]);
  await client.query(`SELECT set_config('app.branch_id', $1, true)`, [branch]);
  await client.query(`SELECT set_config('app.roles', $1, true)`, [roles || '']);
}

/**
 * Run fn(client) inside a transaction with optional RLS session vars.
 */
async function withTransaction(fn, user) {
  const p = getPool();
  if (isMock) {
    const client = {
      query: async () => ({ rows: [], rowCount: 0 }),
      release: () => {}
    };
    return fn(client);
  }
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    await applyUserContext(client, user);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Run scoped queries in a transaction so SET LOCAL context is active for every
 * statement and is cleared before a pooled connection is reused. Some callbacks
 * also append access-audit records, so this transaction must remain writable.
 */
async function withUserContext(user, fn) {
  const p = getPool();
  if (isMock) {
    const client = {
      query: async () => ({ rows: [], rowCount: 0 }),
      release: () => {}
    };
    return fn(client);
  }
  if (!user || !Number.isInteger(Number(user.id)) || Number(user.id) <= 0) {
    throw new Error('Authenticated user context is required for scoped database reads');
  }
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    await applyUserContext(client, user);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  initDb,
  getPool,
  isDatabaseMock,
  withTransaction,
  withUserContext
};
