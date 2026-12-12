/**
 * Patient SMS / WhatsApp: queued from domain events, sent through a provider, retried, and written by hand.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const { DomainEvents } = require('../src/core/events/EventBus');
const messaging = require('../src/modules/messaging/messaging.service');
const { setProvider } = require('../src/core/messaging/providers');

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
const q = (sql, params) => getPool().query(sql, params);
const features = (value) => q("UPDATE settings SET value = value || $1::jsonb WHERE key = 'features'", [JSON.stringify(value)]);
const messagesOf = async (patientId) => (await q('SELECT * FROM patient_messages WHERE patient_id = $1 ORDER BY id', [patientId])).rows;

const outbox = [];
const fake = { name: 'fake', live: true, fail: false, async send(m) { if (this.fail) throw new Error('gateway down'); outbox.push(m); return { ref: `f-${m.reference}` }; } };

let reception;
let admin;
let patientId;
let noPhoneId;

async function book(daysAhead) {
  const at = new Date(Date.now() + daysAhead * 86400000);
  at.setUTCSeconds(0, 0);
  const res = await call('/api/appointments', { token: reception, body: { patientId, specialty: 'باطنة', scheduledAt: at.toISOString() } });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: 'pm_reception', password, fullName: 'PM Reception', roles: ['reception'] });
  await auth.createUser({ username: 'pm_admin', password, fullName: 'PM Admin', roles: ['super_admin'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  reception = await login('pm_reception');
  admin = await login('pm_admin');
  patientId = (await call('/api/patients', { token: reception, body: { fullName: 'مريضة الرسائل', phone: '0100 777 0001', confirmNotDuplicate: true } })).body.id;
  noPhoneId = (await call('/api/patients', { token: reception, body: { fullName: 'مريض بلا موبايل', phone: '02234567890', confirmNotDuplicate: true } })).body.id;
  setProvider(fake);
});

test.after(async () => {
  setProvider(null);
  server.close();
  await getPool().end();
});

test('nothing is queued while SMS and WhatsApp are both off', async () => {
  await features({ sms: false, whatsapp: false });
  const id = await book(3);
  await messaging.handleEvent(DomainEvents.APPOINTMENT_BOOKED, { appointmentId: id });
  assert.strictEqual((await messagesOf(patientId)).length, 0);
  const manual = await call('/api/messages', { token: reception, body: { patientId, body: 'نتيجتك جاهزة' } });
  assert.strictEqual(manual.status, 409, 'staff are told messaging is off');
});

test('a booking sends a confirmation now and a reminder the day before; a cancellation withdraws the reminder', async () => {
  await features({ whatsapp: true });
  const id = await book(3);
  await messaging.handleEvent(DomainEvents.APPOINTMENT_BOOKED, { appointmentId: id });
  await messaging.handleEvent(DomainEvents.APPOINTMENT_BOOKED, { appointmentId: id }); // a redelivered event
  let rows = (await messagesOf(patientId)).filter((m) => Number(m.entity_id) === id);
  assert.deepStrictEqual(rows.map((m) => m.kind).sort(), ['appointment_booked', 'appointment_reminder'], 'one of each, even when the event comes twice');
  assert.ok(rows.every((m) => m.channel === 'whatsapp' && m.to_phone === '+201007770001'));
  const reminder = rows.find((m) => m.kind === 'appointment_reminder');
  assert.ok(new Date(reminder.send_after) > new Date(Date.now() + 36 * 3600000), 'the reminder waits until the day before');

  outbox.length = 0;
  const sent = await messaging.dispatch();
  assert.strictEqual(sent.sent, 1, 'only the confirmation is due');
  assert.match(outbox[0].body, /تم حجز موعدك في باطنة/);
  rows = (await messagesOf(patientId)).filter((m) => Number(m.entity_id) === id);
  assert.strictEqual(rows.find((m) => m.kind === 'appointment_booked').status, 'sent');
  assert.strictEqual(rows.find((m) => m.kind === 'appointment_booked').provider_ref, `f-${rows.find((m) => m.kind === 'appointment_booked').id}`);

  await q("UPDATE appointments SET status = 'cancelled' WHERE id = $1", [id]);
  await messaging.handleEvent(DomainEvents.APPOINTMENT_CANCELLED, { appointmentId: id });
  rows = (await messagesOf(patientId)).filter((m) => Number(m.entity_id) === id);
  assert.strictEqual(rows.find((m) => m.kind === 'appointment_reminder').status, 'cancelled');
  assert.strictEqual(rows.find((m) => m.kind === 'appointment_cancelled').status, 'queued', 'the patient is told about the cancellation');
});

test('a booking inside the reminder window gets the confirmation only', async () => {
  const id = await book(0.5);
  await messaging.handleEvent(DomainEvents.APPOINTMENT_BOOKED, { appointmentId: id });
  const kinds = (await messagesOf(patientId)).filter((m) => Number(m.entity_id) === id).map((m) => m.kind);
  assert.deepStrictEqual(kinds, ['appointment_booked']);
});

test('lab results: ready once per order, never for a critical result', async () => {
  await messaging.handleEvent(DomainEvents.LAB_RESULT_READY, { orderId: 9001, patientId, hasCritical: true });
  assert.strictEqual((await messagesOf(patientId)).filter((m) => m.kind === 'lab_ready').length, 0, 'critical results need a phone call');
  await messaging.handleEvent(DomainEvents.LAB_RESULT_READY, { orderId: 9002, patientId, hasCritical: false });
  await messaging.handleEvent(DomainEvents.LAB_RESULT_READY, { orderId: 9002, patientId, hasCritical: false });
  assert.strictEqual((await messagesOf(patientId)).filter((m) => m.kind === 'lab_ready').length, 1);
});

test('a failing gateway is retried, then marked failed; an administrator can send it again', async () => {
  await messaging.dispatch(); // clear what is due
  const res = await call('/api/messages', { token: reception, body: { patientId, body: 'برجاء إحضار الأشعة السابقة' } });
  assert.strictEqual(res.status, 201, JSON.stringify(res.body));
  const id = res.body.id;
  fake.fail = true;
  for (let i = 0; i < 3; i += 1) {
    await messaging.dispatch();
    await q("UPDATE patient_messages SET send_after = NOW() WHERE id = $1 AND status = 'queued'", [id]);
  }
  let row = (await q('SELECT * FROM patient_messages WHERE id = $1', [id])).rows[0];
  assert.strictEqual(row.status, 'failed');
  assert.strictEqual(row.attempts, 3);
  assert.match(row.last_error, /gateway down/);

  assert.strictEqual((await call(`/api/messages/${id}/retry`, { token: reception, body: {} })).status, 403, 'reception cannot resend');
  fake.fail = false;
  assert.strictEqual((await call(`/api/messages/${id}/retry`, { token: admin, body: {} })).status, 200);
  await messaging.dispatch();
  row = (await q('SELECT * FROM patient_messages WHERE id = $1', [id])).rows[0];
  assert.strictEqual(row.status, 'sent');
  assert.match(row.body, /برجاء إحضار الأشعة السابقة/);
});

test('staff API: no mobile number, reception sees one patient only, status summary', async () => {
  const bad = await call('/api/messages', { token: reception, body: { patientId: noPhoneId, body: 'رسالة' } });
  assert.strictEqual(bad.status, 400, 'a landline cannot take a text');
  assert.strictEqual((await call('/api/messages', { token: reception })).status, 403);
  const mine = await call(`/api/messages?patientId=${patientId}`, { token: reception });
  assert.strictEqual(mine.status, 200);
  assert.ok(mine.body.length >= 4 && mine.body.every((m) => m.patientId === patientId));
  const all = await call('/api/messages?status=sent', { token: admin });
  assert.ok(all.body.length >= 2 && all.body.every((m) => m.status === 'sent'));
  const st = await call('/api/messages/status', { token: admin });
  assert.strictEqual(st.body.channel, 'whatsapp');
  assert.strictEqual(st.body.provider, 'fake');
  assert.ok(st.body.sentToday >= 2);
});
