/**
 * Electronic prescriptions and medication safety: allergy, interaction (also with the patient's current medicines),
 * dose and duplicate alerts; serious alerts need an override reason; pharmacy dispensing; bedside administration
 * with wristband checks. Needs a migrated database.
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
let server, base, doctor, nurse, pharmacist, reception;
let allergic, anticoag;

async function call(path, body, tok) {
  const res = await fetch(base + '/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function login(name, roles) {
  await auth.createUser({ username: `${name}_${suffix}`, password, fullName: name, roles });
  return (await call('/auth/login', { username: `${name}_${suffix}`, password })).body.token;
}
let phoneSeq = 0;
async function patient(name, allergies = []) {
  const phone = '012' + String(parseInt(suffix, 16) + (phoneSeq++)).padStart(8, '0').slice(-8);
  const p = await call('/patients', { fullName: name, phone, allergies }, reception);
  assert.strictEqual(p.status, 201, JSON.stringify(p.body));
  return p.body;
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  doctor = await login('rx_doc', ['doctor']);
  nurse = await login('rx_nurse', ['nurse']);
  pharmacist = await login('rx_ph', ['pharmacist']);
  reception = await login('rx_rec', ['reception']);
  allergic = await patient('مريض حساسية البنسلين', ['بنسلين']);
  anticoag = await patient('مريض على مسيل الدم');
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('a penicillin allergy blocks amoxicillin until the doctor gives a reason', async () => {
  const items = [{ drugName: 'Augmentin 1g', genericName: 'amoxicillin/clavulanate', strengthMg: 1000, timesPerDay: 2, durationDays: 7, quantity: 14 }];
  const chk = await call('/prescriptions/check', { patientId: allergic.id, items }, doctor);
  assert.strictEqual(chk.status, 200, JSON.stringify(chk.body));
  assert.ok(chk.body.some((a) => a.kind === 'allergy' && a.severity === 'contraindicated'), JSON.stringify(chk.body));

  const blocked = await call('/prescriptions', { patientId: allergic.id, items }, doctor);
  assert.strictEqual(blocked.status, 409, JSON.stringify(blocked.body));
  assert.ok(blocked.body.error.details.requiresOverride);

  const ok = await call('/prescriptions', { patientId: allergic.id, items, overrideReason: 'اختبار جلدي سلبي وموافقة استشاري الحساسية' }, doctor);
  assert.strictEqual(ok.status, 201, JSON.stringify(ok.body));
  assert.match(ok.body.rxNumber, /^RX-\d{8}-\d+$/);
  assert.ok(ok.body.alerts.some((a) => a.kind === 'allergy'));
  assert.ok(ok.body.overrideReason);
});

test('a cephalosporin with a penicillin allergy is a cross-reactivity warning', async () => {
  const r = await call('/prescriptions/check', { patientId: allergic.id, items: [{ drugName: 'Ceftriaxone', genericName: 'ceftriaxone', strengthMg: 1000, timesPerDay: 1 }] }, doctor);
  const a = r.body.find((x) => x.kind === 'allergy');
  assert.ok(a, JSON.stringify(r.body));
  assert.strictEqual(a.severity, 'major');
});

test('a new drug is checked against the patient current medicines', async () => {
  const first = await call('/prescriptions', { patientId: anticoag.id, items: [{ drugName: 'Marevan 5mg', genericName: 'warfarin', strengthMg: 5, timesPerDay: 1, durationDays: 30, quantity: 30 }] }, doctor);
  assert.strictEqual(first.status, 201, JSON.stringify(first.body));
  assert.deepStrictEqual(first.body.alerts, []);
  const r = await call('/prescriptions/check', { patientId: anticoag.id, items: [{ drugName: 'Brufen 400', genericName: 'ibuprofen', strengthMg: 400, timesPerDay: 3 }] }, doctor);
  const ix = r.body.find((a) => a.kind === 'interaction');
  assert.ok(ix, JSON.stringify(r.body));
  assert.strictEqual(ix.severity, 'major');
  assert.match(ix.message, /RX-/);
});

test('dose above the daily maximum and same-class duplicates are flagged', async () => {
  const p = await patient('مريض الجرعات');
  const r = await call('/prescriptions/check', { patientId: p.id, items: [
    { drugName: 'Panadol', genericName: 'paracetamol', strengthMg: 1000, timesPerDay: 6 },
    { drugName: 'Brufen', genericName: 'ibuprofen', strengthMg: 400, timesPerDay: 3 },
    { drugName: 'Cataflam', genericName: 'diclofenac', strengthMg: 50, timesPerDay: 2 }
  ] }, doctor);
  assert.ok(r.body.some((a) => a.kind === 'dose' && /paracetamol|Panadol/.test(a.message)), JSON.stringify(r.body));
  assert.ok(r.body.some((a) => a.kind === 'duplicate' && a.severity === 'moderate'), JSON.stringify(r.body));
});

test('only prescribers can write prescriptions', async () => {
  const r = await call('/prescriptions', { patientId: anticoag.id, items: [{ drugName: 'X' }] }, reception);
  assert.strictEqual(r.status, 403);
});

test('the pharmacist dispenses in parts and cannot exceed the prescribed quantity', async () => {
  const p = await patient('مريض الصرف');
  const rx = (await call('/prescriptions', { patientId: p.id, items: [{ drugName: 'Omeprazole 20', genericName: 'omeprazole', strengthMg: 20, timesPerDay: 1, durationDays: 28, quantity: 28 }] }, doctor)).body;
  const itemId = rx.items[0].id;
  const half = await call(`/prescriptions/${rx.id}/dispense`, { items: [{ prescriptionItemId: itemId, quantity: 14 }] }, pharmacist);
  assert.strictEqual(half.status, 200, JSON.stringify(half.body));
  assert.strictEqual(half.body.status, 'partially_dispensed');
  const over = await call(`/prescriptions/${rx.id}/dispense`, { items: [{ prescriptionItemId: itemId, quantity: 20 }] }, pharmacist);
  assert.strictEqual(over.status, 409);
  const rest = await call(`/prescriptions/${rx.id}/dispense`, { items: [{ prescriptionItemId: itemId, quantity: 14 }] }, pharmacist);
  assert.strictEqual(rest.body.status, 'dispensed');
  const cancel = await call(`/prescriptions/${rx.id}/cancel`, { reason: 'خطأ' }, doctor);
  assert.strictEqual(cancel.status, 409, 'a dispensed prescription cannot be cancelled');
  const open = await call('/prescriptions?status=open', null, pharmacist);
  assert.ok(!open.body.some((x) => x.id === rx.id));
});

test('bedside administration checks the wristband and keeps a wrong scan in the audit log', async () => {
  const p = await patient('مريض الجناح');
  const rx = (await call('/prescriptions', { patientId: p.id, items: [{ drugName: 'Paracetamol 500', genericName: 'paracetamol', strengthMg: 500, timesPerDay: 3, durationDays: 3, quantity: 9 }] }, doctor)).body;
  const itemId = rx.items[0].id;
  const wrong = await call('/prescriptions/mar', { prescriptionItemId: itemId, patientBarcode: 'NOT-HIM' }, nurse);
  assert.strictEqual(wrong.status, 409, JSON.stringify(wrong.body));
  const logged = await getPool().query(`SELECT 1 FROM audit_log WHERE action = 'mar.wrong_patient' AND entity_id::text = $1`, [String(itemId)]);
  assert.ok(logged.rows.length, 'wrong patient scan is audited');
  const noScan = await call('/prescriptions/mar', { prescriptionItemId: itemId }, nurse);
  assert.strictEqual(noScan.status, 400);
  const given = await call('/prescriptions/mar', { prescriptionItemId: itemId, patientBarcode: p.mrn, note: 'الدواء بدون باركود في المخزن' }, nurse);
  assert.strictEqual(given.status, 201, JSON.stringify(given.body));
  assert.strictEqual(given.body.patientScanned, true);
  const chart = await call(`/prescriptions/mar?patientId=${p.id}`, null, nurse);
  assert.strictEqual(chart.body[0].items[0].administrations.length, 1);
});

test('a brand typed by hand is identified from the catalog, and an unknown drug is flagged', async () => {
  await getPool().query(`INSERT INTO inventory_items (sku, name, generic_name, category, branch_id, quantity, is_active)
    VALUES ($1, $2, 'amoxicillin', 'drug', 1, 10, true)`, [`RX-T-${suffix}`, `Amoxil Test ${suffix}`]);
  const r = await call('/prescriptions/check', { patientId: allergic.id, items: [{ drugName: `amoxil test ${suffix}` }, { drugName: 'Mystery syrup' }] }, doctor);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.some((a) => a.kind === 'allergy' && a.severity === 'contraindicated'), JSON.stringify(r.body));
  assert.ok(r.body.some((a) => a.kind === 'unverified' && /Mystery syrup/.test(a.message)), JSON.stringify(r.body));
});
