/**
 * A plain query outside a transaction is cancelled after DB_STATEMENT_TIMEOUT_MS, like one inside a
 * transaction, so a slow report can't hold a pool connection forever.
 * Needs a database in DATABASE_URL.
 */
process.env.DB_STATEMENT_TIMEOUT_MS = '400';
const test = require('node:test');
const assert = require('node:assert');
const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');

test.before(async () => { await initDb({}); });
test.after(async () => { await getPool().end().catch(() => {}); });

test('a statement outside a transaction is cancelled at the statement limit', async (t) => {
  if (isDatabaseMock()) return t.skip('requires a real database');
  const pool = getPool();
  // Use every connection the test opens, so each one is checked.
  const runs = await Promise.allSettled([1, 2, 3].map(() => pool.query('SELECT pg_sleep(2)')));
  for (const r of runs) {
    assert.strictEqual(r.status, 'rejected');
    assert.strictEqual(r.reason.code, '57014', r.reason.message); // query_canceled
  }
  const { rows } = await pool.query('SELECT 1 AS ok');
  assert.strictEqual(rows[0].ok, 1);
});
