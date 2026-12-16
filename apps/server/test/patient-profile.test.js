/**
 * Patient profile (timeline): doctor notes reach the file again (the old query read columns that
 * do not exist and the error was swallowed), clinical content is hidden from front-desk users,
 * and the header carries age, money owed and the next appointment. Needs a migrated database.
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
let server, base, doctor, reception, patientId;

async function call(path, body, tok) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function login(name, roles) {
  await auth.createUser({ username: `${name}_${suffix}`, password, fullName: name, roles });
  return (await call('/api/auth/login', { username: `${name}_${suffix}`, password })).body.token;
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  doctor = await login('pp_doc', ['doctor']);
  reception = await login('pp_rec', ['reception']);
  const p = await call('/api/patients', { fullName: 'مريض الملف الشامل', phone: '010' + String(parseInt(suffix, 16)).padStart(8, '0').slice(-8), dateOfBirth: '1990-05-01', allergies: ['بنسلين'] }, reception);
  assert.strictEqual(p.status, 201, JSON.stringify(p.body));
  patientId = p.body.id;
  const v = await call('/api/visits', { patientId, specialty: 'باطنة' }, reception);
  assert.strictEqual(v.status, 201, JSON.stringify(v.body));
  const pool = getPool();
  // the doctor treats this patient (clinical content follows the care relationship)
  const { rows: [doc] } = await pool.query('SELECT id FROM users WHERE username = $1', [`pp_doc_${suffix}`]);
  await pool.query('UPDATE visits SET doctor_id = $2 WHERE id = $1', [v.body.id, doc.id]);
  await pool.query(
    `INSERT INTO emr_notes (visit_id, patient_id, chief_complaint, diagnosis, plan, specialty)
     VALUES ($1, $2, 'صداع مستمر', ARRAY['ارتفاع ضغط الدم'], 'متابعة بعد أسبوعين', 'باطنة')`, [v.body.id, patientId]);
  await pool.query(
    `INSERT INTO appointments (patient_id, specialty, scheduled_at, ends_at, status, branch_id)
     VALUES ($1, 'باطنة', NOW() + INTERVAL '3 days', NOW() + INTERVAL '3 days 20 minutes', 'booked', 1)`, [patientId]);
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('a doctor sees notes, diagnoses and the next appointment', async () => {
  const r = await call(`/api/patients/${patientId}/timeline`, null, doctor);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.clinical, true);
  const note = r.body.events.find((e) => e.type === 'note');
  assert.ok(note, 'doctor note must appear in the timeline');
  assert.match(note.title, /ارتفاع ضغط الدم/);
  assert.deepStrictEqual(r.body.header.diagnoses, ['ارتفاع ضغط الدم']);
  assert.ok(r.body.header.nextAppointment, 'next appointment');
  assert.ok(r.body.patient.age && r.body.patient.age.years >= 30);
  assert.strictEqual(r.body.header.outstanding, null, "amounts are for reception and accounts only");
  assert.ok(r.body.events.some((e) => e.type === 'visit'));
});

test('a doctor with no care relationship sees the visit but no clinical content', async () => {
  const other = await login('pp_doc2', ['doctor']);
  const r = await call(`/api/patients/${patientId}/timeline`, null, other);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.clinical, false);
  assert.ok(!r.body.events.some((e) => ['note', 'lab', 'radiology', 'nursing', 'attachment'].includes(e.type)));
  assert.ok(r.body.events.some((e) => e.type === 'visit'));
  assert.strictEqual((await call(`/api/patients/${patientId}/lab-results`, null, other)).status, 403);
});

test('reception sees the visit and appointment but no clinical content', async () => {
  const r = await call(`/api/patients/${patientId}/timeline`, null, reception);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.clinical, false);
  assert.ok(!r.body.events.some((e) => ['note', 'lab', 'radiology', 'nursing', 'attachment'].includes(e.type)));
  assert.deepStrictEqual(r.body.header.diagnoses, []);
  assert.ok(r.body.events.some((e) => e.type === 'visit'));
  assert.ok(r.body.header.nextAppointment);
});

test('a registration resent from the offline queue with the same key creates one patient', async () => {
  const key = `offline-${suffix}-${Date.now()}`;
  const send = () => fetch(base + '/api/patients', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reception}`, 'Idempotency-Key': key },
    body: JSON.stringify({ fullName: 'مريض الطابور بدون اتصال', phone: '011' + String(parseInt(suffix, 16)).padStart(8, '0').slice(-8) })
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const first = await send();
  assert.strictEqual(first.status, 201, JSON.stringify(first.body));
  const again = await send();
  assert.strictEqual(again.status, 201, JSON.stringify(again.body));
  assert.strictEqual(again.body.id, first.body.id);
  const n = await getPool().query("SELECT COUNT(*)::int AS n FROM patients WHERE full_name = 'مريض الطابور بدون اتصال' AND phone = $1", [first.body.phone]);
  assert.strictEqual(n.rows[0].n, 1);
});
