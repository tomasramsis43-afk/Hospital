/**
 * user_role_assignments is the source of roles; users.roles is its copy (migration 0116).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { Roles } = require('../../../packages/shared/roles');

const suffix = crypto.randomUUID().slice(0, 8);
let pool;

test.before(async () => {
  await initDb({});
  pool = getPool();
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

async function newUser(roles) {
  const { rows } = await pool.query(
    'INSERT INTO users (username, password_hash, full_name, roles) VALUES ($1, $2, $3, $4) RETURNING id',
    [`ra-${suffix}-${crypto.randomUUID().slice(0, 8)}`, 'x', 'role test', roles]);
  return rows[0].id;
}
const effective = async (id) => (await pool.query('SELECT effective_user_roles($1) AS r', [id])).rows[0].r;
const cached = async (id) => (await pool.query('SELECT roles FROM users WHERE id = $1', [id])).rows[0].roles;
const assign = (id, code, from, to) => pool.query(
  `INSERT INTO user_role_assignments (user_id, role_id, starts_at, ends_at)
   SELECT $1, id, CURRENT_DATE + $3::int, CURRENT_DATE + $4::int FROM role_catalog WHERE code = $2`, [id, code, from, to]);

test('every role in the code can be assigned', async (t) => {
  if (isDatabaseMock()) return t.skip('requires PostgreSQL');
  const { rows } = await pool.query('SELECT code FROM role_catalog');
  const known = new Set(rows.map((r) => r.code));
  assert.deepEqual(Object.values(Roles).filter((r) => !known.has(r)), []);
});

test('writing users.roles creates and ends assignments', async (t) => {
  if (isDatabaseMock()) return t.skip('requires PostgreSQL');
  const id = await newUser(['reception', 'cashier']);
  const open = async () => (await pool.query(
    `SELECT r.code FROM user_role_assignments a JOIN role_catalog r ON r.id = a.role_id
      WHERE a.user_id = $1 AND a.status = 'active' ORDER BY r.code`, [id])).rows.map((r) => r.code);
  assert.deepEqual(await open(), ['cashier', 'reception']);
  await pool.query('UPDATE users SET roles = $2 WHERE id = $1', [id, ['reception', 'nurse']]);
  assert.deepEqual(await open(), ['nurse', 'reception']);
  assert.deepEqual(await cached(id), ['reception', 'nurse']);
  assert.deepEqual(await effective(id), ['reception', 'nurse']);
});

test('a future or expired assignment grants nothing', async (t) => {
  if (isDatabaseMock()) return t.skip('requires PostgreSQL');
  const id = await newUser(['reception']);
  await assign(id, 'cashier', 5, 10);
  await assign(id, 'nurse', -10, -5);
  assert.deepEqual(await effective(id), ['reception']);
  assert.deepEqual(await cached(id), ['reception']);
  await assign(id, 'accountant', 0, 3);
  assert.deepEqual(await cached(id), ['reception', 'accountant']);
});

test('ending the last assignment removes the role at once', async (t) => {
  if (isDatabaseMock()) return t.skip('requires PostgreSQL');
  const id = await newUser(['cashier']);
  await pool.query(`UPDATE user_role_assignments SET status = 'ended' WHERE user_id = $1`, [id]);
  assert.deepEqual(await effective(id), []);
  assert.deepEqual(await cached(id), []);
});
