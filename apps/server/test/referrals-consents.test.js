/**
 * Referrals between doctors and informed consent.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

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
const idOf = async (username) => (await getPool().query('SELECT id FROM users WHERE username = $1', [username])).rows[0].id;

let visitId;
let patientId;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: 'rc_reception', password, fullName: 'RC Reception', roles: ['reception'] });
  await auth.createUser({ username: 'rc_doctor', password, fullName: 'RC Doctor', roles: ['doctor'] });
  await auth.createUser({ username: 'rc_cardio', password, fullName: 'RC Cardiologist', roles: ['doctor'] });
  await auth.createUser({ username: 'rc_other', password, fullName: 'RC Other', roles: ['doctor'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const reception = await login('rc_reception');
  const p = await call('/api/patients', { token: reception, body: { fullName: 'مريض التحويل', phone: '01099970001', confirmNotDuplicate: true } });
  patientId = p.body.id;
  visitId = (await getPool().query(
    `INSERT INTO visits (patient_id, doctor_id, visit_number, status, branch_id) VALUES ($1, $2, 'VIS-RC-1', 'open', 1) RETURNING id`,
    [patientId, await idOf('rc_doctor')])).rows[0].id;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('a referral opens the file to the receiving doctor, who accepts and completes it', async () => {
  const doctor = await login('rc_doctor');
  const cardio = await login('rc_cardio');
  const other = await login('rc_other');
  const cardioId = await idOf('rc_cardio');

  assert.strictEqual((await call(`/api/patients/${patientId}/vitals`, { token: cardio })).status, 403, 'no access before the referral');
  const none = await call('/api/referrals', { token: doctor, body: { visitId, reason: 'تقييم القلب' } });
  assert.strictEqual(none.status, 400, 'a referral needs a destination');

  const ref = await call('/api/referrals', { token: doctor, body: { visitId, toDoctorId: cardioId, urgency: 'urgent', reason: 'ألم بالصدر مع تغيرات في رسم القلب' } });
  assert.strictEqual(ref.status, 201, JSON.stringify(ref.body));
  assert.strictEqual(ref.body.status, 'pending');
  const dup = await call('/api/referrals', { token: doctor, body: { visitId, toDoctorId: cardioId, reason: 'نفس التحويل مرة أخرى' } });
  assert.strictEqual(dup.status, 409, 'no second open referral to the same doctor');

  const inbox = await call('/api/referrals?inbox=1', { token: cardio });
  assert.ok(inbox.body.some((r) => r.id === ref.body.id));
  assert.strictEqual((await call(`/api/patients/${patientId}/vitals`, { token: cardio })).status, 200, 'the receiving doctor can read the file');
  assert.strictEqual((await call(`/api/patients/${patientId}/vitals`, { token: other })).status, 403);

  const stranger = await call(`/api/referrals/${ref.body.id}/status`, { token: other, body: { status: 'accepted' } });
  assert.strictEqual(stranger.status, 403, 'only the addressed doctor answers');
  const own = await call(`/api/referrals/${ref.body.id}/status`, { token: doctor, body: { status: 'accepted' } });
  assert.strictEqual(own.status, 403, 'the referring doctor cannot accept');
  const accepted = await call(`/api/referrals/${ref.body.id}/status`, { token: cardio, body: { status: 'accepted' } });
  assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.body));
  const done = await call(`/api/referrals/${ref.body.id}/status`, { token: cardio, body: { status: 'completed', note: 'تم عمل إيكو، طبيعي' } });
  assert.strictEqual(done.body.status, 'completed');
  assert.strictEqual((await call(`/api/patients/${patientId}/vitals`, { token: cardio })).status, 403, 'access ends with the referral');
  const again = await call(`/api/referrals/${ref.body.id}/status`, { token: doctor, body: { status: 'cancelled' } });
  assert.strictEqual(again.status, 409);
});

test('consent is recorded with a signature and can be withdrawn with a reason', async () => {
  const doctor = await login('rc_doctor');
  const other = await login('rc_other');
  const signature = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const bad = await call('/api/consents', { token: doctor, body: { visitId, procedureName: 'منظار', risksExplained: 'نزيف أو ثقب نادر جداً', decision: 'consented', signerName: 'مريض التحويل', signature: 'javascript:alert(1)' } });
  assert.strictEqual(bad.status, 400);
  const made = await call('/api/consents', { token: doctor, body: {
    visitId, procedureName: 'منظار معدة', risksExplained: 'نزيف أو ثقب نادر جداً، حساسية من المخدر', alternatives: 'أشعة بالصبغة',
    decision: 'consented', signerName: 'مريض التحويل', witnessName: 'ممرضة العيادة', signature
  } });
  assert.strictEqual(made.status, 201, JSON.stringify(made.body));
  assert.strictEqual(made.body.hasSignature, true);
  assert.strictEqual(made.body.signature, undefined, 'lists do not carry the image');
  const one = await call(`/api/consents/${made.body.id}`, { token: doctor });
  assert.strictEqual(one.body.signature, signature);
  assert.strictEqual((await call(`/api/patients/${patientId}/consents`, { token: other })).status, 403);
  const noReason = await call(`/api/consents/${made.body.id}/withdraw`, { token: doctor, body: { reason: '' } });
  assert.strictEqual(noReason.status, 400);
  const withdrawn = await call(`/api/consents/${made.body.id}/withdraw`, { token: doctor, body: { reason: 'المريض غيّر رأيه' } });
  assert.ok(withdrawn.body.withdrawnAt);
  assert.strictEqual((await call(`/api/consents/${made.body.id}/withdraw`, { token: doctor, body: { reason: 'مرة أخرى' } })).status, 409);
});
