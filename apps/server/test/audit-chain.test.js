/**
 * Audit hash chain (migration 0063): sealing, tamper detection, append-only rules.
 * Requires a migrated DATABASE_URL (skips on the mock DB).
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const seal = require('../src/core/audit/seal');
const audit = require('../src/core/audit/audit');

let pool;
// The tamper steps play a database admin (the table owner). When the app connects as a role that does
// not own the tables (MIGRATION_DATABASE_URL set, see migration 0108), they run on the owner connection.
let adminPool;
const tag = `chain_${Date.now().toString(36)}`;
const add = (action) => audit.record(pool, { user: { id: null }, action, entity: tag, entityId: action, after: { action } });
// Switches the append-only trigger off the way a database admin could, runs the tamper, switches it back.
async function tamper(table, trigger, sql, params = []) {
  const c = await adminPool.connect();
  try {
    await c.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
    await c.query(sql, params);
    await c.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
  } finally { c.release(); }
}

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  adminPool = process.env.MIGRATION_DATABASE_URL
    ? new (require('pg').Pool)({ connectionString: process.env.MIGRATION_DATABASE_URL, max: 2 })
    : pool;
});

test('new rows are sealed once and the chain verifies', async (t) => {
  if (isDatabaseMock()) return t.skip('needs a database');
  await add('a1'); await add('a2'); await add('a3');
  const first = await seal.verifyChain();
  assert.strictEqual(first.ok, true, first.reason);
  assert.ok(first.checked >= 3);
  assert.strictEqual(await seal.sealPending(), 0, 'nothing left to seal');
  assert.match(first.headHash, /^[0-9a-f]{64}$/);
});

test('rows written after a verify are picked up by the next one', async (t) => {
  if (isDatabaseMock()) return t.skip('needs a database');
  const before = await seal.verifyChain();
  await add('b1');
  const after = await seal.verifyChain();
  assert.strictEqual(after.ok, true, after.reason);
  assert.strictEqual(after.checked, before.checked + 1);
  assert.notStrictEqual(after.headHash, before.headHash);
});

test('audit rows cannot be changed or deleted through normal SQL', async (t) => {
  if (isDatabaseMock()) return t.skip('needs a database');
  await add('c1');
  await assert.rejects(pool.query('UPDATE audit_log SET action = $1 WHERE entity = $2', ['x', tag]), /append-only/);
  await assert.rejects(pool.query('DELETE FROM audit_log WHERE entity = $1', [tag]), /append-only/);
  await assert.rejects(pool.query('UPDATE audit_seal SET row_hash = row_hash'), /append-only/);
  await assert.rejects(pool.query('DELETE FROM audit_seal'), /append-only/);
});

test('editing a sealed row is detected even with the trigger switched off', async (t) => {
  if (isDatabaseMock()) return t.skip('needs a database');
  await add('d1');
  assert.strictEqual((await seal.verifyChain()).ok, true);
  await tamper('audit_log', 'audit_log_append_only',
    `UPDATE audit_log SET after_data = '{"action":"forged"}' WHERE entity = $1 AND entity_id = 'd1'`, [tag]);
  const r = await seal.verifyChain();
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /audit_log row \d+ was modified/);
  assert.ok(r.brokenSeq > 0);
  // Put the original value back so the chain is intact for the following tests
  await tamper('audit_log', 'audit_log_append_only',
    `UPDATE audit_log SET after_data = '{"action":"d1"}'::jsonb WHERE entity = $1 AND entity_id = 'd1'`, [tag]);
  assert.strictEqual((await seal.verifyChain()).ok, true);
});

test('deleting a sealed row is detected', async (t) => {
  if (isDatabaseMock()) return t.skip('needs a database');
  await add('e1');
  assert.strictEqual((await seal.verifyChain()).ok, true);
  // Keep a copy inside the database: a JS round trip would cut the microseconds off created_at
  const c = await adminPool.connect();
  try {
    await c.query(`CREATE TEMP TABLE audit_bak AS SELECT * FROM audit_log WHERE entity = $1 AND entity_id = 'e1'`, [tag]);
    await c.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only');
    await c.query(`DELETE FROM audit_log WHERE entity = $1 AND entity_id = 'e1'`, [tag]);
    await c.query('ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only');
    const r = await seal.verifyChain();
    assert.strictEqual(r.ok, false);
    assert.match(r.reason, /was deleted/);
    await c.query('INSERT INTO audit_log SELECT * FROM audit_bak');
  } finally { c.release(); }
  assert.strictEqual((await seal.verifyChain()).ok, true);
});

test('patient access log rows are sealed and tampering with them is detected', async (t) => {
  if (isDatabaseMock()) return t.skip('needs a database');
  const p = await pool.query(`INSERT INTO patients (mrn, full_name) VALUES ($1, $2) RETURNING id`, [tag.slice(0, 20), 'Audit chain test']);
  await audit.recordAccess({ id: 1 }, [p.rows[0].id], 'chain-test');
  assert.strictEqual((await seal.verifyChain()).ok, true);
  await tamper('access_log', 'access_log_append_only',
    `UPDATE access_log SET context = 'hidden' WHERE context = 'chain-test'`);
  const r = await seal.verifyChain();
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /access_log row \d+ was modified/);
  await tamper('access_log', 'access_log_append_only',
    `UPDATE access_log SET context = 'chain-test' WHERE context = 'hidden'`);
  assert.strictEqual((await seal.verifyChain()).ok, true);
});

test('late-committing rows are sealed on a later pass', async (t) => {
  if (isDatabaseMock()) return t.skip('needs a database');
  const slow = await pool.connect();
  try {
    await slow.query('BEGIN');
    await audit.record(slow, { user: { id: null }, action: 'late', entity: tag, entityId: 'late' });
    await add('f-fast');
    assert.strictEqual((await seal.verifyChain()).ok, true);
    await slow.query('COMMIT');
  } finally { slow.release(); }
  const r = await seal.verifyChain();
  assert.strictEqual(r.ok, true, r.reason);
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM audit_seal s JOIN audit_log a ON a.id = s.row_id AND s.source = 'audit_log' WHERE a.entity = $1`, [tag]);
  assert.ok(rows[0].n >= 7);
});

test('the application role cannot switch the append-only trigger off', async (t) => {
  if (isDatabaseMock() || adminPool === pool) return t.skip('needs a separate application role');
  await assert.rejects(pool.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only'), /must be owner/);
});

test.after(async () => {
  if (adminPool && adminPool !== pool) await adminPool.end().catch(() => {});
  if (pool) await pool.end().catch(() => {});
});
