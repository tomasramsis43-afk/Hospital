/**
 * Patient clinical profile (chronic conditions, current medications, emergency contact)
 * and vital signs recorded against a clinic visit.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const { cleanVitals, normalizeLegacy } = require('../src/modules/emr/vitals.service');

const password = 'Test-password-123';
let server;
let base;

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(base + path, {
    method: body && method === 'GET' ? 'POST' : method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}
const login = async (username) => (await call('/api/auth/login', { body: { username, password } })).body.token;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: 'cp_reception', password, fullName: 'CP Reception', roles: ['reception'] });
  await auth.createUser({ username: 'cp_doctor', password, fullName: 'CP Doctor', roles: ['doctor'] });
  await auth.createUser({ username: 'cp_other_doctor', password, fullName: 'CP Other', roles: ['doctor'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('vitals: readings are range-checked, blood pressure comes in pairs, BMI is derived', () => {
  assert.deepStrictEqual(cleanVitals({ bpSys: '120', bpDia: 80, pulse: '٧٢', weightKg: 80, heightCm: 180 }),
    { bpSys: 120, bpDia: 80, pulse: 72, weightKg: 80, heightCm: 180, bmi: 24.7 });
  assert.throws(() => cleanVitals({ temp: 60 }), /الحرارة/);
  assert.throws(() => cleanVitals({ bpSys: 120 }), /معاً/);
  assert.throws(() => cleanVitals({ bpSys: 80, bpDia: 90 }), /أعلى/);
  assert.throws(() => cleanVitals({}), /قراءة واحدة/);
  assert.deepStrictEqual(normalizeLegacy({ bp: '130/85', hr: 90, temp: 37.5 }), { bpSys: 130, bpDia: 85, pulse: 90, temp: 37.5 });
});

test('clinical profile is saved with the patient and editable', async () => {
  const reception = await login('cp_reception');
  const created = await call('/api/patients', { token: reception, body: {
    fullName: 'مريض الملف الطبي', phone: '01099990001', confirmNotDuplicate: true,
    chronicConditions: ['سكري النوع الثاني'], currentMedications: ['Metformin 500mg'],
    emergencyContactName: 'سامي', emergencyContactPhone: '01099990002', emergencyContactRelation: 'أخ'
  } });
  assert.strictEqual(created.status, 201, JSON.stringify(created.body));
  const read = await call(`/api/patients/${created.body.id}`, { token: reception });
  assert.deepStrictEqual(read.body.chronicConditions, ['سكري النوع الثاني']);
  assert.deepStrictEqual(read.body.currentMedications, ['Metformin 500mg']);
  assert.deepStrictEqual(read.body.emergencyContact, { name: 'سامي', phone: '01099990002', relation: 'أخ' });

  const edited = await call(`/api/patients/${created.body.id}`, { method: 'PATCH', token: reception,
    body: { chronicConditions: ['سكري النوع الثاني', 'ارتفاع ضغط الدم'], emergencyContactName: '' } });
  assert.strictEqual(edited.status, 200, JSON.stringify(edited.body));
  assert.strictEqual(edited.body.chronicConditions.length, 2);
  assert.strictEqual(edited.body.emergencyContact.name, null);
});

test('the treating doctor records vitals on a visit; another doctor cannot read them', async () => {
  const reception = await login('cp_reception');
  const doctor = await login('cp_doctor');
  const other = await login('cp_other_doctor');
  const doctorId = (await getPool().query("SELECT id FROM users WHERE username = 'cp_doctor'")).rows[0].id;
  const patient = await call('/api/patients', { token: reception, body: { fullName: 'مريض العلامات', phone: '01099990003', confirmNotDuplicate: true } });
  const visit = await call('/api/visits', { token: reception, body: { patientId: patient.body.id, specialty: 'باطنة', doctorId } });
  assert.strictEqual(visit.status, 201, JSON.stringify(visit.body));

  const saved = await call(`/api/visits/${visit.body.id}/vitals`, { token: doctor, body: { bpSys: 140, bpDia: 90, pulse: 88, spo2: 97 } });
  assert.strictEqual(saved.status, 201, JSON.stringify(saved.body));
  assert.strictEqual(saved.body.values.bpSys, 140);

  const bad = await call(`/api/visits/${visit.body.id}/vitals`, { token: doctor, body: { spo2: 140 } });
  assert.strictEqual(bad.status, 400);

  const list = await call(`/api/patients/${patient.body.id}/vitals`, { token: doctor });
  assert.strictEqual(list.status, 200);
  assert.strictEqual(list.body[0].values.pulse, 88);

  assert.strictEqual((await call(`/api/patients/${patient.body.id}/vitals`, { token: other })).status, 403);
  assert.strictEqual((await call(`/api/visits/${visit.body.id}/vitals`, { token: reception, body: { pulse: 80 } })).status, 403);
});

test('medicines the patient reports taking are part of the interaction check', async () => {
  const reception = await login('cp_reception');
  const doctor = await login('cp_doctor');
  const patient = await call('/api/patients', { token: reception, body: {
    fullName: 'مريض الوارفارين', phone: '01099990009', confirmNotDuplicate: true, currentMedications: ['Warfarin 5 mg يومياً']
  } });
  assert.strictEqual(patient.status, 201, JSON.stringify(patient.body));
  const res = await call('/api/prescriptions/check', { token: doctor, body: {
    patientId: patient.body.id, items: [{ drugName: 'Aspirin 75mg', genericName: 'aspirin', route: 'oral', timesPerDay: 1, durationDays: 7 }]
  } });
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  const hit = res.body.find((a) => a.kind === 'interaction');
  assert.ok(hit, JSON.stringify(res.body));
  assert.strictEqual(hit.severity, 'major');
  assert.match(hit.message, /يتناولها المريض/);
});
