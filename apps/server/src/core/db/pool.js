/**
 * Database Pool - Neon PostgreSQL Ready
 * Supports DATABASE_URL (recommended for Neon) or individual vars.
 * Mock only when ALLOW_MOCK_DB=true (local UI-only experiments).
 */

const { logger } = require('../logger/logger');
const { BUSINESS_TIME_ZONE } = require('../time/businessDay');
const { AppError, ErrorCodes } = require('../errors/AppError');

let pool = null;
let isMock = true;

/** A whole number of milliseconds from the environment, or the default. */
function msFromEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

// Limits that keep one stuck request from holding the whole API. Each can be changed per environment.
//   DB_CONNECT_TIMEOUT_MS:  how long a request waits for a free connection before it gets an error (0 = forever).
//   DB_STATEMENT_TIMEOUT_MS: the longest one SQL statement may run before Postgres cancels it.
//   DB_IDLE_TX_TIMEOUT_MS:  how long a transaction may sit open with nothing running before Postgres ends it.
//   DB_SLOW_MS:             a transaction or a wait for a connection longer than this is written to the log.
//   DB_POOL_MAX:            how many connections the API keeps open at most (default 10).
// The statement limit holds for every statement: those inside a transaction (set again there) and the
// plain reads outside one, such as reports, so one slow query can't keep a connection forever.
const LIMITS = {
  connect: msFromEnv('DB_CONNECT_TIMEOUT_MS', 10000),
  statement: msFromEnv('DB_STATEMENT_TIMEOUT_MS', 30000),
  idleTx: msFromEnv('DB_IDLE_TX_TIMEOUT_MS', 30000),
  slow: msFromEnv('DB_SLOW_MS', 5000)
};
const POOL_MAX = Math.max(1, msFromEnv('DB_POOL_MAX', 10) || 10);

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
        max: POOL_MAX,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: LIMITS.connect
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
        max: POOL_MAX,
        connectionTimeoutMillis: LIMITS.connect
      };

  if (!connectionString && !process.env.DB_HOST && process.env.ALLOW_MOCK_DB !== 'true') {
    const msg = 'DATABASE_URL is not set. Configure Neon/Postgres or set ALLOW_MOCK_DB=true for empty demo.';
    if (process.env.NODE_ENV === 'production') throw new Error(msg);
    logger.error(msg);
  }

  const realPool = new pg.Pool(poolConfig);
  realPool.on('error', (err) => logger.error('Idle database client error', { error: err.message, code: err.code }));
  // pg-pool listens for errors only while a client is idle in the pool. A connection the server ends while a
  // request holds it (idle-in-transaction timeout, Neon restart, network drop) then emits 'error' with no
  // listener, and Node stops the whole process. Every client gets a permanent listener here, so such an error
  // fails only the request that held the connection, and the broken client is thrown away on release.
  realPool.on('connect', (client) => {
    client.on('error', (err) => {
      if (client.hospitalBroken) return; // the socket closing after a fatal error reports a second one
      client.hospitalBroken = err;
      logger.error('Database connection lost', { error: err.message, code: err.code, ...(client.hospitalTx || {}) });
    });
    // Every session works in the hospital's business time zone (F-TZ-01); migration 0085 sets the same database default.
    client.query(`SET TIME ZONE '${BUSINESS_TIME_ZONE}'`).catch((err) => logger.error('Cannot set session time zone', { message: err.message }));
    // Statements outside a transaction get the same limit as those inside one. Set with SET, not as a
    // connection parameter, which a connection pooler in front of the database may refuse.
    if (LIMITS.statement) {
      client.query(`SET statement_timeout = ${LIMITS.statement}`).catch((err) => logger.error('Cannot set statement timeout', { message: err.message }));
    }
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

/** Where the transaction was started from: the first frames of the stack outside this file and node_modules. */
function callerOf(err) {
  const lines = String(err.stack || '').split('\n').slice(1)
    .map((l) => l.trim())
    .filter((l) => !l.includes(__filename) && !l.includes('node_modules') && !l.includes('node:internal'));
  return lines.slice(0, 3).map((l) => l.replace(/^at /, '').replace(process.cwd(), '')).join(' <- ');
}

function poolStats(p) {
  return { total: p.totalCount, idle: p.idleCount, waiting: p.waitingCount };
}

/**
 * A client from the pool. A request that cannot get one within DB_CONNECT_TIMEOUT_MS gets a clear
 * "server busy" error instead of waiting with the screen frozen.
 */
async function checkout(p, label, user, origin) {
  const started = Date.now();
  let client;
  try {
    client = await p.connect();
  } catch (err) {
    if (/timeout/i.test(err.message)) {
      logger.error('Timed out waiting for a database connection', {
        label, userId: user?.id, waitedMs: Date.now() - started, caller: callerOf(origin), ...poolStats(p)
      });
      throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الخادم مشغول الآن، حاول مرة أخرى بعد لحظات', 503);
    }
    throw err;
  }
  const waited = Date.now() - started;
  if (waited > LIMITS.slow) {
    logger.warn('Slow wait for a database connection', { label, userId: user?.id, waitedMs: waited, caller: callerOf(origin), ...poolStats(p) });
  }
  return client;
}

/**
 * BEGIN, fn(client), COMMIT, with ROLLBACK on error. A transaction that takes longer than DB_SLOW_MS is
 * logged with where it was started from and who ran it, so a stuck screen can be traced in the logs.
 */
async function runTransaction(label, user, fn) {
  const p = getPool();
  const origin = new Error();
  const client = await checkout(p, label, user, origin);
  const started = Date.now();
  client.hospitalBroken = null;
  client.hospitalTx = { label, userId: user?.id, caller: callerOf(origin), startedAt: new Date(started).toISOString() };
  let failure = null;
  try {
    // The time limits are set per transaction (SET LOCAL) rather than as connection settings, because a
    // connection pooler such as Neon's may refuse startup parameters and keeps no session settings.
    await client.query(`BEGIN; SET LOCAL statement_timeout = ${LIMITS.statement}; `
      + `SET LOCAL idle_in_transaction_session_timeout = ${LIMITS.idleTx}`);
    await applyUserContext(client, user);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    failure = err;
    if (!client.hospitalBroken) {
      try { await client.query('ROLLBACK'); } catch (rollbackErr) { client.hospitalBroken = rollbackErr; }
    }
    throw err;
  } finally {
    const ms = Date.now() - started;
    if (ms > LIMITS.slow) {
      logger.warn('Slow database transaction', {
        ...client.hospitalTx, durationMs: ms, failed: Boolean(failure), error: failure?.message, ...poolStats(p)
      });
    }
    const broken = client.hospitalBroken;
    client.hospitalTx = null;
    // Passing an error destroys the connection instead of returning a dead one to the pool.
    client.release(broken || undefined);
  }
}

const mockClient = () => ({
  query: async () => ({ rows: [], rowCount: 0 }),
  release: () => {}
});

/**
 * Run fn(client) inside a transaction with optional RLS session vars.
 */
async function withTransaction(fn, user) {
  getPool();
  if (isMock) return fn(mockClient());
  return runTransaction('transaction', user, fn);
}

/**
 * Run scoped queries in a transaction so SET LOCAL context is active for every
 * statement and is cleared before a pooled connection is reused. Some callbacks
 * also append access-audit records, so this transaction must remain writable.
 */
async function withUserContext(user, fn) {
  getPool();
  if (isMock) return fn(mockClient());
  if (!user || !Number.isInteger(Number(user.id)) || Number(user.id) <= 0) {
    throw new Error('Authenticated user context is required for scoped database reads');
  }
  return runTransaction('user-context', user, fn);
}

module.exports = {
  initDb,
  getPool,
  isDatabaseMock,
  withTransaction,
  withUserContext
};
