/**
 * Branch isolation for writes and single-record reads: staff in one branch can neither read nor change
 * a patient, prescription or patient message that belongs to another branch, whatever id they send.
 * Needs a migrated database.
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
let server, base;
let reception1, doctor1, nurse1;
let reception2, doctor2, nurse2, pharmacist2, admin2, director2;
let patient1, rx1, message1, note1, service1;

async function call(path, body, tok, method) {
  const res = await fetch(base + '/api' + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function login(name, roles, branchId) {
  await auth.createUser({ username: `${name}_${suffix}`, password, fullName: name, roles, branchId });
  return (await call('/auth/login', { username: `${name}_${suffix}`, password })).body.token;
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await getPool().query(`INSERT INTO branches (id, name) VALUES (2, 'فرع ثان') ON CONFLICT (id) DO NOTHING`);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  reception1 = await login('iso_rec1', ['reception'], 1);
  doctor1 = await login('iso_doc1', ['doctor'], 1);
  nurse1 = await login('iso_nurse1', ['nurse'], 1);
  reception2 = await login('iso_rec2', ['reception'], 2);
  doctor2 = await login('iso_doc2', ['doctor'], 2);
  nurse2 = await login('iso_nurse2', ['nurse'], 2);
  pharmacist2 = await login('iso_ph2', ['pharmacist'], 2);
  admin2 = await login('iso_gm2', ['general_manager'], 2);
  director2 = await login('iso_md2', ['medical_director'], 2);

  const phone = '015' + String(parseInt(suffix, 16)).padStart(8, '0').slice(-8);
  const p = await call('/patients', { fullName: 'مريض الفرع الأول للعزل', phone, allergies: ['بنسلين'] }, reception1);
  assert.strictEqual(p.status, 201, JSON.stringify(p.body));
  patient1 = p.body;
  const rx = await call('/prescriptions', { patientId: patient1.id, items: [
    { drugName: 'Paracetamol 500mg', genericName: 'paracetamol', strengthMg: 500, timesPerDay: 3, durationDays: 3, quantity: 9 }] }, doctor1);
  assert.strictEqual(rx.status, 201, JSON.stringify(rx.body));
  rx1 = rx.body;
  const { rows } = await getPool().query(
    `INSERT INTO patient_messages (patient_id, channel, to_phone, kind, body, branch_id)
     VALUES ($1, 'sms', $2, 'manual', 'رسالة الفرع الأول', 1) RETURNING id`, [patient1.id, phone]);
  message1 = Number(rows[0].id);
  const visit = await call('/visits', { patientId: patient1.id, specialty: 'باطنة' }, reception1);
  assert.strictEqual(visit.status, 201, JSON.stringify(visit.body));
  note1 = Number((await getPool().query(
    `INSERT INTO emr_notes (visit_id, patient_id, chief_complaint, diagnosis) VALUES ($1, $2, 'صداع', '{}') RETURNING id`,
    [visit.body.id, patient1.id])).rows[0].id);
  service1 = Number((await getPool().query(
    `INSERT INTO services (code, name_ar, category, price, branch_id) VALUES ($1, 'خدمة الفرع الأول', 'other', 100, 1) RETURNING id`,
    [`ISO-${suffix}`])).rows[0].id);
});

test.after(async () => {
  // The queued test message would otherwise be picked up by the next suite's dispatcher.
  if (message1) await getPool().query('DELETE FROM patient_messages WHERE id = $1', [message1]);
  server.close();
  await getPool().end();
});

test('a receptionist in another branch cannot edit a patient or read them through the edit response', async () => {
  const r = await call(`/patients/${patient1.id}`, { phone: '01099999999' }, reception2, 'PATCH');
  assert.strictEqual(r.status, 404, JSON.stringify(r.body));
  assert.ok(!JSON.stringify(r.body).includes(patient1.mrn));
  const own = await call(`/patients/${patient1.id}`, null, reception1);
  assert.strictEqual(own.body.phone, patient1.phone, 'the patient record is unchanged');
});

test('a doctor in another branch cannot prescribe for, or safety-check, a patient of this branch', async () => {
  const items = [{ drugName: 'Ibuprofen 400mg', genericName: 'ibuprofen', strengthMg: 400, timesPerDay: 3, durationDays: 3, quantity: 9 }];
  const create = await call('/prescriptions', { patientId: patient1.id, items }, doctor2);
  assert.strictEqual(create.status, 404, JSON.stringify(create.body));
  assert.ok(!JSON.stringify(create.body).includes(patient1.mrn));
  const check = await call('/prescriptions/check', { patientId: patient1.id,
    items: [{ drugName: 'Amoxicillin 500mg', genericName: 'amoxicillin', strengthMg: 500, timesPerDay: 3, durationDays: 5, quantity: 15 }] }, doctor2);
  assert.strictEqual(check.status, 404, 'the allergy list of another branch\'s patient must not leak through alerts');
});

test('a prescription of another branch cannot be read, cancelled, dispensed or charted', async () => {
  const get = await call(`/prescriptions/${rx1.id}`, null, doctor2);
  assert.strictEqual(get.status, 404, JSON.stringify(get.body));
  const cancel = await call(`/prescriptions/${rx1.id}/cancel`, { reason: 'محاولة من فرع آخر' }, doctor2);
  assert.strictEqual(cancel.status, 404, JSON.stringify(cancel.body));
  const dispense = await call(`/prescriptions/${rx1.id}/dispense`,
    { items: [{ prescriptionItemId: rx1.items[0].id, quantity: 1 }] }, pharmacist2);
  assert.strictEqual(dispense.status, 404, JSON.stringify(dispense.body));
  const mar = await call(`/prescriptions/mar?patientId=${patient1.id}`, null, nurse2);
  assert.ok(mar.status === 404 || (mar.status === 200 && mar.body.length === 0), JSON.stringify(mar.body));
  const give = await call('/prescriptions/mar', { prescriptionItemId: rx1.items[0].id, status: 'given', note: 'بدون مسح للاختبار' }, nurse2);
  assert.strictEqual(give.status, 404, JSON.stringify(give.body));

  const own = await call(`/prescriptions/${rx1.id}`, null, doctor1);
  assert.strictEqual(own.status, 200);
  assert.strictEqual(own.body.status, 'active', 'nothing from the other branch changed it');
  assert.strictEqual(own.body.items[0].dispensedQuantity, 0);
  const ownMar = await call(`/prescriptions/mar?patientId=${patient1.id}`, null, nurse1);
  assert.strictEqual(ownMar.status, 200);
  assert.strictEqual(ownMar.body.length, 1, 'the home branch still sees its chart');
});

test('patient messages of another branch are neither listed nor retried or cancelled', async () => {
  const list = await call('/messages', null, admin2);
  assert.strictEqual(list.status, 200, JSON.stringify(list.body));
  const rows = Array.isArray(list.body) ? list.body : (list.body.items || []);
  assert.ok(!rows.some((m) => Number(m.id) === message1), 'branch 1 message listed in branch 2');
  const byPatient = await call(`/messages?patientId=${patient1.id}`, null, reception2);
  const rows2 = Array.isArray(byPatient.body) ? byPatient.body : (byPatient.body.items || []);
  assert.ok(!rows2.some((m) => Number(m.id) === message1));
  const cancel = await call(`/messages/${message1}/cancel`, {}, admin2);
  assert.strictEqual(cancel.status, 404, JSON.stringify(cancel.body));
  const { rows: [m] } = await getPool().query('SELECT status FROM patient_messages WHERE id = $1', [message1]);
  assert.strictEqual(m.status, 'queued');
});

test('records edited through the shared edit endpoints stay inside their branch', async () => {
  const note = await call(`/emr/notes/${note1}`, { chiefComplaint: 'تعديل من فرع آخر' }, director2, 'PATCH');
  assert.strictEqual(note.status, 404, JSON.stringify(note.body));
  assert.ok(!JSON.stringify(note.body).includes('صداع'), 'the note must not be returned to the other branch');
  const svc = await call(`/services/${service1}`, { nameAr: 'اسم من فرع آخر' }, admin2, 'PATCH');
  assert.strictEqual(svc.status, 404, JSON.stringify(svc.body));
  const { rows: [n] } = await getPool().query('SELECT chief_complaint FROM emr_notes WHERE id = $1', [note1]);
  assert.strictEqual(n.chief_complaint, 'صداع');
  const { rows: [sv] } = await getPool().query('SELECT name_ar FROM services WHERE id = $1', [service1]);
  assert.strictEqual(sv.name_ar, 'خدمة الفرع الأول');
});

test('the audit trail shows a branch only its own entries', async () => {
  const list = await call('/audit?limit=200', null, admin2);
  assert.strictEqual(list.status, 200, JSON.stringify(list.body));
  assert.ok(list.body.length > 0, 'branch 2 has its own entries (its staff signed in)');
  assert.ok(list.body.every((e) => Number(e.branch_id) === 2), 'no entry of another branch');
  assert.ok(!JSON.stringify(list.body).includes(patient1.mrn));
});
