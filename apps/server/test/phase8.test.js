/**
 * Phase 8 integration tests: inventory (FEFO), pharmacy safety checks, equipment, blood bank.
 * Needs a migrated database in DATABASE_URL. Uses its own users and data (prefix p8) so it can run
 * next to the other test files.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const { checkCompatibility } = require('../src/modules/blood-bank/blood-bank.service');

const password = 'Test-password-123';
let server;
let base;
const tokens = {};

async function call(method, path, body, token) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(method === 'POST' && { 'Idempotency-Key': crypto.randomBytes(12).toString('hex') })
    },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const get = (path, token) => call('GET', path, null, token);
const post = (path, body, token) => call('POST', path, body, token);

const future = (days) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

async function makePatient(name, phone, extra = {}) {
  const res = await post('/api/patients', { fullName: name, phone, ...extra }, tokens.admin);
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}

async function makeItem(sku, extra = {}) {
  const res = await post('/api/inventory/items', { sku, name: `صنف ${sku}`, category: 'supply', ...extra }, tokens.store);
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  const users = {
    admin: ['p8admin', ['super_admin']],
    store: ['p8store', ['storekeeper']],
    pharm: ['p8pharm', ['pharmacist']],
    lab: ['p8lab', ['lab_tech']],
    manager: ['p8manager', ['general_manager']],
    reception: ['p8reception', ['reception']],
    other: ['p8other', ['storekeeper']]
  };
  await getPool().query("INSERT INTO branches (id, name, code) VALUES (2, 'فرع اختبار', 'P8B') ON CONFLICT DO NOTHING");
  for (const [key, [username, roles]] of Object.entries(users)) {
    await auth.createUser({ username, password, fullName: username, roles, branchId: key === 'other' ? 2 : 1 });
  }
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [key, [username]] of Object.entries(users)) {
    const res = await post('/api/auth/login', { username, password });
    assert.strictEqual(res.status, 200, `${username} login`);
    tokens[key] = res.body.token;
  }
});

test.after(async () => {
  server.close();
  await getPool().end();
});

// ---------------- Inventory ----------------

test('permissions: only the right roles touch stock', async () => {
  assert.strictEqual((await get('/api/inventory/items', tokens.reception)).status, 403);
  assert.strictEqual((await post('/api/inventory/items', { sku: 'X', name: 'x' }, tokens.pharm)).status, 403);
  const id = await makeItem('P8-PERM');
  const batch = await post('/api/inventory/receive', { itemId: id, batchNo: 'B1', quantity: 10 }, tokens.store);
  assert.strictEqual(batch.status, 201);
  // adjusting counted stock is a manager action, not a storekeeper action
  const denied = await post('/api/inventory/adjust',
    { batchId: batch.body.batch.id, newQuantity: 8, reason: 'جرد' }, tokens.store);
  assert.strictEqual(denied.status, 403);
  const ok = await post('/api/inventory/adjust',
    { batchId: batch.body.batch.id, newQuantity: 8, reason: 'جرد' }, tokens.manager);
  assert.strictEqual(ok.status, 201);
  assert.strictEqual(ok.body.balance, '8.000');
});

test('FEFO: earliest expiry is consumed first, across batches', async () => {
  const id = await makeItem('P8-FEFO');
  await post('/api/inventory/receive', { itemId: id, batchNo: 'LATE', expiryDate: future(300), quantity: 10 }, tokens.store);
  await post('/api/inventory/receive', { itemId: id, batchNo: 'SOON', expiryDate: future(30), quantity: 5 }, tokens.store);

  const issue = await post('/api/inventory/issue', { itemId: id, quantity: 8, reason: 'قسم الطوارئ' }, tokens.store);
  assert.strictEqual(issue.status, 201, JSON.stringify(issue.body));
  assert.deepStrictEqual(issue.body.allocations.map((a) => [a.batchNo, a.quantity]), [['SOON', '5.000'], ['LATE', '3.000']]);
  assert.strictEqual(issue.body.balance, '7.000');

  const item = await get(`/api/inventory/items/${id}`, tokens.store);
  assert.strictEqual(item.body.quantity, '7.000');
  assert.deepStrictEqual(item.body.batches.map((b) => [b.batchNo, b.quantity]), [['SOON', '0.000'], ['LATE', '7.000']]);
});

test('stock cannot go negative and a refused issue changes nothing', async () => {
  const id = await makeItem('P8-NEG');
  await post('/api/inventory/receive', { itemId: id, batchNo: 'N1', quantity: 2 }, tokens.store);
  const res = await post('/api/inventory/issue', { itemId: id, quantity: 3 }, tokens.store);
  assert.strictEqual(res.status, 409);
  assert.strictEqual(res.body.error.details.available, '2.000');
  assert.strictEqual((await get(`/api/inventory/items/${id}`, tokens.store)).body.quantity, '2.000');
  await assert.rejects(
    getPool().query('UPDATE inventory_batches SET quantity = -1 WHERE item_id = $1', [id]), /check constraint/);
});

test('expired batches are never consumed and are reported in alerts', async () => {
  const id = await makeItem('P8-EXP');
  await post('/api/inventory/receive', { itemId: id, batchNo: 'OK', expiryDate: future(100), quantity: 1 }, tokens.store);
  const old = await getPool().query(
    `INSERT INTO inventory_batches (item_id, batch_no, expiry_date, quantity, branch_id)
     VALUES ($1, 'OLD', CURRENT_DATE - 5, 50, 1) RETURNING id`, [id]);
  const res = await post('/api/inventory/issue', { itemId: id, quantity: 2 }, tokens.store);
  assert.strictEqual(res.status, 409, 'only 1 usable unit exists although 51 are on the shelf');

  const alerts = await get('/api/inventory/alerts?withinDays=120', tokens.store);
  assert.ok(alerts.body.expired.some((b) => b.id === old.rows[0].id), 'expired batch with stock is reported');
  assert.ok(alerts.body.expiring.some((b) => b.batchNo === 'OK'), 'batch expiring in 100 days is reported');
  assert.ok(!alerts.body.expiring.some((b) => b.id === old.rows[0].id), 'expired batch is not listed as expiring');

  const past = await post('/api/inventory/receive', { itemId: id, batchNo: 'PAST', expiryDate: '2020-01-01', quantity: 1 }, tokens.store);
  assert.strictEqual(past.status, 400);
});

test('a drug batch needs an expiry date', async () => {
  const id = await makeItem('P8-DRUGEXP', { category: 'drug', genericName: 'testdrug' });
  const res = await post('/api/inventory/receive', { itemId: id, batchNo: 'D', quantity: 1 }, tokens.store);
  assert.strictEqual(res.status, 400);
});

test('movements are append-only and carry the running balance', async () => {
  const id = await makeItem('P8-MOV');
  await post('/api/inventory/receive', { itemId: id, batchNo: 'M1', quantity: 4 }, tokens.store);
  await post('/api/inventory/issue', { itemId: id, quantity: 1 }, tokens.store);
  const moves = await get(`/api/inventory/items/${id}/movements`, tokens.store);
  assert.deepStrictEqual(moves.body.map((m) => [m.kind, m.quantity, m.balanceAfter]),
    [['issue', '-1.000', '3.000'], ['receive', '4.000', '4.000']]);
  await assert.rejects(getPool().query('DELETE FROM stock_movements'), /append-only/);
  await assert.rejects(getPool().query("UPDATE stock_movements SET reason = 'x'"), /append-only/);
});

test('low-stock event is queued once, when usable stock crosses the minimum', async () => {
  const id = await makeItem('P8-LOW', { minStock: '5' });
  await post('/api/inventory/receive', { itemId: id, batchNo: 'L1', quantity: 8 }, tokens.store);
  await post('/api/inventory/issue', { itemId: id, quantity: 2 }, tokens.store); // 6 > 5
  await post('/api/inventory/issue', { itemId: id, quantity: 2 }, tokens.store); // 4 <= 5 crosses
  await post('/api/inventory/issue', { itemId: id, quantity: 1 }, tokens.store); // already low
  const { rows } = await getPool().query(
    "SELECT 1 FROM outbox WHERE event_name = 'stock.low' AND payload->>'sku' = 'P8-LOW'");
  assert.strictEqual(rows.length, 1);
  const low = await get('/api/inventory/items?lowStock=true', tokens.store);
  assert.ok(low.body.some((i) => i.sku === 'P8-LOW' && i.low));
});

test('branches are isolated', async () => {
  const id = await makeItem('P8-BRANCH');
  assert.strictEqual((await get(`/api/inventory/items/${id}`, tokens.other)).status, 404);
  const list = await get('/api/inventory/items', tokens.other);
  assert.ok(!list.body.some((i) => i.sku === 'P8-BRANCH'));
});

// ---------------- Pharmacy ----------------

async function drug(sku, generic, qty = 100) {
  const id = await makeItem(sku, { category: 'drug', genericName: generic, unit: 'tablet' });
  await post('/api/inventory/receive', { itemId: id, batchNo: `${sku}-B`, expiryDate: future(400), quantity: qty }, tokens.store);
  return id;
}

test('dispense takes stock FEFO and records the batches; FHIR view matches', async () => {
  const patientId = await makePatient('مريض صرف', '01011110001');
  const itemId = await drug('P8-RX1', 'paracetamolx');
  const res = await post('/api/pharmacy/dispense', { patientId, itemId, quantity: 10 }, tokens.pharm);
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  assert.strictEqual(res.body.balance, '90.000');
  assert.strictEqual(res.body.batches[0].batchNo, 'P8-RX1-B');

  const fhir = await get(`/api/pharmacy/dispenses/${res.body.id}/fhir`, tokens.pharm);
  assert.strictEqual(fhir.body.resourceType, 'MedicationDispense');
  assert.strictEqual(fhir.body.subject.reference, `Patient/${patientId}`);
  assert.strictEqual(fhir.body.quantity.value, 10);

  const history = await get(`/api/patients/${patientId}/dispenses`, tokens.pharm);
  assert.strictEqual(history.body.length, 1);
  await assert.rejects(getPool().query("UPDATE pharmacy_dispenses SET quantity = 1"), /append-only/);
});

test('insufficient stock: no dispense record is written', async () => {
  const patientId = await makePatient('مريض نقص', '01011110002');
  const itemId = await drug('P8-RX2', 'nodrug', 5);
  const res = await post('/api/pharmacy/dispense', { patientId, itemId, quantity: 6 }, tokens.pharm);
  assert.strictEqual(res.status, 409);
  const { rows } = await getPool().query('SELECT 1 FROM pharmacy_dispenses WHERE patient_id = $1', [patientId]);
  assert.strictEqual(rows.length, 0);
});

test('allergy blocks the dispense unless a reason is recorded', async () => {
  const patientId = await makePatient('مريض حساسية', '01011110003', { allergies: ['penicillinx'] });
  const itemId = await drug('P8-RX3', 'penicillinx');
  const blocked = await post('/api/pharmacy/dispense', { patientId, itemId, quantity: 1 }, tokens.pharm);
  assert.strictEqual(blocked.status, 409);
  assert.strictEqual(blocked.body.error.details.warnings[0].type, 'allergy');
  assert.strictEqual((await get(`/api/inventory/items/${itemId}`, tokens.pharm)).body.quantity, '100.000');

  const forced = await post('/api/pharmacy/dispense',
    { patientId, itemId, quantity: 1, overrideReason: 'طبيب أكد عدم وجود حساسية فعلية' }, tokens.pharm);
  assert.strictEqual(forced.status, 201);
  assert.strictEqual(forced.body.overrideReason, 'طبيب أكد عدم وجود حساسية فعلية');
  const { rows } = await getPool().query("SELECT 1 FROM audit_log WHERE action = 'pharmacy.dispense_override' AND entity_id = $1", [String(forced.body.id)]);
  assert.strictEqual(rows.length, 1);
});

test('a major interaction with a recent dispense blocks; a moderate one only warns', async () => {
  const patientId = await makePatient('مريض تداخل', '01011110004');
  const a = await drug('P8-IA', 'alphadrug');
  const b = await drug('P8-IB', 'betadrug');
  const c = await drug('P8-IC', 'gammadrug');
  assert.strictEqual((await post('/api/pharmacy/dispense', { patientId, itemId: a, quantity: 1 }, tokens.pharm)).status, 201);

  assert.strictEqual((await post('/api/pharmacy/interactions',
    { genericA: 'BetaDrug', genericB: 'alphadrug', severity: 'major', note: 'نزف' }, tokens.pharm)).status, 201);
  assert.strictEqual((await post('/api/pharmacy/interactions',
    { genericA: 'gammadrug', genericB: 'alphadrug', severity: 'moderate' }, tokens.pharm)).status, 201);

  const blocked = await post('/api/pharmacy/dispense', { patientId, itemId: b, quantity: 1 }, tokens.pharm);
  assert.strictEqual(blocked.status, 409);
  assert.strictEqual(blocked.body.error.details.warnings[0].severity, 'major');

  const warned = await post('/api/pharmacy/dispense', { patientId, itemId: c, quantity: 1 }, tokens.pharm);
  assert.strictEqual(warned.status, 201);
  assert.strictEqual(warned.body.warnings[0].severity, 'moderate');
  assert.strictEqual(warned.body.overrideReason, null);

  const forced = await post('/api/pharmacy/dispense',
    { patientId, itemId: b, quantity: 1, overrideReason: 'ضرورة علاجية بإشراف الطبيب' }, tokens.pharm);
  assert.strictEqual(forced.status, 201);
});

test('only drugs can be dispensed, and only by those allowed', async () => {
  const patientId = await makePatient('مريض اختبار', '01011110005');
  const supply = await makeItem('P8-SUP');
  assert.strictEqual((await post('/api/pharmacy/dispense', { patientId, itemId: supply, quantity: 1 }, tokens.pharm)).status, 400);
  const itemId = await drug('P8-RX5', 'whatever');
  assert.strictEqual((await post('/api/pharmacy/dispense', { patientId, itemId, quantity: 1 }, tokens.store)).status, 403);
});

// ---------------- Equipment ----------------

test('maintenance moves the due date forward; retired is final', async () => {
  const created = await post('/api/equipment', { code: 'P8-VENT', name: 'جهاز تنفس', serviceIntervalDays: 90 }, tokens.store);
  assert.strictEqual(created.status, 201);
  const id = created.body.id;
  assert.strictEqual(created.body.dueState, 'ok');
  assert.strictEqual((await post('/api/equipment', { code: 'P8-VENT', name: 'مكرر' }, tokens.store)).status, 409);

  await getPool().query("UPDATE equipment SET next_due_at = CURRENT_DATE - 3 WHERE id = $1", [id]);
  const due = await get('/api/equipment?dueWithinDays=0', tokens.store);
  assert.ok(due.body.some((e) => e.id === id && e.dueState === 'overdue'));

  const done = await post(`/api/equipment/${id}/maintenance`, { kind: 'calibration', cost: '150.50', notes: 'معايرة سنوية' }, tokens.store);
  assert.strictEqual(done.status, 201);
  assert.strictEqual(done.body.equipment.dueState, 'ok');
  assert.strictEqual((await get(`/api/equipment/${id}`, tokens.store)).body.history.length, 1);
  await assert.rejects(getPool().query('DELETE FROM maintenance_logs'), /append-only/);

  const retire = await call('PUT', `/api/equipment/${id}/status`, { status: 'retired', reason: 'انتهى عمره' }, tokens.store);
  assert.strictEqual(retire.status, 200);
  assert.strictEqual((await call('PUT', `/api/equipment/${id}/status`, { status: 'active', reason: 'x' }, tokens.store)).status, 409);
  assert.strictEqual((await post(`/api/equipment/${id}/maintenance`, { kind: 'preventive' }, tokens.store)).status, 409);
});

// ---------------- Blood bank ----------------

test('compatibility rules', () => {
  const u = (blood_type, component = 'prbc') => ({ blood_type, component });
  assert.strictEqual(checkCompatibility(u('O-'), 'A+').ok, true, 'O- red cells are universal');
  assert.strictEqual(checkCompatibility(u('A+'), 'O-').ok, false);
  assert.strictEqual(checkCompatibility(u('A+'), 'O-').needsConfirmation, false, 'incompatible is never overridable');
  assert.strictEqual(checkCompatibility(u('O+'), 'O-').ok, false, 'Rh+ cells to an Rh- patient');
  assert.strictEqual(checkCompatibility(u('A-'), 'A+').ok, true);
  assert.strictEqual(checkCompatibility(u('AB+', 'plasma'), 'O-').ok, true, 'AB plasma is universal');
  assert.strictEqual(checkCompatibility(u('O+', 'plasma'), 'A+').ok, false, 'O plasma only to O');
  assert.strictEqual(checkCompatibility(u('A+', 'platelets'), 'A-').ok, true);
  assert.deepStrictEqual(
    [checkCompatibility(u('A+', 'platelets'), 'B+').ok, checkCompatibility(u('A+', 'platelets'), 'B+').needsConfirmation],
    [false, true]);
  assert.strictEqual(checkCompatibility(u('A+'), null).needsConfirmation, true);
});

test('blood unit lifecycle, compatibility enforcement and stock summary', async () => {
  const typed = await makePatient('مريض فصيلة', '01011110006', { bloodType: 'A+' });
  const unknown = await makePatient('مريض بلا فصيلة', '01011110007');
  const rhNeg = await makePatient('مريض O سالب', '01011110008', { bloodType: 'O-' });

  const add = (code, bloodType, extra = {}) =>
    post('/api/blood-bank/units', { unitCode: code, bloodType, expiryDate: future(20), ...extra }, tokens.lab);
  const oNeg = (await add('P8-U1', 'O-')).body;
  const aPos = (await add('P8-U2', 'A+')).body;
  assert.strictEqual((await add('P8-U1', 'O-')).status, 409, 'duplicate unit code');
  assert.strictEqual((await post('/api/blood-bank/units', { unitCode: 'P8-U3', bloodType: 'O-', expiryDate: '2020-01-01' }, tokens.lab)).status, 400);

  // incompatible: A+ unit to an O- patient, even with confirmation
  const bad = await post(`/api/blood-bank/units/${aPos.id}/issue`, { patientId: rhNeg, crossmatchConfirmed: true }, tokens.lab);
  assert.strictEqual(bad.status, 409);
  assert.strictEqual(bad.body.error.details.needsConfirmation, false);

  // unknown recipient type needs the lab's confirmation
  const noType = await post(`/api/blood-bank/units/${oNeg.id}/reserve`, { patientId: unknown }, tokens.lab);
  assert.strictEqual(noType.status, 409);
  assert.strictEqual(noType.body.error.details.needsConfirmation, true);

  // reserve for the typed patient; another patient cannot take the unit
  assert.strictEqual((await post(`/api/blood-bank/units/${oNeg.id}/reserve`, { patientId: typed }, tokens.lab)).status, 200);
  assert.strictEqual((await post(`/api/blood-bank/units/${oNeg.id}/issue`, { patientId: unknown, crossmatchConfirmed: true }, tokens.lab)).status, 409);
  const issued = await post(`/api/blood-bank/units/${oNeg.id}/issue`, { patientId: typed }, tokens.lab);
  assert.strictEqual(issued.status, 200);
  assert.strictEqual(issued.body.status, 'issued');
  assert.strictEqual((await post(`/api/blood-bank/units/${oNeg.id}/issue`, { patientId: typed }, tokens.lab)).status, 409, 'already issued');

  const unit = await get(`/api/blood-bank/units/${oNeg.id}`, tokens.lab);
  assert.deepStrictEqual(unit.body.events.map((e) => e.event), ['received', 'reserved', 'issued']);
  await assert.rejects(getPool().query('DELETE FROM blood_events'), /append-only/);

  const discard = await post(`/api/blood-bank/units/${aPos.id}/discard`, { reason: 'تلوث' }, tokens.lab);
  assert.strictEqual(discard.body.status, 'discarded');

  const summary = await get('/api/blood-bank/summary', tokens.lab);
  assert.ok(summary.body['O-'].available >= 0 && Object.keys(summary.body).length === 8);
});

test('expired blood units are never reserved or issued, and show as expired in the summary', async () => {
  const patientId = await makePatient('مريض منتهي', '01011110009', { bloodType: 'A+' });
  const { rows } = await getPool().query(
    `INSERT INTO blood_units (unit_code, blood_type, component, expiry_date, branch_id)
     VALUES ('P8-OLD', 'A+', 'prbc', CURRENT_DATE - 1, 1) RETURNING id`);
  const id = rows[0].id;
  assert.strictEqual((await post(`/api/blood-bank/units/${id}/reserve`, { patientId }, tokens.lab)).status, 409);
  assert.strictEqual((await post(`/api/blood-bank/units/${id}/issue`, { patientId }, tokens.lab)).status, 409);
  const list = await get('/api/blood-bank/units?status=available', tokens.lab);
  assert.ok(list.body.find((u) => u.id === id).expired);
  assert.strictEqual((await get('/api/blood-bank/units', tokens.pharm)).status, 403);
});
