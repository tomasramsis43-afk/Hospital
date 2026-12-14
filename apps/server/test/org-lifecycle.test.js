/**
 * Temporary permissions, assignment expiry and grant-escalation guards.
 * Needs an empty, migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const organization = require('../src/modules/organization/organization.service');

const password = 'Test-password-123';
let server; let base;
const ids = {};
const suffix = crypto.randomBytes(3).toString('hex');

async function call(path, body, token) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}
const login = async (u) => (await call('/api/auth/login', { username: `${u}_${suffix}`, password })).body.token;
const hours = (h) => new Date(Date.now() + h * 3600000).toISOString();

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  const users = [['boss', 'super_admin'], ['gm', 'general_manager'], ['rec', 'reception'], ['rec2', 'reception'], ['doc', 'doctor']];
  for (const [username, role] of users) ids[username] = (await auth.createUser({ username: `${username}_${suffix}`, password, fullName: username, roles: [role] })).id;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); await getPool().end(); });

test('a temporary permission works while active, is re-checked per request, and revocation is immediate', async () => {
  let rec = await login('rec');
  assert.equal((await call('/api/inventory/items', null, rec)).status, 403, 'reception has no inventory access by default');
  const boss = await login('boss');
  const grant = await call('/api/organization/temporary-permissions', { userId: ids.rec, permissionCode: 'inventory:read', endsAt: hours(4), reason: 'تغطية جرد الأسبوع' }, boss);
  assert.equal(grant.status, 201);
  assert.equal((await call('/api/inventory/items', null, rec)).status, 401, 'old session is invalidated when permissions change');
  rec = await login('rec');
  assert.equal((await call('/api/inventory/items', null, rec)).status, 200);
  assert.equal((await call('/api/inventory/items', { x: 1 }, rec)).status !== 200, true, 'the grant covers read only, not other operations');
  assert.equal((await call(`/api/organization/temporary-permissions/${grant.body.id}/revoke`, {}, boss)).status, 200);
  assert.equal((await call('/api/inventory/items', null, rec)).status, 401);
  rec = await login('rec');
  assert.equal((await call('/api/inventory/items', null, rec)).status, 403);
});

test('an expired temporary permission stops working without any job', async () => {
  const boss = await login('boss');
  const grant = await call('/api/organization/temporary-permissions', { userId: ids.rec2, permissionCode: 'inventory:read', endsAt: hours(2), reason: 'اختبار' }, boss);
  assert.equal(grant.status, 201);
  assert.equal((await call('/api/inventory/items', null, await login('rec2'))).status, 200);
  await getPool().query("UPDATE temporary_permissions SET starts_at = NOW() - INTERVAL '3 hours', ends_at = NOW() - INTERVAL '1 hour' WHERE id = $1", [grant.body.id]);
  assert.equal((await call('/api/inventory/items', null, await login('rec2'))).status, 403);
});

test('grant rules: sensitive, self, too long, no reason, or a permission the grantor lacks', async () => {
  const boss = await login('boss'); const gm = await login('gm');
  const g = (token, over) => call('/api/organization/temporary-permissions', { userId: ids.rec, permissionCode: 'inventory:read', endsAt: hours(2), reason: 'سبب', ...over }, token);
  assert.equal((await g(boss, { permissionCode: 'approval:manage' })).status, 403, 'sensitive permissions are never temporary');
  assert.equal((await g(boss, { permissionCode: 'emr:read' })).status, 403, 'medical record access is only through break-glass');
  assert.equal((await g(boss, { userId: ids.boss })).status, 403, 'no self-grant');
  assert.equal((await g(boss, { endsAt: hours(24 * 40) })).status, 400, 'maximum 30 days');
  assert.equal((await g(boss, { reason: '' })).status, 400, 'a reason is required');
  assert.equal((await g(gm, { permissionCode: 'employee:read' })).status, 403, 'general manager cannot give what they do not hold');
});

test('role grants: no self-grant and nobody hands out more than they hold', async () => {
  const gm = await login('gm');
  assert.equal((await call('/api/organization/role-assignments', { userId: ids.gm, roleCode: 'financial_director' }, gm)).status, 403, 'self-grant');
  assert.equal((await call('/api/organization/role-assignments', { userId: ids.rec, roleCode: 'super_admin' }, gm)).status, 403, 'cannot grant the system administrator role');
  const boss = await login('boss');
  assert.equal((await call('/api/organization/role-assignments', { userId: ids.rec, roleCode: 'storekeeper' }, boss)).status, 201);
});

test('ending a role follows the granting rules: same hospital, and a role the actor could grant', async () => {
  const gm = await login('gm');
  const boss = await login('boss');
  const assignmentOf = async (userId, role) => (await getPool().query(
    `SELECT a.id FROM user_role_assignments a JOIN role_catalog r ON r.id = a.role_id
      WHERE a.user_id = $1 AND r.code = $2 AND a.status = 'active' ORDER BY a.id DESC LIMIT 1`, [userId, role])).rows[0]?.id;
  const superRole = await assignmentOf(ids.boss, 'super_admin');
  assert.ok(superRole, 'the system administrator holds an assignment');
  assert.equal((await call(`/api/organization/role-assignments/${superRole}/end`, {}, gm)).status, 403, 'GM cannot take the system administrator role off');
  // An account in another hospital is not the GM's to change, nor to list.
  const { rows: [b2] } = await getPool().query(`INSERT INTO branches (name, code) VALUES ('فرع اختبار', $1) RETURNING id`, [`OT${suffix}`]);
  const other = await auth.createUser({ username: `other_${suffix}`, password, fullName: 'other branch', roles: ['reception'], branchId: b2.id });
  const otherRole = await assignmentOf(other.id, 'reception');
  assert.ok(otherRole);
  assert.equal((await call(`/api/organization/role-assignments/${otherRole}/end`, {}, gm)).status, 404);
  const listed = await call('/api/users?limit=300&q=other_', null, gm);
  assert.equal(listed.status, 200);
  assert.ok(!listed.body.some((u) => u.id === other.id), 'GM lists only their hospital');
  assert.ok((await call('/api/users?limit=300&q=other_', null, boss)).body.some((u) => u.id === other.id), 'the system administrator lists every branch');
  // Inside the rules, ending works.
  const g = await call('/api/organization/role-assignments', { userId: ids.rec2, roleCode: 'storekeeper' }, boss);
  assert.equal(g.status, 201);
  assert.equal((await call(`/api/organization/role-assignments/${g.body.id}/end`, {}, gm)).status, 200);
});

test('an assignment past its end date is ended by the expiry job; the role leaves the account and sessions die', async () => {
  const boss = await login('boss');
  const doc = await login('doc');
  const a = await call('/api/organization/role-assignments', { userId: ids.doc, roleCode: 'pharmacist', endsAt: new Date(Date.now() + 86400000).toISOString().slice(0, 10) }, boss);
  assert.equal(a.status, 201);
  assert.ok((await getPool().query('SELECT roles FROM users WHERE id=$1', [ids.doc])).rows[0].roles.includes('pharmacist'));
  await getPool().query("UPDATE user_role_assignments SET starts_at = CURRENT_DATE - 5, ends_at = CURRENT_DATE - 1 WHERE id = $1", [a.body.id]);
  const out = await organization.expireDueAssignments();
  assert.ok(out.rolesEnded >= 1);
  const { rows } = await getPool().query('SELECT roles FROM users WHERE id=$1', [ids.doc]);
  assert.ok(!rows[0].roles.includes('pharmacist')); assert.ok(rows[0].roles.includes('doctor'), 'other roles are untouched');
  assert.equal((await call('/api/auth/me', null, doc)).status, 401, 'sessions issued before expiry are revoked');
  const log = await getPool().query("SELECT 1 FROM audit_log WHERE action = 'user.role.expire' AND entity_id = $1", [String(a.body.id)]);
  assert.equal(log.rowCount, 1);
});

test('temporary permission grants and revocations are audited', async () => {
  const { rows } = await getPool().query("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'permission.temp.%'");
  assert.deepEqual(rows.map((r) => r.action).sort(), ['permission.temp.grant', 'permission.temp.revoke']);
});
