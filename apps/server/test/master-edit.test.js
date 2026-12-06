/**
 * Editing master records: patients, services, contracts, employees, appointments.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
let server;
let base;
let adminToken;
let cashierToken;

async function call(path, body, tok, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function loginAs(username) {
  const r = await call('/api/auth/login', { username, password });
  assert.strictEqual(r.status, 200, `login ${username}: ${JSON.stringify(r.body)}`);
  return r.body.token;
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `me_admin_${suffix}`, password, fullName: 'Edit Admin', roles: ['super_admin'] });
  await auth.createUser({ username: `me_cash_${suffix}`, password, fullName: 'Edit Cashier', roles: ['cashier'] });
  const app = createApp();
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  adminToken = await loginAs(`me_admin_${suffix}`);
  cashierToken = await loginAs(`me_cash_${suffix}`);
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await getPool().end().catch(() => {});
});

test('patient edit: saves allowed fields, rejects bad input, is audited', async () => {
  const created = await call('/api/patients', { fullName: `Edit Patient ${suffix}`, phone: `01${stamp3()}01` }, adminToken);
  assert.strictEqual(created.status, 201);
  const id = created.body.id;

  const ok = await call(`/api/patients/${id}`, { address: 'Cairo', allergies: ['penicillin'], bloodType: 'O+' }, adminToken, 'PATCH');
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.strictEqual(ok.body.address, 'Cairo');
  assert.deepStrictEqual(ok.body.allergies, ['penicillin']);

  assert.strictEqual((await call(`/api/patients/${id}`, { phone: 'abc' }, adminToken, 'PATCH')).status, 400);
  assert.strictEqual((await call(`/api/patients/${id}`, {}, adminToken, 'PATCH')).status, 400);
  assert.strictEqual((await call('/api/patients/999999999', { address: 'x' }, adminToken, 'PATCH')).status, 404);
  // unknown/protected columns are ignored, never written
  const sneaky = await call(`/api/patients/${id}`, { mrn: 'HACKED', address: 'Giza' }, adminToken, 'PATCH');
  assert.strictEqual(sneaky.status, 200);
  assert.notStrictEqual(sneaky.body.mrn, 'HACKED');

  const { rows } = await getPool().query("SELECT 1 FROM audit_log WHERE action = 'patients.update' AND entity_id = $1", [String(id)]);
  assert.ok(rows.length >= 1, 'edit must be audited');
});

test('edit requires the right permission', async () => {
  const created = await call('/api/patients', { fullName: `Perm Patient ${suffix}`, phone: `01${stamp3()}02` }, adminToken);
  const r = await call(`/api/patients/${created.body.id}`, { address: 'x' }, cashierToken, 'PATCH');
  assert.strictEqual(r.status, 403);
  const noAuth = await call(`/api/patients/${created.body.id}`, { address: 'x' }, null, 'PATCH');
  assert.strictEqual(noAuth.status, 401);
});

test('contract edit validates ranges and the 100% share rule', async () => {
  const c = await call('/api/contracts', {
    companyName: `Co ${suffix}`, contractNumber: `C-${suffix}`, startDate: '2026-01-01', endDate: '2026-12-31', coveragePercent: 80
  }, adminToken);
  assert.strictEqual(c.status, 201, JSON.stringify(c.body));
  const id = c.body.id;
  const ok = await call(`/api/contracts/${id}`, { coveragePercent: 60, companyName: `Co2 ${suffix}` }, adminToken, 'PATCH');
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.body.coveragePercent, 60);
  assert.strictEqual((await call(`/api/contracts/${id}`, { coveragePercent: 170 }, adminToken, 'PATCH')).status, 400);
  assert.strictEqual((await call(`/api/contracts/${id}`, { coveragePercent: 90, hospitalSharePercent: 30 }, adminToken, 'PATCH')).status, 400);
});

test('service, employee and appointment edits', async () => {
  const s = await call('/api/services', { code: `T-${suffix}`, nameAr: 'خدمة', category: 'lab', price: 50 }, adminToken);
  assert.strictEqual(s.status, 201, JSON.stringify(s.body));
  const sv = await call(`/api/services/${s.body.id}`, { nameAr: 'خدمة معدلة', category: 'radiology' }, adminToken, 'PATCH');
  assert.strictEqual(sv.status, 200);
  assert.strictEqual(sv.body.nameAr, 'خدمة معدلة');
  assert.strictEqual((await call(`/api/services/${s.body.id}`, { category: 'nonsense' }, adminToken, 'PATCH')).status, 400);

  const e = await call('/api/hr/employees', { employeeCode: `E-${suffix}`, fullName: 'موظف', department: 'عام' }, adminToken);
  assert.strictEqual(e.status, 201, JSON.stringify(e.body));
  const em = await call(`/api/hr/employees/${e.body.id}`, { jobTitle: 'ممرض' }, adminToken, 'PATCH');
  assert.strictEqual(em.status, 200);
  assert.strictEqual(em.body.jobTitle, 'ممرض');

  const p = await call('/api/patients', { fullName: `Appt Patient ${suffix}`, phone: `01${stamp3()}03` }, adminToken);
  const start = new Date(Date.now() + 5 * 86400000); start.setUTCMinutes(0, 0, 0);
  const a = await call('/api/appointments', { patientId: p.body.id, specialty: 'باطنة', scheduledAt: start.toISOString() }, adminToken);
  assert.strictEqual(a.status, 201, JSON.stringify(a.body));
  const later = new Date(start.getTime() + 86400000);
  const moved = await call(`/api/appointments/${a.body.id}`, { scheduledAt: later.toISOString(), notes: 'moved' }, adminToken, 'PATCH');
  assert.strictEqual(moved.status, 200, JSON.stringify(moved.body));
  assert.strictEqual(new Date(moved.body.scheduledAt).getTime(), later.getTime());
  assert.strictEqual((await call(`/api/appointments/${a.body.id}`, { scheduledAt: 'not-a-date' }, adminToken, 'PATCH')).status, 400);
});

test('accounts, departments, incidents and blood units can be edited (with guards)', async () => {
  const code = `9${stamp3()}`;
  const acc = await call('/api/accounting/accounts', { code, nameAr: 'حساب اختبار', type: 'expense' }, adminToken);
  assert.ok([200, 201].includes(acc.status), JSON.stringify(acc.body));
  const a = await call(`/api/accounting/accounts/${code}`, { nameAr: 'حساب معدل', nameEn: 'Edited' }, adminToken, 'PATCH');
  assert.strictEqual(a.status, 200, JSON.stringify(a.body));
  assert.strictEqual(a.body.nameAr, 'حساب معدل');
  assert.strictEqual((await call('/api/accounting/accounts/bad code!', { nameAr: 'x' }, adminToken, 'PATCH')).status, 400);
  assert.strictEqual((await call('/api/accounting/accounts/NOPE999', { nameAr: 'x' }, adminToken, 'PATCH')).status, 404);

  const dep = await call('/api/organization/departments', { code: `D${suffix}`, nameAr: 'قسم اختبار' }, adminToken);
  assert.ok([200, 201].includes(dep.status), JSON.stringify(dep.body));
  const d = await call(`/api/organization/departments/${dep.body.id}`, { nameAr: 'قسم معدل', isActive: true }, adminToken, 'PATCH');
  assert.strictEqual(d.status, 200, JSON.stringify(d.body));
  assert.strictEqual(d.body.nameAr, 'قسم معدل');

  const inc = await call('/api/quality/incidents', { title: 'حادث اختبار', category: 'other', severity: 'minor' }, adminToken);
  assert.strictEqual(inc.status, 201, JSON.stringify(inc.body));
  const i = await call(`/api/quality/incidents/${inc.body.id}`, { title: 'حادث معدل', description: 'تفاصيل' }, adminToken, 'PATCH');
  assert.strictEqual(i.status, 200, JSON.stringify(i.body));
  assert.strictEqual(i.body.title, 'حادث معدل');

  const unit = await call('/api/blood/units', { bloodType: 'O+', volumeMl: 450, expiryDate: '2027-12-31' }, adminToken);
  assert.strictEqual(unit.status, 201, JSON.stringify(unit.body));
  const u = await call(`/api/blood/units/${unit.body.id}`, { volumeMl: 400, bloodType: 'A+' }, adminToken, 'PATCH');
  assert.strictEqual(u.status, 200, JSON.stringify(u.body));
  assert.strictEqual(u.body.volumeMl, 400);
  assert.strictEqual((await call(`/api/blood/units/${unit.body.id}`, { volumeMl: 9999 }, adminToken, 'PATCH')).status, 400);
  await getPool().query("UPDATE blood_units SET status = 'issued' WHERE id = $1", [unit.body.id]);
  assert.strictEqual((await call(`/api/blood/units/${unit.body.id}`, { volumeMl: 300 }, adminToken, 'PATCH')).status, 403, 'issued units are locked');
});

function stamp3() { return String(parseInt(suffix, 16) % 100000).padStart(5, '0'); }
