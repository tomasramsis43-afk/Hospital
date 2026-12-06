/**
 * HR personal file: national ID, contacts, emergency contact and end of service,
 * for employees with or without a system account. Needs an empty, migrated database.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
let server; let base;
const tok = {}; const id = {};

async function call(path, body, token, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  const users = [['pf_gm', 'general_manager'], ['pf_desk', 'reception'], ['pf_doc', 'doctor']];
  for (const [username, role] of users) await auth.createUser({ username, password, fullName: username, roles: [role] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [username] of users) tok[username] = (await call('/api/auth/login', { username, password })).body.token;
  const { rows } = await getPool().query("SELECT id, username FROM users WHERE username LIKE 'pf\\_%'");
  for (const r of rows) id[r.username] = r.id;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

const NID = '29001010123456'; // born 1990-01-01, male, Cairo
let emp;

test('an employee needs only a name: the code is generated and no account is required', async () => {
  const res = await call('/api/hr/employees', { fullName: 'منى أحمد', phone: '01000000000' }, tok.pf_gm);
  assert.equal(res.status, 201);
  emp = res.body;
  assert.match(emp.employeeCode, /^EMP-\d{4}$/);
  assert.equal(emp.hasAccount, false);
  const second = await call('/api/hr/employees', { fullName: 'موظف ثان' }, tok.pf_gm);
  assert.equal(second.status, 201);
  assert.notEqual(second.body.employeeCode, emp.employeeCode);
  assert.equal((await call('/api/hr/employees', { fullName: 'x' }, tok.pf_desk)).status, 403);
});

test('personal data is saved with the employee; the national ID fills birth date and sex', async () => {
  const res = await call(`/api/hr/employees/${emp.id}`, {
    nationalId: NID, maritalStatus: 'married', address: 'القاهرة', email: 'mona@example.com',
    emergencyName: 'أحمد', emergencyPhone: '01111111111', emergencyRelation: 'أخ / أخت',
    employmentType: 'contract', insuranceNumber: 'INS-1', qualifications: 'بكالوريوس تمريض'
  }, tok.pf_gm, 'PATCH');
  assert.equal(res.status, 200);
  const p = (await call(`/api/hr/employees/${emp.id}/profile`, null, tok.pf_gm)).body;
  assert.equal(p.nationalId, NID);
  assert.equal(p.birthDate, '1990-01-01');
  assert.equal(p.gender, 'male');
  assert.equal(p.maritalStatus, 'married');
  assert.equal(p.employmentType, 'contract');
  assert.equal(p.emergencyPhone, '01111111111');
  assert.equal((await call(`/api/hr/employees/${emp.id}/profile`, null, tok.pf_desk)).status, 403);
});

test('the national ID is validated, unique, encrypted, and never in the list', async () => {
  assert.equal((await call(`/api/hr/employees/${emp.id}`, { nationalId: '123' }, tok.pf_gm, 'PATCH')).status, 400);
  assert.equal((await call(`/api/hr/employees/${emp.id}`, { gender: 'x' }, tok.pf_gm, 'PATCH')).status, 400);
  const other = (await call('/api/hr/employees', { fullName: 'موظف ثالث' }, tok.pf_gm)).body;
  assert.equal((await call(`/api/hr/employees/${other.id}`, { nationalId: NID }, tok.pf_gm, 'PATCH')).status, 409);
  const list = (await call('/api/hr/employees', null, tok.pf_gm)).body;
  assert.ok(!JSON.stringify(list).includes(NID), 'the list carries no national ID');
  const raw = await getPool().query('SELECT national_id_enc FROM employees WHERE id = $1', [emp.id]);
  assert.ok(raw.rows[0].national_id_enc && !raw.rows[0].national_id_enc.includes(NID));
});

test('editing through the list payload (HR screen) does not wipe the personal file, and a masked ID is ignored', async () => {
  const fromList = (await call('/api/hr/employees', null, tok.pf_gm)).body.find((e) => e.id === emp.id);
  const res = await call(`/api/hr/employees/${emp.id}`, { ...fromList, fullName: 'منى أحمد علي', nationalId: '**********3456' }, tok.pf_gm, 'PATCH');
  assert.equal(res.status, 200);
  const p = (await call(`/api/hr/employees/${emp.id}/profile`, null, tok.pf_gm)).body;
  assert.equal(p.fullName, 'منى أحمد علي');
  assert.equal(p.nationalId, NID);
  assert.equal(p.address, 'القاهرة');
  const cleared = await call(`/api/hr/employees/${emp.id}`, { address: '' }, tok.pf_gm, 'PATCH');
  assert.equal(cleared.status, 200);
  assert.equal((await call(`/api/hr/employees/${emp.id}/profile`, null, tok.pf_gm)).body.address, null);
});

test('an account belongs to one employee (a doctor account is already linked to his HR record)', async () => {
  const all = (await call('/api/hr/employees?all=1', null, tok.pf_gm)).body;
  const linked = all.find((e) => e.hasAccount && e.fullName.includes('pf_doc'));
  assert.ok(linked, 'the doctor account came with its employee record');
  const dup = await call('/api/hr/employees', { fullName: 'نفس الحساب', userId: id.pf_doc }, tok.pf_gm);
  assert.equal(dup.status, 409);
  // re-saving the same employee with his own account is fine
  const same = await call(`/api/hr/employees/${linked.id}`, { phone: '01222222222', userId: id.pf_doc, specialties: ['باطنة'] }, tok.pf_gm, 'PATCH');
  assert.equal(same.status, 200);
});

test('end of service keeps the file and takes the employee out of the active list', async () => {
  const res = await call(`/api/hr/employees/${emp.id}/terminate`, { reason: 'استقالة', date: '2026-12-01' }, tok.pf_gm);
  assert.equal(res.status, 200);
  assert.equal(res.body.isActive, false);
  assert.equal(res.body.terminationReason, 'استقالة');
  assert.equal(res.body.terminationDate, '2026-12-01');
  const active = (await call('/api/hr/employees', null, tok.pf_gm)).body;
  assert.ok(!active.some((e) => e.id === emp.id));
  const all = (await call('/api/hr/employees?all=1', null, tok.pf_gm)).body;
  assert.ok(all.some((e) => e.id === emp.id && e.terminationReason === 'استقالة'));
  assert.equal((await call(`/api/hr/employees/${emp.id}/terminate`, {}, tok.pf_gm)).status, 404, 'already ended');
});
