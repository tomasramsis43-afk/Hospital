/**
 * The public online-booking form takes a national ID. It is stored encrypted, like the patient file's,
 * and reception still reads it in clear. Needs a migrated database.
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
const nationalId = '2990101' + String(parseInt(suffix, 16)).padStart(7, '0').slice(-7);
let server, base, reception;

async function call(path, body, tok) {
  const res = await fetch(base + '/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await auth.createUser({ username: `obp_${suffix}`, password, fullName: 'Online booking reception', roles: ['reception'] });
  reception = (await call('/auth/login', { username: `obp_${suffix}`, password })).body.token;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('a national ID sent with an online booking is stored encrypted and shown to reception in clear', async () => {
  const sent = await call('/appointments/online', { fullName: 'حجز إلكتروني', phone: '01012345678', specialty: 'باطنة', nationalId });
  assert.strictEqual(sent.status, 201, JSON.stringify(sent.body));
  const { rows: [row] } = await getPool().query(
    'SELECT national_id, national_id_enc FROM online_appointment_requests WHERE id = $1', [sent.body.id]);
  assert.strictEqual(row.national_id, null, 'no plaintext copy');
  assert.ok(row.national_id_enc && !row.national_id_enc.includes(nationalId), 'stored encrypted');
  const list = await call('/appointments/online?status=pending', null, reception);
  assert.strictEqual(list.status, 200);
  const mine = list.body.find((r) => Number(r.id) === Number(sent.body.id));
  assert.strictEqual(mine.nationalId, nationalId);
});
