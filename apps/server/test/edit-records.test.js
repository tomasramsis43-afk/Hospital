/**
 * Records stay editable after they are created: patient data, appointments, returned invoices.
 * Requires a migrated DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Edit-records-1234';
let server, base, pool, rTok, cTok, doctorId;

async function call(path, { method, body, token, key, ifMatch } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key !== false) headers['Idempotency-Key'] = key || crypto.randomUUID();
  if (ifMatch != null) headers['If-Match'] = String(ifMatch);
  const res = await fetch(base + path, {
    method: method || (body !== undefined ? 'POST' : 'GET'),
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const phone = () => `01${String(Date.now() + Math.floor(Math.random() * 1e6)).slice(-9)}`;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  pool = getPool();
  await pool.query(`INSERT INTO services (code, name_ar, category, price, branch_id, is_active) VALUES
    ('ED-A', 'خدمة تعديل أ', 'clinic', 100, 1, true), ('ED-B', 'خدمة تعديل ب', 'clinic', 250, 1, true)
    ON CONFLICT DO NOTHING`);
  await auth.createUser({ username: 'ed_reception', password, fullName: 'ED Reception', roles: ['reception'] });
  await auth.createUser({ username: 'ed_cashier', password, fullName: 'ED Cashier', roles: ['cashier'] });
  const doc = await auth.createUser({ username: 'ed_doctor', password, fullName: 'ED Doctor', roles: ['doctor'] });
  doctorId = doc.id;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  rTok = (await call('/api/auth/login', { body: { username: 'ed_reception', password } })).body.token;
  cTok = (await call('/api/auth/login', { body: { username: 'ed_cashier', password } })).body.token;
});

test.after(async () => {
  server.close();
  await pool.end();
});

async function newPatient(name = 'مريض للتعديل') {
  const r = await call('/api/patients', { body: { fullName: name, phone: phone() }, token: rTok });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

test('reception edits patient data, clears a field, and the change is audited', async () => {
  const p = await newPatient();
  const r = await call(`/api/patients/${p.id}`, { method: 'PATCH', token: rTok, key: false,
    body: { fullName: 'مريض بعد التعديل', gender: 'female', bloodType: 'O+', allergies: ['بنسلين'], nationalId: '29001011234567' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.fullName, 'مريض بعد التعديل');
  assert.equal(r.body.nationalId, '29001011234567');
  assert.deepEqual(r.body.allergies, ['بنسلين']);

  const cleared = await call(`/api/patients/${p.id}`, { method: 'PATCH', token: rTok, key: false, body: { bloodType: '' } });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.bloodType, null);

  const found = await call(`/api/patients?q=${encodeURIComponent('بعد التعديل')}`, { token: rTok, key: false });
  assert.ok(found.body.some((x) => x.id === p.id), 'search uses the new name');

  const { rows } = await pool.query(
    "SELECT before_data, after_data FROM audit_log WHERE action = 'patient.update' AND entity_id = $1 ORDER BY id", [String(p.id)]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].before_data.fullName, 'مريض للتعديل');
});

test('a national ID already used by another patient is refused on edit', async () => {
  const a = await newPatient('مريض أ');
  const b = await newPatient('مريض ب');
  await call(`/api/patients/${a.id}`, { method: 'PATCH', token: rTok, key: false, body: { nationalId: '29902021234567' } });
  const r = await call(`/api/patients/${b.id}`, { method: 'PATCH', token: rTok, key: false, body: { nationalId: '29902021234567' } });
  assert.equal(r.status, 409);
});

test('an empty patient edit is rejected', async () => {
  const p = await newPatient();
  const r = await call(`/api/patients/${p.id}`, { method: 'PATCH', token: rTok, key: false, body: {} });
  assert.equal(r.status, 400);
});

test('a booked appointment can be moved, and the doctor double-booking rule still holds', async () => {
  const p1 = await newPatient('حجز أول');
  const p2 = await newPatient('حجز ثان');
  const t1 = new Date(Date.now() + 86400000); t1.setUTCHours(8, 0, 0, 0);
  const t2 = new Date(t1.getTime() + 3600000);
  const a1 = await call('/api/appointments', { token: rTok, key: false,
    body: { patientId: p1.id, specialty: 'باطنة', doctorId, scheduledAt: t1.toISOString() } });
  const a2 = await call('/api/appointments', { token: rTok, key: false,
    body: { patientId: p2.id, specialty: 'باطنة', doctorId, scheduledAt: t2.toISOString() } });
  assert.equal(a1.status, 201); assert.equal(a2.status, 201);

  const clash = await call(`/api/appointments/${a2.body.id}`, { method: 'PATCH', token: rTok, key: false,
    body: { scheduledAt: t1.toISOString() } });
  assert.equal(clash.status, 409);

  const t3 = new Date(t1.getTime() + 2 * 3600000);
  const moved = await call(`/api/appointments/${a2.body.id}`, { method: 'PATCH', token: rTok, key: false,
    body: { scheduledAt: t3.toISOString(), specialty: 'أطفال', doctorId: null, notes: 'نقل بطلب المريض' } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(new Date(moved.body.scheduledAt).getTime(), t3.getTime());
  assert.equal(moved.body.specialty, 'أطفال');
  assert.equal(moved.body.doctorId, null);

  await call(`/api/appointments/${a1.body.id}/cancel`, { token: rTok, key: false, body: { reason: 'اختبار' } });
  const late = await call(`/api/appointments/${a1.body.id}`, { method: 'PATCH', token: rTok, key: false, body: { notes: 'x' } });
  assert.equal(late.status, 409);
});

test('a returned invoice is edited and resent; approval books the receivable at the new total', async () => {
  const p = await newPatient('فاتورة مرتجعة');
  const svc = (await pool.query("SELECT id, code FROM services WHERE code IN ('ED-A','ED-B') ORDER BY code")).rows;
  const [a, b] = svc;
  const inv = await call('/api/invoices', { token: rTok, body: { patientId: p.id, items: [{ serviceId: a.id, quantity: 1 }] } });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  assert.equal(Number(inv.body.total), 100);

  const notReturned = await call(`/api/invoices/${inv.body.id}`, { method: 'PATCH', token: rTok,
    body: { items: [{ serviceId: b.id, quantity: 1 }] } });
  assert.equal(notReturned.status, 409, 'only returned invoices are editable');

  const ret = await call(`/api/invoices/${inv.body.id}/return`, { token: cTok, body: { reason: 'الخدمة غلط' } });
  assert.equal(ret.status, 200, JSON.stringify(ret.body));

  const stale = await call(`/api/invoices/${inv.body.id}`, { method: 'PATCH', token: rTok, ifMatch: inv.body.version,
    body: { items: [{ serviceId: b.id, quantity: 2 }] } });
  assert.equal(stale.status, 412, 'If-Match protects against editing an old copy');

  const edited = await call(`/api/invoices/${inv.body.id}`, { method: 'PATCH', token: rTok, ifMatch: ret.body.version,
    body: { items: [{ serviceId: b.id, quantity: 2 }, { serviceId: a.id, quantity: 1 }] } });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(Number(edited.body.total), 600);
  assert.equal(edited.body.status, 'returned');

  const full = await call(`/api/invoices/${inv.body.id}`, { token: rTok, key: false });
  assert.equal(full.body.items.length, 2);
  assert.ok(full.body.items.every((i) => i.serviceId));

  const receivable = async () => Number((await pool.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS ar FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.reference_id = $1 AND e.reference_type IN ('invoice_issue', 'invoice_adjust') AND l.account_code = '1300'`,
    [String(inv.body.id)])).rows[0].ar);
  // Nothing is booked before the treasury approves the invoice (F-REV-02).
  assert.equal(await receivable(), 0, 'a draft or returned invoice is not in the books');

  const resent = await call(`/api/invoices/${inv.body.id}/resend`, { token: rTok, ifMatch: edited.body.version, body: {} });
  assert.equal(resent.status, 200, JSON.stringify(resent.body));
  assert.equal(resent.body.status, 'sent');
  const approved = await call(`/api/invoices/${inv.body.id}/approve`, { token: cTok, body: {} });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(await receivable(), 600, 'receivable equals the edited total once approved');

  const audit = await pool.query("SELECT 1 FROM audit_log WHERE action = 'invoice.edit' AND entity_id = $1", [String(inv.body.id)]);
  assert.equal(audit.rows.length, 1);
});
