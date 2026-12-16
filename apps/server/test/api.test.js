/**
 * Integration tests. Needs an empty, migrated database in DATABASE_URL.
 */
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');
// A paper receipt number confirms one patient's payment once (F-CTRL-05), so each test payment gets its own.
const bk = () => `T-${crypto.randomUUID().slice(0, 13)}`;

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
// Payment marks an order paid; the status API no longer can (it is the treasury's step).
const payOrder = (id) => require('../src/modules/emr/orders.service').markPaid(id);
const totp = require('../src/core/auth/totp');

const password = 'Test-password-123';
let server;
let base;

async function call(path, body, token) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}

const login = async (username, pass = password) => call('/api/auth/login', { username, password: pass });

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: 'admin', password, fullName: 'Admin', roles: ['super_admin'] });
  await auth.createUser({ username: 'doctor', password, fullName: 'Doctor', roles: ['doctor'] });
  await auth.createUser({ username: 'victim', password, fullName: 'Victim', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('catalog admin: add, alias, order and retire a specialty', async () => {
  const t = (await login('admin')).body.token;
  const rec = (await login('victim')).body.token;
  const patch = (code, body, token) => fetch(`${base}/api/specialties/${code}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));

  assert.strictEqual((await call('/api/specialties', { nameAr: 'قلب' }, rec)).status, 403, 'reception cannot edit the catalog');

  const made = await call('/api/specialties', { nameAr: 'قلب', nameEn: 'Cardiology', sortOrder: 25 }, t);
  assert.strictEqual(made.status, 201);
  assert.match(made.body.code, /^SP_[0-9A-F]{12}$/);
  assert.strictEqual((await call('/api/specialties', { nameAr: 'قلب' }, t)).status, 409, 'same name twice');
  assert.strictEqual((await call('/api/specialties', { nameAr: 'اطفال' }, t)).status, 409, 'an existing alias counts as a duplicate');

  assert.strictEqual((await call(`/api/specialties/${made.body.code}/aliases`, { alias: 'امراض القلب' }, t)).status, 201);
  assert.strictEqual((await call(`/api/specialties/${made.body.code}/aliases`, { alias: 'امراض القلب' }, t)).status, 409);
  assert.strictEqual((await call(`/api/specialties/${made.body.code}/aliases`, { alias: 'باطنة' }, t)).status, 409, 'name of another specialty');
  const hit = await getPool().query('SELECT resolve_specialty_code($1) AS code', ['أمراض القلب']);
  assert.strictEqual(hit.rows[0].code, made.body.code, 'alias resolves with Arabic letter normalization');

  const upd = await patch(made.body.code, { sortOrder: 5, nameEn: 'Cardiac' }, t);
  assert.strictEqual(upd.status, 200);
  assert.strictEqual(upd.body.sortOrder, 5);

  const active = (await call('/api/specialties/catalog', null, t)).body;
  assert.strictEqual(active[0].code, made.body.code, 'sort order controls the listing');
  assert.ok(active.find((x) => x.code === made.body.code).aliases.includes('امراض القلب'));

  assert.strictEqual((await patch(made.body.code, { isActive: false }, t)).status, 200);
  assert.ok(!(await call('/api/specialties/catalog', null, t)).body.some((x) => x.code === made.body.code), 'retired specialty leaves the pick lists');
  assert.ok((await call('/api/specialties/catalog/all', null, t)).body.some((x) => x.code === made.body.code && !x.isActive), 'but stays visible to the admin');
  assert.strictEqual((await call('/api/specialties/catalog/all', null, rec)).status, 403);

  // a specialty that still has an active clinic schedule cannot be retired
  const doc = (await getPool().query("SELECT id FROM users WHERE username = 'doctor'")).rows[0].id;
  await patch(made.body.code, { isActive: true }, t);
  const sch = await call('/api/clinic-schedules', { doctorId: doc, specialty: 'قلب', weekday: 3, startTime: '10:00', endTime: '12:00' }, t);
  assert.strictEqual(sch.status, 201);
  const blocked = await patch(made.body.code, { isActive: false }, t);
  assert.strictEqual(blocked.status, 409);

  assert.strictEqual((await patch('NOPE', { sortOrder: 1 }, t)).status, 404);
  assert.strictEqual((await patch(made.body.code, {}, t)).status, 400);
});

test('specialty options are read from the centralized catalog', async () => {
  const token = (await login('admin')).body.token;
  const labels = await call('/api/specialties', null, token);
  const catalog = await call('/api/specialties/catalog', null, token);
  assert.strictEqual(labels.status, 200);
  assert.strictEqual(catalog.status, 200);
  assert.deepStrictEqual(labels.body, catalog.body.map((item) => item.nameAr));
  assert.ok(catalog.body.some((item) => item.code === 'PEDIATRICS' && item.aliases.includes('اطفال')));
  assert.ok(catalog.body.some((item) => item.code === 'DENTISTRY' && item.aliases.includes('اسنان')));
  const { rows } = await getPool().query(
    'SELECT name_ar FROM medical_specialties WHERE is_active = true ORDER BY sort_order, name_ar'
  );
  assert.deepStrictEqual(labels.body, rows.map((row) => row.name_ar));
});

test('passwords are stored as Argon2id', async () => {
  const { rows } = await getPool().query("SELECT password_hash FROM users WHERE username = 'admin'");
  assert.match(rows[0].password_hash, /^\$argon2id\$/);
});

test('scrypt hashes from the previous release still work and are upgraded', async () => {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  await getPool().query("UPDATE users SET password_hash = $1 WHERE username = 'doctor'",
    [`scrypt$16384$${salt.toString('base64')}$${hash.toString('base64')}`]);
  assert.strictEqual((await login('doctor')).status, 200);
  const { rows } = await getPool().query("SELECT password_hash FROM users WHERE username = 'doctor'");
  assert.match(rows[0].password_hash, /^\$argon2id\$/);
});

test('account locks after five failures', async () => {
  for (let i = 0; i < 5; i++) assert.strictEqual((await login('victim', 'wrong')).status, 401);
  assert.strictEqual((await login('victim')).status, 401);
});

test('roles are enforced and revocation is immediate', async () => {
  const { body } = await login('doctor');
  assert.strictEqual((await call('/api/patients', { fullName: 'x', phone: '01000000000' }, body.token)).status, 403);
  await getPool().query("UPDATE users SET is_active = false WHERE username = 'doctor'");
  assert.strictEqual((await call('/api/auth/me', null, body.token)).status, 401);
});

test('patient flow writes audit and access logs', async () => {
  const { body } = await login('admin');
  const bad = await call('/api/patients', { fullName: 'x', phone: 'abc', dateOfBirth: '2020-13-40' }, body.token);
  assert.strictEqual(bad.status, 400);
  assert.deepStrictEqual(bad.body.error.details.fields, ['phone', 'dateOfBirth']);

  const patient = await call('/api/patients', { fullName: 'Test Patient', phone: '01000000009', gender: '' }, body.token);
  assert.strictEqual(patient.status, 201);
  assert.strictEqual((await call('/api/visits', { patientId: patient.body.id }, body.token)).status, 201);
  assert.strictEqual((await call('/api/visits/queue/call-next', { specialty: 'عام' }, body.token)).status, 200);
  assert.strictEqual((await call(`/api/patients/${patient.body.id}`, null, body.token)).status, 200);

  const log = await call('/api/audit', null, body.token);
  const actions = log.body.map((e) => e.action);
  for (const action of ['patient.create', 'visit.open', 'queue.call', 'auth.login', 'auth.login_failed']) {
    assert.ok(actions.includes(action), action);
  }
  const { rows } = await getPool().query("SELECT 1 FROM access_log WHERE context = 'patient.view'");
  assert.strictEqual(rows.length, 1);
});

test('public online appointment requests are validated before persistence', async () => {
  const before = await getPool().query('SELECT COUNT(*)::int AS n FROM online_appointment_requests');
  const invalid = await call('/api/appointments/online', {
    fullName: 'Test Request', phone: 'not-a-phone', specialty: 'باطنة'
  });
  assert.strictEqual(invalid.status, 400);
  const afterInvalid = await getPool().query('SELECT COUNT(*)::int AS n FROM online_appointment_requests');
  assert.strictEqual(afterInvalid.rows[0].n, before.rows[0].n);

  const valid = await call('/api/appointments/online', {
    fullName: 'Valid Online Booking', phone: '+201022223333', specialty: 'باطنة'
  });
  assert.strictEqual(valid.status, 201);
  const afterValid = await getPool().query('SELECT COUNT(*)::int AS n FROM online_appointment_requests');
  assert.strictEqual(afterValid.rows[0].n, before.rows[0].n + 1);
});

test('patient records cannot be read across branches', async () => {
  const branchResult = await getPool().query(
    `INSERT INTO branches (name, code) VALUES ('Test Branch 2', 'TEST-BRANCH-2')
     ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`);
  const branch2Id = branchResult.rows[0].id;
  await auth.createUser({
    username: 'branch2-reception', password, fullName: 'Branch 2 Reception',
    roles: ['reception'], branchId: branch2Id
  });
  await auth.createUser({
    username: 'branch1-reception', password, fullName: 'Branch 1 Reception',
    roles: ['reception'], branchId: 1
  });
  const branch2Token = (await login('branch2-reception')).body.token;
  const branch1Token = (await login('branch1-reception')).body.token;
  assert.ok(branch2Token);
  assert.ok(branch1Token);

  const created = await call('/api/patients', {
    fullName: 'Branch Two Confidential Patient', phone: '01022223333'
  }, branch2Token);
  assert.strictEqual(created.status, 201);
  const branch1Patient = await call('/api/patients', {
    fullName: 'Branch One Patient', phone: '01022223334'
  }, branch1Token);
  assert.strictEqual(branch1Patient.status, 201);
  const branch1Visit = await call('/api/visits', { patientId: branch1Patient.body.id, specialty: 'باطنة' }, branch1Token);
  assert.strictEqual(branch1Visit.status, 201);
  await getPool().query(
    "INSERT INTO beds (code, ward, status, branch_id) VALUES ('TEST-B2-01', 'Test Ward', 'available', $1) ON CONFLICT (code) DO UPDATE SET branch_id = EXCLUDED.branch_id, status = 'available'",
    [branch2Id]);
  const branch2Bed = await getPool().query("SELECT id FROM beds WHERE code = 'TEST-B2-01'");
  await auth.createUser({
    username: 'branch2-medical-director', password, fullName: 'Branch 2 Medical Director',
    roles: ['medical_director'], branchId: branch2Id
  });
  const branch2AdminToken = (await login('branch2-medical-director')).body.token;
  const crossBranchAdmission = await call('/api/admissions', {
    patientId: created.body.id, visitId: branch1Visit.body.id,
    bedId: branch2Bed.rows[0].id, diagnosis: 'isolation test'
  }, branch2AdminToken);
  assert.strictEqual(crossBranchAdmission.status, 404);

  await auth.createUser({
    username: 'branch2-supervisor', password, fullName: 'Branch 2 Supervisor',
    roles: ['reception_supervisor'], branchId: branch2Id
  });
  const branch2SupervisorToken = (await login('branch2-supervisor')).body.token;
  await auth.createUser({
    username: 'branch2-doctor', password, fullName: 'Branch 2 Doctor',
    roles: ['doctor'], branchId: branch2Id
  });
  await auth.createUser({
    username: 'branch1-doctor', password, fullName: 'Branch 1 Doctor',
    roles: ['doctor'], branchId: 1
  });
  const branch2DoctorToken = (await login('branch2-doctor')).body.token;
  const branch1DoctorToken = (await login('branch1-doctor')).body.token;

  const future = new Date(Date.now() + 86400e3).toISOString();
  assert.strictEqual((await call('/api/appointments', {
    patientId: created.body.id, specialty: 'باطنة', scheduledAt: future
  }, branch1Token)).status, 404);
  assert.strictEqual((await call('/api/appointments', {
    patientId: branch1Patient.body.id, specialty: 'باطنة', doctorId: (await getPool().query("SELECT id FROM users WHERE username = 'branch2-doctor'")).rows[0].id,
    scheduledAt: future
  }, branch1Token)).status, 404);
  assert.strictEqual((await call('/api/er/tickets', {
    patientId: created.body.id, complaint: 'cross branch patient'
  }, branch1Token)).status, 404);
  assert.strictEqual((await call('/api/er/tickets', {
    patientId: branch1Patient.body.id, visitId: 999999, complaint: 'cross branch visit'
  }, branch1Token)).status, 404);

  const branch2DoctorId = (await getPool().query("SELECT id FROM users WHERE username = 'branch2-doctor'")).rows[0].id;
  const visit = await call('/api/visits', { patientId: created.body.id, specialty: 'باطنة', doctorId: branch2DoctorId }, branch2Token);
  assert.strictEqual(visit.status, 201);
  assert.strictEqual((await call('/api/er/tickets', {
    patientId: branch1Patient.body.id, visitId: visit.body.id, complaint: 'visit belongs to another branch'
  }, branch1Token)).status, 404);
  const note = await call('/api/emr/notes', {
    visitId: visit.body.id, chiefComplaint: 'Confidential branch 2 note'
  }, branch2DoctorToken);
  assert.strictEqual(note.status, 201);
  const order = await call('/api/emr/orders', {
    visitId: visit.body.id, orderType: 'lab', items: [{ name: 'CBC', code: 'CBC' }]
  }, branch2DoctorToken);
  assert.strictEqual(order.status, 201);
  const crossBranchAttachment = await call('/api/emr/attachments', {
    patientId: created.body.id, visitId: visit.body.id, noteId: note.body.id,
    fileName: 'foreign.pdf', storageKey: 'branch-two/foreign.pdf'
  }, branch1DoctorToken);
  assert.strictEqual(crossBranchAttachment.status, 404);
  const ownAttachment = await call('/api/emr/attachments', {
    patientId: created.body.id, visitId: visit.body.id, noteId: note.body.id,
    fileName: 'own.pdf', storageKey: 'branch-two/own.pdf'
  }, branch2DoctorToken);
  assert.strictEqual(ownAttachment.status, 201);

  assert.strictEqual((await call(`/api/visits/${visit.body.id}`, null, branch1Token)).status, 404);
  assert.strictEqual((await call(`/api/visits/${visit.body.id}/encounter`, null, branch1DoctorToken)).status, 404);
  const patientNotes = await call(`/api/patients/${created.body.id}/notes`, null, branch1DoctorToken);
  assert.strictEqual(patientNotes.status, 200);
  assert.strictEqual(patientNotes.body.length, 0);
  const visitNotes = await call(`/api/visits/${visit.body.id}/notes`, null, branch1DoctorToken);
  assert.strictEqual(visitNotes.status, 200);
  assert.strictEqual(visitNotes.body.length, 0);
  const visitOrders = await call(`/api/visits/${visit.body.id}/orders`, null, branch1DoctorToken);
  assert.strictEqual(visitOrders.status, 200);
  assert.strictEqual(visitOrders.body.length, 0);
  assert.strictEqual((await call(`/api/orders/${order.body.id}`, null, branch1DoctorToken)).status, 404);

  await auth.createUser({
    username: 'branch2-lab-tech', password, fullName: 'Branch 2 Lab',
    roles: ['lab_tech'], branchId: branch2Id
  });
  await auth.createUser({
    username: 'branch2-rad-tech', password, fullName: 'Branch 2 Radiology',
    roles: ['radiology_tech'], branchId: branch2Id
  });
  const branch2LabToken = (await login('branch2-lab-tech')).body.token;
  const branch2RadToken = (await login('branch2-rad-tech')).body.token;
  const labOrder = await call('/api/emr/orders', {
    visitId: visit.body.id, orderType: 'lab', items: [{ name: 'CBC', code: 'CBC' }]
  }, branch2DoctorToken);
  assert.strictEqual(labOrder.status, 201);
  await payOrder(labOrder.body.id);
  const sample = await call('/api/lab/samples', { orderId: labOrder.body.id }, branch2LabToken);
  assert.strictEqual(sample.status, 201);
  const labResult = await call('/api/lab/results', {
    orderId: labOrder.body.id, tests: [{ name: 'Hemoglobin', value: '13', unit: 'g/dL' }]
  }, branch2LabToken);
  assert.strictEqual(labResult.status, 201);

  const radiologyOrder = await call('/api/emr/orders', {
    visitId: visit.body.id, orderType: 'radiology', items: [{ name: 'Chest X-ray' }]
  }, branch2DoctorToken);
  assert.strictEqual(radiologyOrder.status, 201);
  await payOrder(radiologyOrder.body.id);
  const radiologyReport = await call('/api/radiology/reports', {
    orderId: radiologyOrder.body.id, modality: 'XRAY', impression: 'Normal'
  }, branch2RadToken);
  assert.strictEqual(radiologyReport.status, 201);

  // results follow the care relationship (as notes do): another branch's doctor has none, so nothing is returned
  const crossBranchLabResults = await call(`/api/patients/${created.body.id}/lab-results`, null, branch1DoctorToken);
  assert.strictEqual(crossBranchLabResults.status, 403);
  assert.ok(!Array.isArray(crossBranchLabResults.body));
  const crossBranchRadiologyReports = await call(`/api/patients/${created.body.id}/radiology-reports`, null, branch1DoctorToken);
  assert.strictEqual(crossBranchRadiologyReports.status, 403);
  assert.ok(!Array.isArray(crossBranchRadiologyReports.body));
  // the treating doctor still reads them
  const ownLabResults = await call(`/api/patients/${created.body.id}/lab-results`, null, branch2DoctorToken);
  assert.strictEqual(ownLabResults.status, 200);
  assert.ok(ownLabResults.body.length >= 1);

  await auth.createUser({
    username: 'branch1-pharmacist', password, fullName: 'Branch 1 Pharmacist',
    roles: ['pharmacist'], branchId: 1
  });
  const branch1PharmacistToken = (await login('branch1-pharmacist')).body.token;
  const bloodUnit = await call('/api/blood/units', {
    bloodType: 'O+', expiryDate: new Date(Date.now() + 30 * 86400e3).toISOString().slice(0, 10), volumeMl: 450
  }, branch1PharmacistToken);
  assert.strictEqual(bloodUnit.status, 201);
  assert.strictEqual((await call('/api/blood/issue', {
    unitId: bloodUnit.body.id, patientId: created.body.id
  }, branch1PharmacistToken)).status, 404);
  const crossBranchPharmacySale = await callMoney('/api/pharmacy/sales', {
    patientId: created.body.id, items: [{ itemId: 999999, quantity: 1 }]
  }, branch1PharmacistToken, crypto.randomUUID());
  assert.strictEqual(crossBranchPharmacySale.status, 404);

  await auth.createUser({
    username: 'branch2-storekeeper', password, fullName: 'Branch 2 Storekeeper',
    roles: ['storekeeper'], branchId: branch2Id
  });
  const branch2StorekeeperToken = (await login('branch2-storekeeper')).body.token;
  const branch2Item = await call('/api/inventory/items', {
    sku: 'SEC-BRANCH-SPOOF', name: 'Branch scoped item', branchId: 1
  }, branch2StorekeeperToken);
  assert.strictEqual(branch2Item.status, 201);
  assert.strictEqual(branch2Item.body.branchId, branch2Id);
  await getPool().query(
    `INSERT INTO inventory_lots (item_id, lot_number, expiry_date, received_quantity, quantity, unit_cost)
     VALUES ($1, 'SEC-EXPIRY-LOT', CURRENT_DATE + INTERVAL '30 days', 5, 5, 2.50)`,
    [branch2Item.body.id]);
  const inventory = require('../src/modules/inventory/inventory.service');
  const branch1Expiring = await inventory.getExpiringItems(90, { branchId: 1 });
  const branch2Expiring = await inventory.getExpiringItems(90, { branchId: branch2Id });
  assert.ok(!branch1Expiring.some((item) => item.sku === 'SEC-BRANCH-SPOOF'));
  assert.ok(branch2Expiring.some((item) => item.sku === 'SEC-BRANCH-SPOOF'));

  const crossBranchMerge = await call('/api/patients/merge', {
    sourceId: created.body.id, targetId: branch1Patient.body.id, reason: 'cross-branch security test'
  }, branch2SupervisorToken);
  assert.strictEqual(crossBranchMerge.status, 404);

  assert.strictEqual((await call(`/api/patients/${created.body.id}`, null, branch1Token)).status, 404);
  assert.strictEqual((await call(`/api/patients/${created.body.id}/timeline`, null, branch1Token)).status, 404);
  assert.strictEqual((await call(`/api/patients/${created.body.id}/card`, null, branch1Token)).status, 404);
  const search = await call('/api/patients?q=' + encodeURIComponent('Branch Two Confidential Patient'), null, branch1Token);
  assert.strictEqual(search.status, 200);
  assert.ok(!search.body.some((patient) => patient.id === created.body.id));
});

test('trial balance aggregates only journal entries from the requested branch', async () => {
  const ledger = require('../src/modules/ledger/ledger.service');
  const branch2 = await getPool().query("SELECT id FROM branches WHERE code = 'TEST-BRANCH-2'");
  assert.ok(branch2.rows[0]);
  const branch2Id = branch2.rows[0].id;
  const before = await ledger.trialBalance({}, { branchId: 1 });
  const beforeCash = before.accounts.find((a) => a.code === '1100')?.debit || 0;

  const entry = await getPool().query(
    `INSERT INTO journal_entries (entry_number, entry_date, description, status, branch_id)
     VALUES ('SEC-BRANCH-' || nextval('journal_entry_seq'), CURRENT_DATE, 'branch isolation test', 'posted', $1)
     RETURNING id`, [branch2Id]);
  await getPool().query(
    `INSERT INTO journal_lines (entry_id, account_code, debit, credit, line_memo)
     VALUES ($1,'1100',250,0,'branch 2 cash'),($1,'4100',0,250,'branch 2 revenue')`,
    [entry.rows[0].id]);

  const afterBranch1 = await ledger.trialBalance({}, { branchId: 1 });
  const afterBranch2 = await ledger.trialBalance({}, { branchId: branch2Id });
  const branch1Cash = afterBranch1.accounts.find((a) => a.code === '1100')?.debit || 0;
  const branch2Cash = afterBranch2.accounts.find((a) => a.code === '1100')?.debit || 0;
  assert.strictEqual(branch1Cash, beforeCash);
  assert.ok(branch2Cash >= 250);
});

test('audit and access logs cannot be changed', async () => {
  await assert.rejects(getPool().query('DELETE FROM audit_log'), /append-only/);
  await assert.rejects(getPool().query("UPDATE access_log SET context = 'x'"), /append-only/);
});

// ---------------- Phase 1: search, duplicates, merge, booking, queue numbers ----------------

const { normalizeArabic } = require('../src/core/arabic/normalize');

test('Arabic normalization in Node matches the SQL function', async () => {
  const samples = ['  أَحْمَد   إبراهيم ', 'فاطمة ٠١٢', 'مؤمن ئ ى ـــ'];
  for (const s of samples) {
    const { rows } = await getPool().query('SELECT arabic_normalize($1) AS n', [s]);
    assert.strictEqual(normalizeArabic(s), rows[0].n);
  }
});

test('search ignores hamza, teh marbuta and word order; duplicates are caught', async () => {
  const t = (await login('admin')).body.token;
  const mk = (extra) => call('/api/patients', { fullName: 'أحمد إبراهيم السيد', phone: '01011110000', ...extra }, t);
  const first = await mk({ nationalId: '29001010101010' });
  assert.strictEqual(first.status, 201);
  // birth date and sex come from the national id when reception leaves them empty
  const derived = await getPool().query('SELECT date_of_birth::text AS d, gender FROM patients WHERE id = $1', [first.body.id]);
  assert.strictEqual(derived.rows[0].d, '1990-01-01');
  assert.strictEqual(derived.rows[0].gender, 'male');

  const found = await call('/api/patients?q=' + encodeURIComponent('ابراهيم احمد'), null, t);
  assert.ok(found.body.some((p) => p.id === first.body.id));

  // same national id: always blocked
  const sameId = await call('/api/patients', { fullName: 'شخص آخر', phone: '01022220000', nationalId: '29001010101010' }, t);
  assert.strictEqual(sameId.status, 409);
  // same phone + similar name: blocked until reception confirms
  const similar = await mk({ fullName: 'احمد ابراهيم السيد' });
  assert.strictEqual(similar.status, 409);
  assert.strictEqual(similar.body.error.details.possibleDuplicates[0].id, first.body.id);
  assert.strictEqual((await mk({ fullName: 'احمد ابراهيم السيد', confirmNotDuplicate: true })).status, 201);
  // same phone, different person (family): allowed
  assert.strictEqual((await mk({ fullName: 'منى عبدالله حسن' })).status, 201);
});

test('merge moves records, unions allergies, keeps the old MRN reachable', async () => {
  const t = (await login('admin')).body.token;
  const a = await call('/api/patients', { fullName: 'مريض مكرر أ', phone: '01033330001', allergies: ['بنسلين'] }, t);
  const b = await call('/api/patients', { fullName: 'مريض اصلي ب', phone: '01033330002', allergies: ['لاتكس'] }, t);
  await call('/api/visits', { patientId: a.body.id }, t);

  assert.strictEqual((await call('/api/patients/merge', { sourceId: a.body.id, targetId: a.body.id, reason: 'x' }, t)).status, 400);
  const merged = await call('/api/patients/merge', { sourceId: a.body.id, targetId: b.body.id, reason: 'تسجيل مكرر' }, t);
  assert.strictEqual(merged.status, 200);
  assert.strictEqual(merged.body.moved.visits, 1);

  const target = await call(`/api/patients/${b.body.id}`, null, t);
  assert.deepStrictEqual([...target.body.allergies].sort(), ['بنسلين', 'لاتكس'].sort());
  const old = await call(`/api/patients/${a.body.id}`, null, t);
  assert.strictEqual(old.status, 404);
  assert.strictEqual(old.body.error.details.mergedInto, b.body.id);
  const scan = await call(`/api/patients?mrn=${a.body.mrn}`, null, t);
  assert.strictEqual(scan.body[0].id, b.body.id);
  assert.strictEqual((await call('/api/patients/merge', { sourceId: a.body.id, targetId: b.body.id, reason: 'again' }, t)).status, 409);
  await assert.rejects(getPool().query('DELETE FROM patient_merges'), /append-only/);
});

test('plain reception cannot merge or read the audit log', async () => {
  await auth.createUser({ username: 'desk', password, fullName: 'Desk', roles: ['reception'] });
  const t = (await login('desk')).body.token;
  assert.strictEqual((await call('/api/patients/merge', { sourceId: 1, targetId: 2, reason: 'x' }, t)).status, 403);
  assert.strictEqual((await call('/api/appointments', null, t)).status, 200);
});

test('barcode card carries the MRN only', async () => {
  const t = (await login('admin')).body.token;
  const p = await call('/api/patients', { fullName: 'مريض الباركود', phone: '01044440000' }, t);
  const card = await call(`/api/patients/${p.body.id}/card`, null, t);
  assert.strictEqual(card.status, 200);
  assert.match(card.body.barcodeSvg, /^<svg/);
  assert.match(card.body.qrSvg, /^<svg/);
  assert.ok(!card.body.barcodeSvg.includes('مريض'));
  assert.strictEqual((await call('/api/patients/abc/card', null, t)).status, 404);
});

test('booking: no double-booking, check-in opens the visit with a daily queue number', async () => {
  const t = (await login('admin')).body.token;
  const { rows: [doc] } = await getPool().query("SELECT id FROM users WHERE username = 'doctor'");
  await getPool().query("UPDATE users SET is_active = true WHERE username = 'doctor'");
  const p = await call('/api/patients', { fullName: 'مريض الحجز', phone: '01055550000' }, t);
  const start = new Date(Date.now() + 60 * 60000);
  start.setSeconds(0, 0);
  const slot = { patientId: p.body.id, specialty: 'باطنة', doctorId: doc.id, scheduledAt: start.toISOString(), durationMin: 30 };

  const booked = await call('/api/appointments', slot, t);
  assert.strictEqual(booked.status, 201);
  const clash = await call('/api/appointments', { ...slot, scheduledAt: new Date(start.getTime() + 10 * 60000).toISOString() }, t);
  assert.strictEqual(clash.status, 409);
  const past = await call('/api/appointments', { ...slot, scheduledAt: '2020-01-01T10:00:00Z' }, t);
  assert.strictEqual(past.status, 400);
  const noDoc = await call('/api/appointments', { ...slot, doctorId: 999999 }, t);
  assert.strictEqual(noDoc.status, 404);

  const cancelled = await call(`/api/appointments/${booked.body.id}/cancel`, { reason: 'اعتذر المريض' }, t);
  assert.strictEqual(cancelled.body.status, 'cancelled');
  assert.strictEqual((await call('/api/appointments', slot, t)).status, 201, 'cancelled slot is free again');
});

test('availability: free and booked slots for a doctor on a Cairo day', async () => {
  const t = (await login('admin')).body.token;
  const { rows: [doc] } = await getPool().query("SELECT id FROM users WHERE username = 'doctor'");
  // earlier tests may leave clinic schedules for this doctor; the default 09:00-17:00 grid applies only without one
  await getPool().query('DELETE FROM clinic_absences WHERE schedule_id IN (SELECT id FROM clinic_schedules WHERE doctor_id = $1)', [doc.id]);
  await getPool().query('DELETE FROM clinic_schedules WHERE doctor_id = $1', [doc.id]);
  const p = await call('/api/patients', { fullName: 'مريض الأوقات', phone: '01077770000' }, t);
  const day = new Date(Date.now() + 36 * 3600000).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  const path = `/api/appointments/availability?doctorId=${doc.id}&date=${day}`;

  const before = await call(path, null, t);
  assert.strictEqual(before.status, 200);
  assert.strictEqual(before.body.length, 32, '09:00-17:00 in 15 minute slots');
  assert.ok(before.body.every((s) => s.status === 'free'));

  const booked = await call('/api/appointments', { patientId: p.body.id, specialty: 'باطنة', doctorId: doc.id,
    scheduledAt: before.body[4].startsAt, durationMin: 30 }, t);
  assert.strictEqual(booked.status, 201);
  const after = await call(path, null, t);
  assert.deepStrictEqual(after.body.slice(3, 7).map((s) => s.status), ['free', 'booked', 'booked', 'free']);

  await call(`/api/appointments/${booked.body.id}/cancel`, { reason: 'اختبار' }, t);
  assert.ok((await call(path, null, t)).body.every((s) => s.status === 'free'), 'cancelled slot is free again');

  assert.strictEqual((await call('/api/appointments/availability?date=' + day, null, t)).status, 400);
  assert.strictEqual((await call(`/api/appointments/availability?doctorId=${doc.id}&date=nope`, null, t)).status, 400);
});

test('check-in numbers the queue per specialty and cannot run twice', async () => {
  const t = (await login('admin')).body.token;
  const p = await call('/api/patients', { fullName: 'مريض الوصول', phone: '01066660000' }, t);
  const soon = new Date(Date.now() + 2 * 60000).toISOString();
  const a1 = await call('/api/appointments', { patientId: p.body.id, specialty: 'عظام', scheduledAt: soon }, t);
  const a2 = await call('/api/appointments', { patientId: p.body.id, specialty: 'عظام', scheduledAt: soon }, t);
  const c1 = await call(`/api/appointments/${a1.body.id}/check-in`, {}, t);
  const c2 = await call(`/api/appointments/${a2.body.id}/check-in`, {}, t);
  assert.strictEqual(c1.status, 200);
  assert.strictEqual(c2.body.queueNumber, c1.body.queueNumber + 1);
  assert.strictEqual((await call(`/api/appointments/${a1.body.id}/check-in`, {}, t)).status, 409);
  const visit = await call(`/api/visits/${c1.body.visitId}`, null, t);
  assert.strictEqual(visit.body.queueNumber, c1.body.queueNumber);

  const open = await call('/api/visits', { patientId: p.body.id, specialty: 'عظام' }, t);
  assert.strictEqual(open.body.queueNumber, c2.body.queueNumber + 1);
});

// ---------------- Phase 2/3: invoices, payments, shifts, idempotency ----------------

const { Money } = require('../src/core/money/Money');

async function callMoney(path, body, token, key, headers = {}) {
  if (path === '/api/invoices' && Array.isArray(body?.items) && body.items.every((item) => {
    if (item.serviceId || !item.description) return false;
    const parts = String(item.amount ?? '').split('.');
    return parts.length <= 2 && /^\d+$/.test(parts[0]) && (parts[1] === undefined || /^\d{1,2}$/.test(parts[1]));
  })) {
    const converted=[];
    for(const item of body.items){
      const code='TEST-'+crypto.randomBytes(12).toString('hex');
      const {rows}=await getPool().query("INSERT INTO services(code,name_ar,category,price,branch_id) VALUES($1,$2,'other',$3,1) RETURNING id",[code,item.description,item.amount]);
      converted.push({serviceId:rows[0].id,quantity:item.quantity||1});
    }
    body={...body,items:converted};
  }
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
      ...(key && { 'Idempotency-Key': key }), ...headers },
    body: JSON.stringify(body)
  });
  return { status: res.status, replay: res.headers.get('idempotent-replay'), body: await res.json() };
}
const newKey = () => crypto.randomUUID();

test('Money never uses floating point', () => {
  assert.strictEqual(Money.add('0.1', '0.2'), '0.30');
  assert.strictEqual(Money.add(0.1, 0.2), '0.30');
  assert.strictEqual(Money.subtract('10', '0.01'), '9.99');
  assert.strictEqual(Money.multiply('0.10', 3), '0.30');
  assert.throws(() => Money.normalize('1.234'));
  assert.throws(() => Money.normalize('abc'));
  assert.throws(() => Money.normalize('1e3'));
  assert.strictEqual(Money.compare('2.00', '10.00'), -1);
});

test('invoice line prices come from the active service catalog, never the reception payload', async () => {
  await auth.createUser({ username: 'pricing_reception', password, fullName: 'Pricing Reception', roles: ['reception'] });
  const rec = (await login('pricing_reception')).body.token;
  const admin = (await login('admin')).body.token;
  const patient = await call('/api/patients', { fullName: 'اختبار تسعير الخدمة', phone: '01099990000' }, admin);
  const visit = await call('/api/visits', { patientId: patient.body.id, specialty: 'عام' }, admin);
  const code = 'PRICE-' + crypto.randomBytes(8).toString('hex');
  const service = await call('/api/services', { code, nameAr: 'خدمة اختبار التسعير', category: 'clinic', price: '175.00' }, admin);
  assert.strictEqual(service.status, 201);
  const invoice = await callMoney('/api/invoices', {
    visitId: visit.body.id,
    items: [{ serviceId: service.body.id, quantity: 1, amount: '0.01', description: 'سعر مزور' }]
  }, rec, newKey());
  assert.strictEqual(invoice.status, 201);
  const { rows } = await getPool().query('SELECT service_id, description, amount::text FROM invoice_items WHERE invoice_id = $1', [invoice.body.id]);
  assert.strictEqual(rows[0].service_id, service.body.id);
  assert.strictEqual(rows[0].description, 'خدمة اختبار التسعير');
  assert.strictEqual(rows[0].amount, '175.00');
  const manualResponse = await fetch(base + '/api/invoices', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rec}`, 'Idempotency-Key': newKey() },
    body: JSON.stringify({ visitId: visit.body.id, items: [{ description: 'سعر يدوي', amount: '1.00' }] })
  });
  assert.strictEqual(manualResponse.status, 400, 'manual description/amount payload is rejected');
});

test('invoice, payment, refund and shift close: money rules hold end to end', async () => {
  await auth.createUser({ username: 'cash1', password, fullName: 'Cashier', roles: ['cashier'] });
  await auth.createUser({ username: 'sup1', password, fullName: 'Supervisor', roles: ['cashier_supervisor'] });
  await auth.createUser({ username: 'fin1', password, fullName: 'Finance', roles: ['financial_director'] });
  const admin = (await login('admin')).body.token;
  const cash = (await login('cash1')).body.token;
  const sup = (await login('sup1')).body.token;
  const fin = (await login('fin1')).body.token;
  const rec = (await login('desk')).body.token;

  const p = await call('/api/patients', { fullName: 'مريض الفاتورة', phone: '01077770000' }, admin);
  const visit = await call('/api/visits', { patientId: p.body.id }, admin);

  // invoice: 150.50 + 3 x 0.10 = 150.80 exactly
  const items = [{ description: 'كشف', amount: '150.50', quantity: 1 }, { description: 'تحليل', amount: 0.1, quantity: 3 }];
  assert.strictEqual((await callMoney('/api/invoices', { visitId: visit.body.id, items }, rec, null)).status, 400, 'key required');
  assert.strictEqual((await callMoney('/api/invoices', { visitId: visit.body.id, items: [{ description: 'x', amount: '1.005' }] }, rec, newKey())).status, 400);
  assert.strictEqual((await callMoney('/api/invoices', { visitId: visit.body.id, items }, cash, newKey())).status, 403, 'the treasury does not create invoices');
  const inv = await callMoney('/api/invoices', { visitId: visit.body.id, items }, rec, newKey());
  assert.strictEqual(inv.status, 201);
  assert.strictEqual(inv.body.total, '150.80');
  assert.strictEqual(inv.body.status, 'sent');
  const id = inv.body.id;

  // the treasury inbox shows it, oldest first, with the patient's name
  const inbox = await call('/api/invoices?status=sent', null, cash);
  assert.ok(inbox.body.some((i) => i.id === id && i.patientName === 'مريض الفاتورة'));

  // nothing is collected before approval, and the sender cannot approve their own invoice
  assert.strictEqual((await callMoney(`/api/invoices/${id}/pay`, { amount: '100', method: 'cash', bookReceiptNumber: bk() }, cash, newKey())).status, 409);
  assert.strictEqual((await callMoney(`/api/invoices/${id}/approve`, {}, rec, newKey())).status, 403);
  const approvedInv = await callMoney(`/api/invoices/${id}/approve`, {}, cash, newKey());
  assert.strictEqual(approvedInv.status, 200);
  assert.strictEqual(approvedInv.body.status, 'approved');
  assert.strictEqual((await callMoney(`/api/invoices/${id}/approve`, {}, cash, newKey())).status, 409);

  // no shift, no money
  assert.strictEqual((await callMoney(`/api/invoices/${id}/pay`, { amount: '100', method: 'cash', bookReceiptNumber: bk() }, cash, newKey())).status, 409);
  await freeTreasury();
  const shift = await callMoney('/api/shifts/open', { openingBalance: '100', varianceReason: 'فرق اختبار' }, cash, newKey());
  assert.strictEqual(shift.status, 201);
  assert.strictEqual((await callMoney('/api/shifts/open', { openingBalance: '0', varianceReason: 'فرق اختبار' }, cash, newKey())).status, 409);

  // idempotency: same key + same request replays, nothing is charged twice
  const key = newKey();
  const idemBook = bk();
  const first = await callMoney(`/api/invoices/${id}/pay`, { amount: '100', method: 'cash', bookReceiptNumber: idemBook }, cash, key);
  assert.strictEqual(first.status, 200);
  assert.strictEqual(first.body.invoice.status, 'partial');
  assert.strictEqual(first.body.invoice.remaining, '50.80');
  const again = await callMoney(`/api/invoices/${id}/pay`, { amount: '100', method: 'cash', bookReceiptNumber: idemBook }, cash, key);
  assert.strictEqual(again.replay, 'true');
  assert.strictEqual(again.body.payment.receiptNumber, first.body.payment.receiptNumber);
  assert.strictEqual((await callMoney(`/api/invoices/${id}/pay`, { amount: '5', method: 'cash', bookReceiptNumber: idemBook }, cash, key)).status, 422);
  const { rows: [{ n }] } = await getPool().query('SELECT count(*)::int AS n FROM payments WHERE invoice_id = $1', [id]);
  assert.strictEqual(n, 1);

  // overpay is refused, and the failed key can be used again
  const k2 = newKey();
  assert.strictEqual((await callMoney(`/api/invoices/${id}/pay`, { amount: '60', method: 'cash', bookReceiptNumber: bk() }, cash, k2)).status, 409);
  const fix = await callMoney(`/api/invoices/${id}/pay`, { amount: '50.80', method: 'cash', bookReceiptNumber: bk() }, cash, k2);
  assert.strictEqual(fix.status, 200);
  assert.strictEqual(fix.body.invoice.status, 'paid');
  assert.strictEqual((await callMoney(`/api/invoices/${id}/pay`, { amount: '1', method: 'cash', bookReceiptNumber: bk() }, cash, newKey())).status, 409);

  // refunds: no one refunds alone. Reception asks with an amount, the treasury approves; the direct route is closed.
  assert.strictEqual((await callMoney(`/api/invoices/${id}/refund`, { amount: '20', method: 'card', reason: 'x' }, fin, newKey())).status, 403);
  assert.strictEqual((await callMoney(`/api/invoices/${id}/cancel-request`, { reason: 'خدمة لم تُقدم', amount: '999' }, rec, newKey())).status, 400, 'never above what was paid');
  assert.strictEqual((await callMoney(`/api/invoices/${id}/cancel-request`, { reason: 'خدمة لم تُقدم', amount: '20' }, cash, newKey())).status, 403, 'the treasury does not ask itself');
  const asked = await callMoney(`/api/invoices/${id}/cancel-request`, { reason: 'خدمة لم تُقدم', amount: '20' }, rec, newKey());
  assert.strictEqual(asked.status, 201, JSON.stringify(asked.body));
  assert.strictEqual(asked.body.kind, 'refund');
  assert.strictEqual((await callMoney(`/api/invoices/${id}/cancel-request`, { reason: 'تكرار', amount: '5' }, rec, newKey())).status, 409, 'one open request at a time');
  const decide = (token, body) => callMoney(`/api/invoices/cancel-requests/${asked.body.id}/approve`, body, token, newKey());
  // A cashier without refund rights needs a supervisor; cash comes out of a drawer, so finance needs an open shift.
  const noSup = await decide(cash, { refundMethod: 'cash' });
  assert.strictEqual(noSup.status, 403);
  assert.strictEqual(noSup.body.error.details.requiresApproval, true);
  const noDrawer = await decide(fin, { refundMethod: 'cash' });
  assert.strictEqual(noDrawer.status, 409);
  assert.strictEqual(noDrawer.body.error.code, 'FINANCIAL_LOCK');
  const refund = await decide(fin, { refundMethod: 'card' });
  assert.strictEqual(refund.status, 200, JSON.stringify(refund.body));
  assert.strictEqual(refund.body.refund.amount, '20.00');
  assert.strictEqual(refund.body.invoice.paidAmount, '130.80');
  // The refund is a credit note (F-REV-01): the 20 is not owed again, so the invoice stays settled.
  assert.strictEqual(refund.body.invoice.creditedAmount, '20.00');
  assert.strictEqual(Number(refund.body.invoice.remaining), 0);
  assert.strictEqual(refund.body.invoice.status, 'paid');
  assert.strictEqual(refund.body.request.status, 'approved');
  assert.strictEqual((await callMoney(`/api/invoices/${id}/void`, { reason: 'x' }, sup, newKey())).status, 403, 'no direct cancellation');

  // the books balance: ledger matches the payment rows, entry by entry
  const detail = await call(`/api/invoices/${id}`, null, cash);
  assert.strictEqual(detail.body.payments.length, 3);
  assert.strictEqual(detail.body.ledger.length, 3);
  const { rows: [{ net }] } = await getPool().query(
    `SELECT sum(CASE kind WHEN 'payment' THEN amount ELSE -amount END)::text AS net FROM payments WHERE invoice_id = $1`, [id]);
  assert.strictEqual(net, '130.80');
  await assert.rejects(getPool().query('UPDATE payments SET amount = 1'), /append-only/);
  await assert.rejects(getPool().query('DELETE FROM ledger_entries'), /append-only/);

  // shift close: nobody closes their own; the supervisor's count is compared with the system
  assert.strictEqual((await callMoney(`/api/shifts/${shift.body.id}/close`, { closingBalance: '250.80' }, cash, newKey())).status, 403);
  const close = await callMoney(`/api/shifts/${shift.body.id}/close`, { closingBalance: '250.00', varianceReason: 'فرق اختبار' }, sup, newKey());
  assert.strictEqual(close.status, 200);
  assert.strictEqual(close.body.expectedBalance, '250.80'); // 100 opening + 150.80 cash taken (the refund went back by card)
  assert.strictEqual(close.body.variance, '-0.80');
  assert.strictEqual((await callMoney(`/api/shifts/${shift.body.id}/close`, { closingBalance: '1' }, sup, newKey())).status, 409);
});

test('cancelling: reception asks, the treasury decides, no approval means no cancellation', async () => {
  const admin = (await login('admin')).body.token;
  const rec = (await login('desk')).body.token;
  const cash = (await login('cash1')).body.token;
  const sup = (await login('sup1')).body.token;
  const fin = (await login('fin1')).body.token;
  const p = await call('/api/patients', { fullName: 'مريض الإلغاء', phone: '01088880000' }, admin);
  const visit = await call('/api/visits', { patientId: p.body.id }, admin);
  const send = (amount = '200') => callMoney('/api/invoices',
    { visitId: visit.body.id, items: [{ description: 'كشف', amount }] }, rec, newKey());
  const approve = (invoice) => callMoney(`/api/invoices/${invoice.body.id}/approve`, {}, cash, newKey());
  const ask = (invoice, reason = 'طلب المريض') => callMoney(`/api/invoices/${invoice.body.id}/cancel-request`, { reason }, rec, newKey());
  const decide = (request, verb, body, token = cash) => callMoney(`/api/invoices/cancel-requests/${request.body.id}/${verb}`, body, token, newKey());
  await freeTreasury();
  const shift = await callMoney('/api/shifts/open', { openingBalance: '0', varianceReason: 'فرق اختبار' }, cash, newKey());
  assert.strictEqual(shift.status, 201);

  // nobody voids directly, a treasury supervisor included: only reception's request approved by the treasury
  const a = await send();
  for (const who of [cash, rec, sup, fin]) {
    assert.strictEqual((await callMoney(`/api/invoices/${a.body.id}/void`, { reason: 'خطأ إدخال' }, who, newKey())).status, 403);
  }
  const askA = await ask(a, 'خطأ إدخال');
  assert.strictEqual((await decide(askA, 'approve', {})).body.invoice.status, 'voided');
  assert.strictEqual((await callMoney(`/api/invoices/${a.body.id}/pay`, { amount: '10', method: 'cash', bookReceiptNumber: bk() }, cash, newKey())).status, 409);

  // treasury returns an invoice with a reason; it cannot be approved or paid
  const b = await send();
  assert.strictEqual((await callMoney(`/api/invoices/${b.body.id}/return`, {}, cash, newKey())).status, 400, 'reason required');
  const returned = await callMoney(`/api/invoices/${b.body.id}/return`, { reason: 'بند خاطئ' }, cash, newKey());
  assert.strictEqual(returned.body.status, 'returned');
  assert.strictEqual(returned.body.returnReason, 'بند خاطئ');
  assert.strictEqual((await approve(b)).status, 409);
  assert.strictEqual((await callMoney(`/api/invoices/${b.body.id}/pay`, { amount: '10', method: 'cash', bookReceiptNumber: bk() }, cash, newKey())).status, 409);

  // reception only files a request; until the treasury approves, nothing changes
  assert.strictEqual((await callMoney(`/api/invoices/${b.body.id}/cancel-request`, {}, rec, newKey())).status, 400, 'reason required');
  assert.strictEqual((await callMoney(`/api/invoices/${b.body.id}/cancel-request`, { reason: 'x' }, cash, newKey())).status, 403, 'treasury does not file requests');
  const askB = await ask(b, 'تصحيح وإعادة إرسال');
  assert.strictEqual(askB.status, 201);
  assert.strictEqual((await ask(b, 'مرة أخرى')).status, 409, 'one pending request at a time');
  const waiting = await call(`/api/invoices/${b.body.id}`, null, rec);
  assert.strictEqual(waiting.body.status, 'returned', 'not cancelled before approval');
  assert.strictEqual(waiting.body.cancelRequest.status, 'pending');
  const inbox = await call('/api/invoices/cancel-requests', null, cash);
  assert.ok(inbox.body.some((r) => r.id === askB.body.id && r.invoiceNumber === b.body.invoiceNumber
    && r.reason === 'تصحيح وإعادة إرسال' && r.patientName === 'مريض الإلغاء'));
  assert.strictEqual((await call('/api/invoices/cancel-requests', null, rec)).status, 403);
  assert.strictEqual((await decide(askB, 'approve', {}, rec)).status, 403, 'reception cannot approve');
  const done = await decide(askB, 'approve', {});
  assert.strictEqual(done.status, 200);
  assert.strictEqual(done.body.invoice.status, 'voided');
  assert.strictEqual(done.body.request.status, 'approved');
  assert.strictEqual((await decide(askB, 'approve', {})).status, 409, 'decided once');

  // a rejected request leaves the invoice untouched; a new request can still be approved
  const c = await send();
  assert.strictEqual((await approve(c)).status, 200);
  const askC = await ask(c, 'تراجع المريض');
  assert.strictEqual((await decide(askC, 'reject', {})).status, 400, 'rejection needs a note');
  const rejected = await decide(askC, 'reject', { note: 'الخدمة قُدمت' });
  assert.strictEqual(rejected.body.request.status, 'rejected');
  assert.strictEqual(rejected.body.invoice.status, 'approved');
  const afterReject = await call(`/api/invoices/${c.body.id}`, null, rec);
  assert.strictEqual(afterReject.body.status, 'approved');
  assert.strictEqual(afterReject.body.cancelRequest.decisionNote, 'الخدمة قُدمت');
  const askC2 = await ask(c, 'تأكد أن الخدمة لم تُقدم');
  assert.strictEqual(askC2.status, 201);
  assert.strictEqual((await decide(askC2, 'approve', {})).body.invoice.status, 'voided');

  // paid/partially-paid invoice: reception can request cancellation/refund; treasury refunds then approves
  const e = await send('100');
  assert.strictEqual((await approve(e)).status, 200);
  assert.strictEqual((await callMoney(`/api/invoices/${e.body.id}/pay`, { amount: '10', method: 'cash', bookReceiptNumber: bk() }, cash, newKey())).status, 200);
  const askE = await ask(e, 'المريض لم يستلم الخدمة');
  assert.strictEqual(askE.status, 201, 'paid invoice can be requested for cancellation/refund');
  // approval is blocked while money is still on the invoice (treasury must refund first)
  assert.strictEqual((await decide(askE, 'approve', {})).status, 409, 'refund required before approval');
  assert.strictEqual((await decide(askE, 'approve', { refundMethod: 'cash' })).status, 400, 'original receipt must be back');
  // the cashier with the open drawer gives the money back on the card, a supervisor approving, original receipt in hand
  const approvedWithRefund = await decide(askE, 'approve', { refundMethod: 'card', originalReceiptReturned: true, note: 'رد ثم إلغاء', approvalUsername: 'sup1', approvalPassword: password });
  assert.strictEqual(approvedWithRefund.status, 200, JSON.stringify(approvedWithRefund.body));
  assert.strictEqual(approvedWithRefund.body.invoice.status, 'voided');
  assert.strictEqual(Number(approvedWithRefund.body.refund.amount), 10);

  // the treasury confirms the cancellation, returns the money and takes the original receipt in one step
  const f = await send('60');
  assert.strictEqual((await approve(f)).status, 200);
  assert.strictEqual((await callMoney(`/api/invoices/${f.body.id}/pay`, { amount: '60', method: 'cash', bookReceiptNumber: bk() }, cash, newKey())).status, 200);
  const askF = await ask(f);
  // Handing money back needs a supervisor besides the cashier who decides (F-SOD-04).
  const alone = await decide(askF, 'approve', { refundMethod: 'cash', originalReceiptReturned: true });
  assert.strictEqual(alone.status, 403);
  assert.strictEqual(alone.body.error.details.requiresApproval, true, JSON.stringify(alone.body));
  const out = await decide(askF, 'approve', { refundMethod: 'cash', originalReceiptReturned: true, approvalUsername: 'sup1', approvalPassword: password });
  assert.strictEqual(out.status, 200, JSON.stringify(out.body));
  assert.strictEqual(out.body.invoice.status, 'voided');
  assert.strictEqual(Number(out.body.invoice.paidAmount), 0);
  assert.strictEqual(out.body.refund.kind, 'refund');
  assert.strictEqual(Number(out.body.refund.amount), 60);

  // segregation of duties: nobody decides their own request or approves their own invoice
  const d = await callMoney('/api/invoices', { visitId: visit.body.id, items: [{ description: 'كشف', amount: '50' }] }, admin, newKey());
  assert.strictEqual(d.status, 201);
  assert.strictEqual((await callMoney(`/api/invoices/${d.body.id}/approve`, {}, admin, newKey())).status, 403);
  const askD = await callMoney(`/api/invoices/${d.body.id}/cancel-request`, { reason: 'اختبار' }, admin, newKey());
  assert.strictEqual(askD.status, 201);
  assert.strictEqual((await decide(askD, 'approve', {}, admin)).status, 403);
});

test('reception sends a consultation for a chosen doctor; the visit carries that doctor', async () => {
  const admin = (await login('admin')).body.token;
  const rec = (await login('desk')).body.token;
  const doc = await call('/api/users', { username: 'dr_kind', password: 'Str0ng-Passw0rd!x', fullName: 'د. باطنة', roles: ['doctor'], specialties: ['باطنة'] }, admin);
  assert.strictEqual(doc.status, 201);
  const svc = await call('/api/services', { code: 'CLINIC-INT-F', nameAr: 'استشارة باطنة', category: 'clinic', price: '90', specialty: 'باطنة', visitKind: 'consultation' }, admin);
  assert.strictEqual(svc.body.visitKind, 'consultation');
  const p = await call('/api/patients', { fullName: 'مريض الاستشارة', phone: '01077771234' }, admin);
  const inv = await callMoney('/api/invoices', { patientId: p.body.id, doctorId: doc.body.id, specialty: 'باطنة', items: [{ serviceId: svc.body.id }] }, rec, newKey());
  assert.strictEqual(inv.status, 201);
  assert.strictEqual(Number(inv.body.total), 90);
  const visit = await call(`/api/visits/${inv.body.visitId}`, null, admin);
  assert.strictEqual(visit.body.doctorId, doc.body.id);
  const bad = await callMoney('/api/invoices', { patientId: p.body.id, doctorId: 999999, items: [{ serviceId: svc.body.id }] }, rec, newKey());
  assert.strictEqual(bad.status, 400);
});

test('nurse registers the patient and opens a manual ticket; reception completes companion data', async () => {
  const admin = (await login('admin')).body.token;
  const rec = (await login('desk')).body.token;
  await call('/api/users', { username: 'er_nurse', password, fullName: 'ممرضة', roles: ['nurse'] }, admin);
  // An account an administrator opens asks for a new password first; this test is about the ER flow.
  await getPool().query("UPDATE users SET must_change_password = false WHERE username = 'er_nurse'");
  const nurse = (await login('er_nurse')).body.token;
  const p = await call('/api/patients', { fullName: 'مريض التذكرة اليدوية', phone: '01066661234' }, nurse);
  assert.strictEqual(p.status, 201);
  const ticket = await call('/api/er/tickets', { patientId: p.body.id, complaint: 'إغماء', isManual: true, manualTicketRef: 'M-7' }, nurse);
  assert.strictEqual(ticket.status, 201);
  const res = await fetch(`${base}/api/er/tickets/${ticket.body.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rec}` },
    body: JSON.stringify({ companionName: 'أخو المريض', companionPhone: '0100', complaint: '' })
  });
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.companion.name, 'أخو المريض');
  assert.strictEqual(body.complaint, 'إغماء');
});

test('inpatient stay: source, daily fees, lab order during the stay, transfer sends the account once', async () => {
  const admin = (await login('admin')).body.token;
  const svc = async (code, category, price) => (await call('/api/services', { code, nameAr: code, category, price }, admin)).body.id;
  const room = await svc('T-ROOM', 'room', '300');
  const nursing = await svc('T-NURSE', 'nursing', '50');
  const cbc = await svc('T-CBC', 'lab', '70');
  const p = await call('/api/patients', { fullName: 'مريض التنويم', phone: '01055551234' }, admin);
  const { rows } = await getPool().query(
    "INSERT INTO beds (code, ward, status, branch_id) VALUES ('T-BED','باطنة','available',1) RETURNING id");
  const adm = await call('/api/admissions', { patientId: p.body.id, bedId: rows[0].id, roomServiceId: room, nursingServiceId: nursing, admissionSource: 'emergency' }, admin);
  assert.strictEqual(adm.status, 201);
  assert.strictEqual(adm.body.admissionSource, 'emergency');
  const first = await call(`/api/admissions/${adm.body.id}/charges`, null, admin);
  assert.strictEqual(first.body.runningTotal, '350.00');
  assert.strictEqual((await call(`/api/admissions/${adm.body.id}/charges`, null, admin)).body.runningTotal, '350.00', 'accrues once a day');
  assert.strictEqual((await call(`/api/admissions/${adm.body.id}/charges`, { serviceId: cbc, chargeType: 'lab' }, admin)).status, 201);
  const worklist = await call('/api/orders/worklist/lab', null, admin);
  assert.ok(JSON.stringify(worklist.body).includes('T-CBC'), 'the lab sees the order before discharge');
  const out = await call(`/api/admissions/${adm.body.id}/discharge`, { reason: 'تحويل لمستشفى آخر', type: 'transfer' }, admin);
  assert.strictEqual(out.body.dischargeType, 'transfer');
  assert.strictEqual(Number(out.body.finalInvoice.total), 420);
});

test('two identical payment requests at the same moment charge once', async () => {
  const admin = (await login('admin')).body.token;
  const rec = (await login('desk')).body.token;
  const cash = (await login('cash1')).body.token;
  const p = await call('/api/patients', { fullName: 'مريض التزامن', phone: '01099990000' }, admin);
  const visit = await call('/api/visits', { patientId: p.body.id }, admin);
  const inv = await callMoney('/api/invoices', { visitId: visit.body.id, items: [{ description: 'كشف', amount: '80' }] }, rec, newKey());
  assert.strictEqual((await callMoney(`/api/invoices/${inv.body.id}/approve`, {}, cash, newKey())).status, 200);
  const key = newKey();
  const concBook = bk();
  const results = await Promise.all([1, 2, 3].map(() =>
    callMoney(`/api/invoices/${inv.body.id}/pay`, { amount: '80', method: 'card', bookReceiptNumber: concBook }, cash, key)));
  assert.ok(results.some((r) => r.status === 200));
  assert.ok(results.every((r) => [200, 409].includes(r.status)));
  const { rows: [{ n }] } = await getPool().query('SELECT count(*)::int AS n FROM payments WHERE invoice_id = $1', [inv.body.id]);
  assert.strictEqual(n, 1);
});

test('a paper receipt number confirms one patient once (F-CTRL-05)', async () => {
  const admin = (await login('admin')).body.token;
  const rec = (await login('desk')).body.token;
  const cash = (await login('cash1')).body.token;
  const approvedInvoice = async (patientId, amount) => {
    const visit = await call('/api/visits', { patientId }, admin);
    const inv = await callMoney('/api/invoices', { visitId: visit.body.id, items: [{ description: 'كشف', amount }] }, rec, newKey());
    assert.strictEqual((await callMoney(`/api/invoices/${inv.body.id}/approve`, {}, cash, newKey())).status, 200);
    return inv.body.id;
  };
  const p1 = await call('/api/patients', { fullName: 'مريض سند أول', phone: '01099990011' }, admin);
  const p2 = await call('/api/patients', { fullName: 'مريض سند ثان', phone: '01099990012' }, admin);
  const a = await approvedInvoice(p1.body.id, '30');
  const b = await approvedInvoice(p1.body.id, '20');
  const c = await approvedInvoice(p2.body.id, '40');
  const book = bk();
  const pay = (id, amount, number = book) => callMoney(`/api/invoices/${id}/pay`, { amount, method: 'card', bookReceiptNumber: number }, cash, newKey());

  assert.strictEqual((await pay(a, '10')).status, 200);
  assert.strictEqual((await pay(a, '20')).status, 409, 'a second payment of the same invoice needs its own receipt');
  assert.strictEqual((await pay(b, '20')).status, 200, 'one receipt may cover two invoices of the same patient');
  const other = await pay(c, '40');
  assert.strictEqual(other.status, 409, 'another patient cannot reuse the receipt');
  assert.match(other.body.error.message, /مستخدم من قبل/);
  assert.strictEqual((await pay(a, '20', bk())).status, 200);
});

test('payment and shift close serialize on the same shift row', async () => {
  const admin = (await login('admin')).body.token;
  const rec = (await login('desk')).body.token;
  const sup = (await login('sup1')).body.token;
  const username = `cash_lock_${crypto.randomBytes(4).toString('hex')}`;
  await auth.createUser({ username, password, fullName: 'Lock Test Cashier', roles: ['cashier'] });
  const cash = (await login(username)).body.token;
  const patient = await call('/api/patients', { fullName: 'مريض قفل الوردية', phone: '01022223333' }, admin);
  const visit = await call('/api/visits', { patientId: patient.body.id }, admin);
  const invoice = await callMoney('/api/invoices',
    { visitId: visit.body.id, items: [{ description: 'اختبار تزامن', amount: '25' }] }, rec, newKey());
  assert.strictEqual(invoice.status, 201);
  assert.strictEqual((await callMoney(`/api/invoices/${invoice.body.id}/approve`, {}, cash, newKey())).status, 200);
  await freeTreasury();
  const shift = await callMoney('/api/shifts/open', { openingBalance: '10', varianceReason: 'فرق اختبار' }, cash, newKey());
  assert.strictEqual(shift.status, 201);

  const blocker = await getPool().connect();
  let transactionOpen = false;
  try {
    await blocker.query('BEGIN');
    transactionOpen = true;
    await blocker.query('SELECT id FROM shifts WHERE id = $1 FOR UPDATE', [shift.body.id]);
    let paymentDone = false;
    const paymentPromise = callMoney(`/api/invoices/${invoice.body.id}/pay`,
      { amount: '25', method: 'cash', bookReceiptNumber: bk() }, cash, newKey())
      .then((result) => { paymentDone = true; return result; });
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.strictEqual(paymentDone, false, 'payment waits for the locked open shift');

    let closeDone = false;
    const closePromise = callMoney(`/api/shifts/${shift.body.id}/close`, { closingBalance: '0', varianceReason: 'فرق اختبار' }, sup, newKey())
      .then((result) => { closeDone = true; return result; });
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.strictEqual(closeDone, false, 'close waits for the same shift lock');
    await blocker.query('COMMIT');
    transactionOpen = false;
    const [payment, closed] = await Promise.all([paymentPromise, closePromise]);
    assert.ok([200, 409].includes(payment.status));
    assert.strictEqual(closed.status, 200);
    const { rows: [storedShift] } = await getPool().query(
      'SELECT status, expected_balance FROM shifts WHERE id = $1', [shift.body.id]);
    const { rows: [storedPayment] } = await getPool().query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(amount),0)::text AS amount
         FROM payments WHERE shift_id = $1 AND invoice_id = $2 AND kind = 'payment'`, [shift.body.id, invoice.body.id]);
    assert.strictEqual(storedShift.status, 'closed');
    if (payment.status === 200) {
      assert.strictEqual(storedPayment.n, 1);
      assert.strictEqual(storedPayment.amount, '25.00');
      assert.strictEqual(storedShift.expected_balance, '35.00');
    } else {
      assert.strictEqual(storedPayment.n, 0);
      assert.strictEqual(storedShift.expected_balance, '10.00');
    }
  } finally {
    if (transactionOpen) await blocker.query('ROLLBACK');
    blocker.release();
  }
});

// ---------------- Phase 2: discounts and approvals ----------------

test('discounts: staff limit, supervisor approval and exact NUMERIC totals', async () => {
  const admin = (await login('admin')).body.token;
  const rec = (await login('desk')).body.token;
  const patient = await call('/api/patients', { fullName: 'مريض خصم', phone: '01088880000' }, admin);
  const visit = await call('/api/visits', { patientId: patient.body.id }, admin);
  const items = [{ description: 'كشف عيادة', amount: '100.00' }];

  const denied = await callMoney('/api/invoices', {
    visitId: visit.body.id, items, discountPercent: 10, discountReason: 'حالة اجتماعية'
  }, rec, newKey());
  assert.strictEqual(denied.status, 403);
  assert.strictEqual(denied.body.error.details.requiresApproval, true);
  assert.strictEqual(denied.body.error.details.maxPercent, 5);

  const approved = await callMoney('/api/invoices', {
    visitId: visit.body.id, items, discountPercent: 10, discountReason: 'حالة اجتماعية',
    approvalUsername: 'sup1', approvalPassword: password
  }, rec, newKey());
  assert.strictEqual(approved.status, 201);
  assert.strictEqual(approved.body.subtotal, '100.00');
  assert.strictEqual(approved.body.discount, '10.00');
  assert.strictEqual(approved.body.total, '90.00');
  assert.ok(approved.body.discountApprovedBy);

  const ownLimit = await callMoney('/api/invoices', {
    visitId: visit.body.id, items, discountPercent: 5, discountReason: 'خصم موظف'
  }, rec, newKey());
  assert.strictEqual(ownLimit.status, 201);
  assert.strictEqual(ownLimit.body.total, '95.00');

  const noReason = await callMoney('/api/invoices', {
    visitId: visit.body.id, items, discountPercent: 5
  }, rec, newKey());
  assert.strictEqual(noReason.status, 400);
});

// ---------------- Phase 2: reports ----------------

test('reports: financial permission enforced and daily revenue is DB-backed', async () => {
  const fin = (await login('fin1')).body.token;
  const cash = (await login('cash1')).body.token;
  assert.strictEqual((await call('/api/reports/daily-revenue', null, cash)).status, 403);
  const report = await call('/api/reports/daily-revenue', null, fin);
  assert.strictEqual(report.status, 200);
  assert.match(report.body.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Number(report.body.collected) > 0, 'payments from earlier tests are counted');
  assert.ok('cash' in report.body.byMethod);
  const flow = await call('/api/reports/patient-flow', null, fin);
  assert.strictEqual(flow.status, 200);
  assert.ok(flow.body.newPatients >= 1);
});

// ---------------- Phase 3: EMR notes and orders ----------------

test('EMR: notes persist, allergies travel with the encounter, orders follow the workflow', async () => {
  const admin = (await login('admin')).body.token;
  const doctor = (await login('doctor')).body.token;
  const reception = (await login('desk')).body.token;

  const patient = await call('/api/patients', {
    fullName: 'مريض العيادة', phone: '01077770000', allergies: ['بنسلين']
  }, admin);
  assert.strictEqual(patient.status, 201);
  const { rows: [docRow] } = await getPool().query("SELECT id FROM users WHERE username = 'doctor'");
  const visit = await call('/api/visits', { patientId: patient.body.id, specialty: 'باطنة', doctorId: docRow.id }, admin);
  assert.strictEqual(visit.status, 201);

  // A doctor who is not assigned to the visit cannot write to this patient's record.
  await auth.createUser({ username: 'doctor_other', password, fullName: 'Other Doctor', roles: ['doctor'] });
  const otherDoctor = (await login('doctor_other')).body.token;
  const outOfScope = await call('/api/emr/notes', { visitId: visit.body.id, chiefComplaint: 'خارج النطاق' }, otherDoctor);
  assert.strictEqual(outOfScope.status, 403);

  // Reception cannot write clinical notes.
  const forbidden = await call('/api/emr/notes', {
    visitId: visit.body.id, chiefComplaint: 'لا يجب أن يُحفظ'
  }, reception);
  assert.strictEqual(forbidden.status, 403);

  const note = await call('/api/emr/notes', {
    visitId: visit.body.id,
    chiefComplaint: 'حرارة وسعال',
    history: 'منذ ثلاثة أيام',
    examination: 'احتقان بالحلق',
    diagnosis: ['J06.9'],
    plan: 'مضاد حيوي ومتابعة',
    specialty: 'باطنة'
  }, doctor);
  assert.strictEqual(note.status, 201);
  assert.deepStrictEqual(note.body.diagnosis, ['J06.9']);
  assert.strictEqual(note.body.doctorName, 'Doctor');

  const encounter = await call(`/api/visits/${visit.body.id}/encounter`, null, doctor);
  assert.strictEqual(encounter.status, 200);
  assert.deepStrictEqual(encounter.body.patient.allergies, ['بنسلين']);
  assert.strictEqual(encounter.body.notes.length, 1);
  assert.strictEqual(encounter.body.notes[0].chiefComplaint, 'حرارة وسعال');

  const order = await call('/api/emr/orders', {
    visitId: visit.body.id,
    orderType: 'lab',
    items: [{ code: '58410-2', name: 'CBC' }],
    priority: 'urgent'
  }, doctor);
  assert.strictEqual(order.status, 201);
  assert.strictEqual(order.body.status, 'pending');

  const worklist = await call('/api/orders/worklist/lab?status=pending', null, doctor);
  assert.strictEqual(worklist.status, 200);
  assert.ok(worklist.body.some((o) => o.id === order.body.id && o.patientName === 'مريض العيادة'));

  const manualPaid = await call(`/api/orders/${order.body.id}/status`, { status: 'paid' }, doctor);
  assert.strictEqual(manualPaid.status, 409, 'paid is set by the treasury, not by hand');
  await payOrder(order.body.id);
  for (const status of ['in_progress', 'completed']) {
    const moved = await call(`/api/orders/${order.body.id}/status`, { status }, doctor);
    assert.strictEqual(moved.status, 200, `transition to ${status}`);
    assert.strictEqual(moved.body.status, status);
  }
  const backwards = await call(`/api/orders/${order.body.id}/status`, { status: 'in_progress' }, doctor);
  assert.strictEqual(backwards.status, 409);

  const longitudinal = await call(`/api/patients/${patient.body.id}/notes`, null, doctor);
  assert.strictEqual(longitudinal.status, 200);
  assert.strictEqual(longitudinal.body.length, 1);
});

// ---------------- Phase 4: laboratory and radiology ----------------

test('lab and radiology: payment first, sample, critical results, report verification', async () => {
  await auth.createUser({ username: 'lab1', password, fullName: 'Lab Tech', roles: ['lab_tech'] });
  await auth.createUser({ username: 'rad1', password, fullName: 'Radiology Tech', roles: ['radiology_tech'] });
  // a second pair of eyes verifies what the first entered
  await auth.createUser({ username: 'lab2', password, fullName: 'Lab Tech 2', roles: ['lab_tech'] });
  await auth.createUser({ username: 'rad2', password, fullName: 'Radiology Tech 2', roles: ['radiology_tech'] });
  const admin = (await login('admin')).body.token;
  const doctor = (await login('doctor')).body.token;
  const labTech = (await login('lab1')).body.token;
  const radTech = (await login('rad1')).body.token;

  const patient = await call('/api/patients', { fullName: 'مريض تحاليل', phone: '01066660000' }, admin);
  const { rows: [docRow2] } = await getPool().query("SELECT id FROM users WHERE username = 'doctor'");
  const visit = await call('/api/visits', { patientId: patient.body.id, doctorId: docRow2.id }, admin);

  const labOrder = await call('/api/emr/orders', {
    visitId: visit.body.id, orderType: 'lab', items: [{ name: 'CBC' }]
  }, doctor);
  assert.strictEqual(labOrder.status, 201);

  const early = await call('/api/lab/samples', { orderId: labOrder.body.id }, labTech);
  assert.strictEqual(early.status, 409, 'no sample before payment');

  await payOrder(labOrder.body.id);
  const sample = await call('/api/lab/samples', { orderId: labOrder.body.id, sampleType: 'blood' }, labTech);
  assert.strictEqual(sample.status, 201);
  assert.match(sample.body.barcode, /^LAB/);

  const duplicate = await call('/api/lab/samples', { orderId: labOrder.body.id }, labTech);
  assert.strictEqual(duplicate.status, 409);

  const result = await call('/api/lab/results', {
    orderId: labOrder.body.id,
    tests: [
      { code: '718-7', name: 'Hemoglobin', value: '7.2', unit: 'g/dL', referenceRange: '12-16', flag: 'critical' },
      { code: '4544-3', name: 'Hematocrit', value: '22', unit: '%', referenceRange: '36-46', flag: 'low' }
    ]
  }, labTech);
  assert.strictEqual(result.status, 201);
  assert.strictEqual(result.body.critical, true);
  assert.strictEqual(result.body.version, 1);
  assert.strictEqual((await call(`/api/orders/${labOrder.body.id}`, null, doctor)).body.status, 'completed');

  assert.strictEqual((await call(`/api/lab/results/${result.body.id}/verify`, {}, labTech)).status, 403, 'not by the one who entered it');
  const verified = await call(`/api/lab/results/${result.body.id}/verify`, {}, (await login('lab2')).body.token);
  assert.strictEqual(verified.status, 200);
  assert.strictEqual(verified.body.status, 'verified');

  const patientResults = await call(`/api/patients/${patient.body.id}/lab-results`, null, doctor);
  assert.strictEqual(patientResults.status, 200);
  assert.strictEqual(patientResults.body.length, 1);
  assert.strictEqual(patientResults.body[0].tests[0].code, '718-7');

  const radOrder = await call('/api/emr/orders', {
    visitId: visit.body.id, orderType: 'radiology', items: [{ name: 'Chest X-ray' }]
  }, doctor);
  const earlyReport = await call('/api/radiology/reports', {
    orderId: radOrder.body.id, modality: 'XRAY', impression: 'سليم'
  }, radTech);
  assert.strictEqual(earlyReport.status, 409);

  await payOrder(radOrder.body.id);
  const report = await call('/api/radiology/reports', {
    orderId: radOrder.body.id, modality: 'XRAY', bodyPart: 'الصدر',
    findings: 'لا توجد بؤر مرضية', impression: 'صورة طبيعية'
  }, radTech);
  assert.strictEqual(report.status, 201);
  assert.strictEqual(report.body.status, 'final');
  assert.strictEqual((await call(`/api/orders/${radOrder.body.id}`, null, doctor)).body.status, 'completed');

  assert.strictEqual((await call(`/api/radiology/reports/${report.body.id}/verify`, {}, radTech)).status, 403, 'not by its writer');
  const verifiedReport = await call(`/api/radiology/reports/${report.body.id}/verify`, {}, (await login('rad2')).body.token);
  assert.strictEqual(verifiedReport.status, 200);
  assert.strictEqual(verifiedReport.body.status, 'verified');

  const doctorRead = await call(`/api/patients/${patient.body.id}/radiology-reports`, null, doctor);
  assert.strictEqual(doctorRead.status, 200);
  assert.strictEqual(doctorRead.body.length, 1);
});

// ---------------- Phase 5: inpatient ----------------

test('inpatient: admission locks the bed, nursing notes append, discharge frees it to cleaning', async () => {
  await auth.createUser({ username: 'nurse1', password, fullName: 'Nurse One', roles: ['nurse'] });
  const admin = (await login('admin')).body.token;
  const doctor = (await login('doctor')).body.token;
  const nurse = (await login('nurse1')).body.token;
  const reception = (await login('desk')).body.token;

  const patient = await call('/api/patients', { fullName: 'مريض داخلي', phone: '01055550000' }, admin);
  const beds = await call('/api/beds', null, nurse);
  assert.strictEqual(beds.status, 200);
  assert.ok(beds.body.length >= 12);
  const bed = beds.body.find((b) => b.status === 'available');
  assert.ok(bed, 'a seeded available bed exists');

  assert.strictEqual((await call('/api/admissions', null, reception)).status, 403);

  const admission = await call('/api/admissions', {
    patientId: patient.body.id, bedId: bed.id, diagnosis: 'التهاب رئوي'
  }, doctor);
  assert.strictEqual(admission.status, 201);
  assert.strictEqual(admission.body.status, 'active');

  const duplicate = await call('/api/admissions', {
    patientId: patient.body.id, bedId: bed.id
  }, doctor);
  assert.strictEqual(duplicate.status, 409);

  const occupied = (await call('/api/beds', null, nurse)).body.find((b) => b.id === bed.id);
  assert.strictEqual(occupied.status, 'occupied');
  assert.strictEqual(occupied.patientName, 'مريض داخلي');

  const blocked = await call(`/api/beds/${bed.id}/status`, { status: 'maintenance' }, nurse);
  assert.strictEqual(blocked.status, 409);

  const note = await call(`/api/admissions/${admission.body.id}/notes`, {
    note: 'المريض مستقر', vitals: { temp: '37.2', bp: '120/80', pulse: 82, spo2: 97 }
  }, nurse);
  assert.strictEqual(note.status, 201);
  assert.strictEqual(note.body.vitals.spo2, 97);
  assert.strictEqual(note.body.nurseName, 'Nurse One');

  const notes = await call(`/api/admissions/${admission.body.id}/notes`, null, nurse);
  assert.strictEqual(notes.status, 200);
  assert.strictEqual(notes.body.length, 1);

  const discharged = await call(`/api/admissions/${admission.body.id}/discharge`, {
    reason: 'تحسن'
  }, doctor);
  assert.strictEqual(discharged.status, 200);
  assert.strictEqual(discharged.body.status, 'discharged');

  const cleaned = (await call('/api/beds', null, nurse)).body.find((b) => b.id === bed.id);
  assert.strictEqual(cleaned.status, 'cleaning');

  assert.strictEqual((await call(`/api/admissions/${admission.body.id}/discharge`, {}, doctor)).status, 409);

  const freed = await call(`/api/beds/${bed.id}/status`, { status: 'available' }, nurse);
  assert.strictEqual(freed.status, 200);
  assert.strictEqual(freed.body.status, 'available');

  assert.strictEqual((await call(`/api/beds/${bed.id}/status`, { status: 'occupied' }, nurse)).status, 409);

  const history = await call('/api/admissions?status=discharged', null, doctor);
  assert.ok(history.body.some((a) => a.id === admission.body.id));
});

// ---------------- Phase 6: emergency ----------------

test('emergency: triage re-orders acuity, treatment and closure are audited', async () => {
  const admin = (await login('admin')).body.token;
  const reception = (await login('desk')).body.token;
  const nurse = (await login('nurse1')).body.token;
  const doctor = (await login('doctor')).body.token;

  const patient = await call('/api/patients', { fullName: 'حالة طوارئ', phone: '01044440001' }, admin);
  const ticket = await call('/api/er/tickets', {
    patientId: patient.body.id, complaint: 'ألم صدر', triageLevel: 3
  }, reception);
  assert.strictEqual(ticket.status, 201);
  assert.match(ticket.body.ticketNumber, /^ER/);
  assert.strictEqual(ticket.body.status, 'waiting');

  const invalid = await call('/api/er/tickets', {
    patientId: patient.body.id, complaint: 'خطأ', triageLevel: 9
  }, reception);
  assert.strictEqual(invalid.status, 400);

  const triaged = await call(`/api/er/tickets/${ticket.body.id}/triage`, {
    triageLevel: 1, vitals: { bp: '90/60', pulse: 120, spo2: 91 }
  }, nurse);
  assert.strictEqual(triaged.status, 200);
  assert.strictEqual(triaged.body.status, 'triaged');
  assert.strictEqual(triaged.body.triageLevel, 1);

  const board = await call('/api/er/tickets', null, nurse);
  assert.strictEqual(board.status, 200);
  assert.ok(board.body.some((t) => t.id === ticket.body.id && t.patientName === 'حالة طوارئ'));

  const started = await call(`/api/er/tickets/${ticket.body.id}/start`, {}, doctor);
  assert.strictEqual(started.status, 200);
  assert.strictEqual(started.body.status, 'in_treatment');
  assert.ok(started.body.doctorId);

  const closed = await call(`/api/er/tickets/${ticket.body.id}/close`, {
    status: 'discharged', disposition: 'استبعاد جلطة، متابعة عيادة'
  }, doctor);
  assert.strictEqual(closed.status, 200);
  assert.strictEqual(closed.body.status, 'discharged');
  assert.ok(closed.body.closedAt);

  assert.strictEqual((await call(`/api/er/tickets/${ticket.body.id}/close`, { status: 'left' }, doctor)).status, 409);
  const closedBoard = await call('/api/er/tickets', null, nurse);
  assert.ok(!closedBoard.body.some((t) => t.id === ticket.body.id));
  const history = await call('/api/er/tickets?status=discharged', null, nurse);
  assert.ok(history.body.some((t) => t.id === ticket.body.id));
});

// ---------------- Phase 7: operating rooms and CSSD ----------------

test('surgery: overlaps, sterile trays, checklist gating and fees', async () => {
  const admin = (await login('admin')).body.token;
  const doctor = (await login('doctor')).body.token;
  const nurse = (await login('nurse1')).body.token;
  const reception = (await login('desk')).body.token;
  const ids = Object.fromEntries((await getPool().query('SELECT username, id FROM users')).rows.map((u) => [u.username, u.id]));
  await getPool().query("UPDATE users SET is_active = true WHERE username = 'doctor'");
  await getPool().query("UPDATE settings SET value = '{\"surgeon\": \"500\", \"nurse\": \"50.50\"}' WHERE key = 'surgery_fees'");

  const patient = await call('/api/patients', { fullName: 'مريض عملية', phone: '01055550001' }, admin);
  assert.strictEqual(patient.status, 201, JSON.stringify(patient.body));
  const room = (await call('/api/or/rooms', null, doctor)).body[0];
  const at = new Date(Date.now() + 3600e3).toISOString();
  const request = {
    patientId: patient.body.id, roomId: room.id, surgeonId: ids.doctor, procedureName: 'استئصال الزائدة',
    scheduledAt: at, durationMin: 60, team: [{ userId: ids.nurse1, role: 'nurse' }]
  };
  assert.strictEqual((await call('/api/surgeries', request, reception)).status, 403);
  const created = await call('/api/surgeries', request, doctor);
  assert.strictEqual(created.status, 201, JSON.stringify(created.body));
  assert.deepStrictEqual(created.body.team.map((m) => [m.role, m.fee]), [['nurse', '50.50'], ['surgeon', '500.00']]);
  assert.strictEqual((await call('/api/surgeries', request, doctor)).status, 409);
  const base = `/api/surgeries/${created.body.id}`;

  const tray = await call('/api/cssd/trays', { code: 'T-1', name: 'طقم عام' }, nurse);
  assert.strictEqual(tray.status, 201);
  assert.strictEqual((await call(`${base}/trays`, { trayId: tray.body.id }, nurse)).status, 409);
  await call(`/api/cssd/trays/${tray.body.id}/cycles`, { method: 'steam', result: 'failed', validDays: 7 }, nurse);
  assert.strictEqual((await call(`${base}/trays`, { trayId: tray.body.id }, nurse)).status, 409);
  await call(`/api/cssd/trays/${tray.body.id}/cycles`, { method: 'steam', result: 'passed', validDays: 7 }, nurse);
  assert.strictEqual((await call(`${base}/trays`, { trayId: tray.body.id }, nurse)).status, 200);

  const sign = (stage, items) => call(`${base}/checklist`, { stage, items }, nurse);
  assert.strictEqual((await call(`${base}/start`, {}, doctor)).status, 409);
  assert.strictEqual((await sign('time_out', ['team', 'procedure', 'antibiotic', 'imaging'])).status, 409);
  assert.strictEqual((await sign('sign_in', ['identity'])).status, 400);
  assert.strictEqual((await sign('sign_in', ['identity', 'site', 'consent', 'anesthesia', 'allergies'])).status, 200);
  assert.strictEqual((await sign('time_out', ['team', 'procedure', 'antibiotic', 'imaging'])).status, 200);
  assert.strictEqual((await call(`${base}/start`, {}, nurse)).status, 403);
  assert.strictEqual((await call(`${base}/start`, {}, doctor)).body.status, 'in_progress');
  assert.strictEqual((await call(`${base}/complete`, {}, doctor)).status, 409);
  assert.strictEqual((await sign('sign_out', ['counts', 'specimens', 'equipment'])).status, 200);
  assert.strictEqual((await call(`${base}/complete`, {}, doctor)).body.status, 'completed');
  // Completing posts one balanced journal: team fees (500 + 50.50) expensed against fees payable
  const fees = await getPool().query(
    `SELECT l.account_code, l.debit::text AS debit, l.credit::text AS credit
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.reference_type = 'surgery' AND e.reference_id = $1 ORDER BY l.account_code`, [String(created.body.id)]);
  assert.deepStrictEqual(fees.rows.map((r) => [r.account_code, r.debit, r.credit]),
    [['2400', '0.00', '550.50'], ['5500', '550.50', '0.00']]);
  assert.strictEqual((await call(`${base}/complete`, {}, doctor)).status, 409, 'no second journal');

  // A used tray cannot go into the next case until it is sterilized again
  const next = await call('/api/surgeries', { ...request, scheduledAt: new Date(Date.now() + 86400e3).toISOString() }, doctor);
  assert.strictEqual((await call(`/api/surgeries/${next.body.id}/trays`, { trayId: tray.body.id }, nurse)).status, 409);
  assert.strictEqual((await call('/api/cssd/trays', null, nurse)).body[0].status, 'used');
  await assert.rejects(getPool().query('DELETE FROM sterilization_cycles'), /append-only/);
});

// ---------------- Phase 0: two-factor authentication ----------------

test('2FA: enrolment, challenge-only login, TOTP and single-use backup codes', async () => {
  const oldToken = (await login('admin')).body.token;
  const setup = await call('/api/auth/2fa/setup', {}, oldToken);
  assert.strictEqual(setup.status, 200);
  assert.match(setup.body.otpauthUrl, /^otpauth:\/\/totp\//);

  const enabled = await call('/api/auth/2fa/enable', { code: totp.totp(setup.body.secret) }, oldToken);
  assert.strictEqual(enabled.status, 200);
  assert.strictEqual(enabled.body.backupCodes.length, 10);

  // Enabling revokes every password-only session.
  assert.strictEqual((await call('/api/auth/me', null, oldToken)).status, 401);

  // Password alone no longer issues an access token.
  const first = await call('/api/auth/login', { username: 'admin', password });
  assert.strictEqual(first.status, 200);
  assert.strictEqual(first.body.requires2fa, true);
  assert.ok(first.body.challengeToken);
  assert.strictEqual(first.body.token, undefined);

  // Codes are single use: the one that switched 2FA on is spent, so sign in with the next 30-second step's code.
  const verified = await call('/api/auth/2fa/verify', {
    challengeToken: first.body.challengeToken,
    code: totp.totp(setup.body.secret, Date.now() + 30000)
  });
  assert.strictEqual(verified.status, 200);
  assert.ok(verified.body.token);
  assert.strictEqual((await call('/api/auth/me', null, verified.body.token)).status, 200);

  // A backup code works once and is then removed.
  const second = await call('/api/auth/login', { username: 'admin', password });
  const withBackup = await call('/api/auth/2fa/verify', {
    challengeToken: second.body.challengeToken,
    code: enabled.body.backupCodes[0]
  });
  assert.strictEqual(withBackup.status, 200);
  assert.strictEqual(withBackup.body.backupCodesRemaining, 9);
  const third = await call('/api/auth/login', { username: 'admin', password });
  const reused = await call('/api/auth/2fa/verify', {
    challengeToken: third.body.challengeToken,
    code: enabled.body.backupCodes[0]
  });
  assert.strictEqual(reused.status, 401);
});


test('waiting receipt: printed by the treasury only after full collection, with the queue number; reprints are counted', async () => {
  // the earlier 2FA test turned on a second factor for admin, so this test uses its own accounts
  await auth.createUser({ username: 'adm_wr', password, fullName: 'Admin WR', roles: ['super_admin'] });
  await auth.createUser({ username: 'rec_wr', password, fullName: 'Reception WR', roles: ['reception'] });
  await auth.createUser({ username: 'tre_wr', password, fullName: 'Treasury WR', roles: ['cashier'] });
  const admin = (await login('adm_wr')).body.token;
  const rec = (await login('rec_wr')).body.token;
  const tre = (await login('tre_wr')).body.token;
  const p = await call('/api/patients', { fullName: 'مريض إيصال الانتظار', phone: '01044440001' }, admin);
  assert.strictEqual(p.status, 201, JSON.stringify(p.body));
  const visit = await call('/api/visits', { patientId: p.body.id, specialty: 'باطنة' }, admin);
  assert.strictEqual(visit.status, 201, JSON.stringify(visit.body));
  await freeTreasury();
  assert.strictEqual((await callMoney('/api/shifts/open', { openingBalance: '0', varianceReason: 'فرق اختبار' }, tre, newKey())).status, 201);

  const inv = await callMoney('/api/invoices', { visitId: visit.body.id, items: [{ description: 'كشف', amount: '200' }] }, rec, newKey());
  assert.strictEqual(inv.status, 201, JSON.stringify(inv.body));
  const id = inv.body.id;
  const receipt = () => call(`/api/invoices/${id}/waiting-receipt`, null, tre);
  assert.strictEqual((await receipt()).status, 409, 'not approved or paid yet');
  assert.strictEqual((await callMoney(`/api/invoices/${id}/approve`, {}, tre, newKey())).status, 200);
  const book1 = bk();
  await callMoney(`/api/invoices/${id}/pay`, { amount: '50', method: 'cash', bookReceiptNumber: book1 }, tre, newKey());
  assert.strictEqual((await receipt()).status, 409, 'partly collected');
  await callMoney(`/api/invoices/${id}/pay`, { amount: '150', method: 'card', bookReceiptNumber: bk() }, tre, newKey());

  assert.strictEqual((await call(`/api/invoices/${id}/waiting-receipt`, null, rec)).status, 403, 'reception does not print it');
  const first = await receipt();
  assert.strictEqual(first.status, 200);
  assert.strictEqual(first.body.patient.fullName, 'مريض إيصال الانتظار');
  assert.strictEqual(first.body.patient.mrn, p.body.mrn);
  assert.strictEqual(first.body.visit.queueNumber, visit.body.queueNumber);
  assert.ok(Number.isInteger(first.body.visit.queueNumber));
  assert.strictEqual(first.body.total, '200.00');
  assert.strictEqual(first.body.receipts.length, 2);
  assert.strictEqual(first.body.visit.specialty, 'باطنة');
  assert.strictEqual(first.body.items.length, 1);
  assert.strictEqual(first.body.items[0].description, 'كشف');
  assert.strictEqual(first.body.receipts[0].bookReceiptNumber, book1);
  assert.strictEqual(first.body.copy, 1);
  assert.strictEqual((await receipt()).body.copy, 2);

  // printing changes nothing on the invoice
  const after = await call(`/api/invoices/${id}`, null, tre);
  assert.strictEqual(after.body.status, 'paid');
  assert.strictEqual(after.body.paidAmount, '200.00');
  assert.strictEqual((await call('/api/invoices/999999/waiting-receipt', null, tre)).status, 404);
});

// ---------------- ER manual ticket + inpatient cumulative charges ----------------

test('ER and inpatient: cumulative charges become a payment request for the cashier', async () => {
  const reception = (await login('desk')).body.token;
  const nurse = (await login('nurse1')).body.token;
  const doctor = (await login('doctor')).body.token;
  const pool = getPool();
  const mk = async (code, name, cat, price) => (await pool.query(
    'INSERT INTO services(code,name_ar,category,price,branch_id) VALUES($1,$2,$3,$4,1) RETURNING id',
    [code, name, cat, price])).rows[0].id;
  const tag = Date.now().toString(36);
  const erSvc = await mk(`ERS-${tag}`, 'كشف طوارئ', 'emergency', '200.00');
  const labSvc = await mk(`ERL-${tag}`, 'تحليل طوارئ', 'lab', '80.00');
  const room = await mk(`ROOM-${tag}`, 'إقامة جناح', 'room', '500.00');
  const nursing = await mk(`NUR-${tag}`, 'خدمة تمريضية', 'nursing', '50.00');

  // --- emergency: manual nurse ticket with companion data, lab line, payment request
  const patient = await call('/api/patients', { fullName: 'طوارئ تذكرة يدوية', phone: '01077770001' }, reception);
  assert.ok(patient.body.id, JSON.stringify(patient.body));
  const ticket = await call('/api/er/tickets', {
    patientId: patient.body.id, complaint: 'حادث', isManual: true, manualTicketRef: 'M-77',
    companionName: 'أحمد', companionPhone: '0100', companionRelation: 'أخ'
  }, nurse);
  assert.strictEqual(ticket.status, 201, JSON.stringify(ticket.body));
  assert.strictEqual(ticket.body.isManual, true);
  assert.strictEqual(ticket.body.companion.name, 'أحمد');
  assert.ok(ticket.body.visitId, 'ER ticket gets its own visit');

  assert.strictEqual((await call(`/api/er/tickets/${ticket.body.id}/payment-request`, {}, reception)).status, 400);
  assert.strictEqual((await call(`/api/er/tickets/${ticket.body.id}/charges`, { serviceId: erSvc, quantity: 1 }, reception)).status, 201);
  const withLab = await call(`/api/er/tickets/${ticket.body.id}/charges`, { serviceId: labSvc, quantity: 2, chargeType: 'lab' }, reception);
  assert.strictEqual(withLab.body.runningTotal, '360.00');
  const pay = await call(`/api/er/tickets/${ticket.body.id}/payment-request`, {}, reception);
  assert.strictEqual(pay.status, 201);
  assert.strictEqual(Number(pay.body.total), 360);
  assert.strictEqual(pay.body.status, 'sent');
  // nothing new to collect: no empty batch
  assert.strictEqual((await call(`/api/er/tickets/${ticket.body.id}/payment-request`, {}, reception)).status, 400);
  // the account stays open: a new service after the first batch is accepted and only it goes to the cashier
  const addAfter = await call(`/api/er/tickets/${ticket.body.id}/charges`, { serviceId: erSvc }, reception);
  assert.strictEqual(addAfter.status, 201, JSON.stringify(addAfter.body));
  const pay2 = await call(`/api/er/tickets/${ticket.body.id}/payment-request`, {}, reception);
  assert.strictEqual(pay2.status, 201, JSON.stringify(pay2.body));
  assert.notStrictEqual(pay2.body.id, pay.body.id);
  assert.strictEqual(Number(pay2.body.total), 200, 'second batch holds only the new ER service');

  // --- inpatient: room days accrue once per day, extra charges, discharge sends the final invoice
  const p2 = await call('/api/patients', { fullName: 'مريض تراكمي', phone: '01077770002' }, reception);
  const bed = (await call('/api/beds', null, nurse)).body.find((b) => b.status === 'available');
  const adm = await call('/api/admissions', { patientId: p2.body.id, bedId: bed.id, roomServiceId: room }, doctor);
  assert.strictEqual(adm.status, 201);
  await pool.query("UPDATE admissions SET admitted_at = NOW() - interval '2 days' WHERE id = $1", [adm.body.id]);
  assert.strictEqual((await call(`/api/admissions/${adm.body.id}/charges`, { serviceId: nursing, quantity: 3, chargeType: 'nursing' }, nurse)).status, 201);
  // Nurses record services without seeing what they cost; reception sees the amounts.
  const nurseView = (await call(`/api/admissions/${adm.body.id}/charges`, null, nurse)).body;
  assert.strictEqual(nurseView.runningTotal, null, 'a nurse sees no total');
  assert.ok(nurseView.charges.every((c) => c.lineTotal === undefined && c.unitPrice === undefined), 'a nurse sees no line amounts');
  await auth.createUser({ username: 'gm_charges', password, fullName: 'GM Charges', roles: ['general_manager'] });
  const manager = (await login('gm_charges')).body.token;
  const list1 = (await call(`/api/admissions/${adm.body.id}/charges`, null, manager)).body;
  assert.strictEqual(list1.runningTotal, '1650.00'); // 3 room days x 500 + 3 x 50
  const list2 = (await call(`/api/admissions/${adm.body.id}/charges`, null, manager)).body;
  assert.strictEqual(list2.runningTotal, '1650.00', 'room accrual is idempotent');

  const out = await call(`/api/admissions/${adm.body.id}/discharge`, { reason: 'تحسن' }, doctor);
  assert.strictEqual(out.status, 200);
  assert.strictEqual(out.body.status, 'discharged');
  assert.ok(out.body.finalInvoice, JSON.stringify(out.body));
  assert.strictEqual(out.body.finalInvoice.total, undefined, 'the doctor is not shown the invoice amount');
  assert.strictEqual(out.body.finalInvoice.status, 'sent');
  const finalInv = await call(`/api/invoices/${out.body.finalInvoice.id}`, null, reception);
  assert.strictEqual(Number(finalInv.body.total), 1650);
});

test('each clinic and department has its own waiting number', async () => {
  await auth.createUser({ username: 'adm_q', password, fullName: 'Admin Q', roles: ['super_admin'] });
  const t = (await login('adm_q')).body.token;
  const service = async (code, category, specialty) => {
    const r = await call('/api/services', { code, nameAr: code, category, specialty, price: 100 }, t);
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    return r.body.id;
  };
  const internal = await service('Q-INT', 'clinic', 'طابور باطنة');
  const dental = await service('Q-DEN', 'clinic', 'طابور أسنان');
  const lab = await service('Q-LAB', 'lab');
  const patient = async (n) => (await call('/api/patients', { fullName: `مريض طابور ${n}`, phone: `0105555000${n}` }, t)).body.id;
  const send = async (patientId, serviceId, specialty) => {
    const inv = await callMoney('/api/invoices', { patientId, specialty, items: [{ serviceId, quantity: 1 }] }, t,
      require('crypto').randomUUID());
    assert.strictEqual(inv.status, 201, JSON.stringify(inv.body));
    return (await call(`/api/invoices/${inv.body.id}`, null, t)).body;
  };
  const ids = [];
  for (const n of [1, 2, 3, 4]) ids.push(await patient(n));
  const numbers = [];
  numbers.push((await send(ids[0], internal, 'طابور باطنة')).queueNumber);
  numbers.push((await send(ids[1], internal, 'طابور باطنة')).queueNumber);
  numbers.push((await send(ids[2], dental, 'طابور أسنان')).queueNumber);
  numbers.push((await send(ids[3], dental, 'طابور أسنان')).queueNumber);
  assert.deepStrictEqual(numbers, [1, 2, 1, 2]);

  // The same patient going to another service joins that service's queue
  const again = await send(ids[0], dental, 'طابور أسنان');
  assert.deepStrictEqual([again.specialty, again.queueNumber], ['طابور أسنان', 3]);
  assert.strictEqual((await send(ids[0], lab, 'عام')).specialty, 'معمل');
});

test('one general outpatient price, with exceptions that can return to it', async () => {
  await auth.createUser({ username: 'adm_gp', password, fullName: 'Admin GP', roles: ['super_admin'] });
  const t = (await login('adm_gp')).body.token;
  const send = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const general = await send('PUT', '/api/services/clinic-general', { exam: '200', consultation: '100', applyToAll: true, reason: 'اختبار' });
  assert.strictEqual(general.status, 200, JSON.stringify(general.body));
  const clinic = async () => (await call('/api/services?category=clinic', null, t)).body;
  assert.strictEqual((await clinic()).filter((s) => s.specialty && s.priceMode === 'fixed').length, 0);
  const special = await send('PUT', '/api/services/clinic-exception', { specialty: 'باطنة', visitKind: 'exam', price: '350', reason: 'اختبار' });
  assert.strictEqual(special.status, 200, JSON.stringify(special.body));
  assert.strictEqual(Number(special.body.price), 350);
  assert.strictEqual((await send('POST', `/api/services/${special.body.id}/use-general`, {})).status, 200);
  assert.ok(!(await clinic()).some((s) => s.id === special.body.id));
  const again = await send('PUT', '/api/services/clinic-exception', { specialty: 'باطنة', visitKind: 'exam', price: '300', reason: 'اختبار' });
  assert.strictEqual(again.status, 200, JSON.stringify(again.body));
});
