/**
 * Live updates stream: a signed-in screen gets a "queue changed" signal when a visit is opened, and the signal
 * carries no patient data (screens re-read through the permission-checked API). Needs a migrated database.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const { topicOf } = require('../src/modules/live/live.service');
const outbox = require('../src/jobs/outbox-relay');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
let server, base, token;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await outbox.startInProcess();
  await auth.createUser({ username: `lv_${suffix}`, password, fullName: 'live', roles: ['reception'] });
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: `lv_${suffix}`, password })
  });
  token = (await res.json()).token;
});

test.after(async () => {
  server.closeAllConnections?.();
  server.close();
  await getPool().end();
});

const post = async (path, body) => {
  const res = await fetch(base + '/api' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

test('events map to topics', () => {
  assert.strictEqual(topicOf('queue.called'), 'queue');
  assert.strictEqual(topicOf('visit.opened'), 'queue');
  assert.strictEqual(topicOf('invoice.paid'), 'billing');
  assert.strictEqual(topicOf('bed.status_changed'), 'beds');
  assert.strictEqual(topicOf('er.ticket_opened'), 'er');
  assert.strictEqual(topicOf('something.else'), null);
});

test('the stream needs a signed-in user', async () => {
  const res = await fetch(base + '/api/live');
  assert.strictEqual(res.status, 401);
});

test('opening a visit sends a queue signal without patient data', async () => {
  const ctrl = new AbortController();
  const res = await fetch(base + '/api/live', { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal });
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  const read = async (pattern) => {
    const deadline = Date.now() + 5000;
    while (!pattern.test(text)) {
      if (Date.now() > deadline) throw new Error('no event in time: ' + text);
      const { value, done } = await reader.read();
      if (done) break;
      text += value;
    }
  };
  await read(/event: ready/);
  const p = await post('/patients', { fullName: 'مريض البث المباشر', phone: '011' + String(parseInt(suffix, 16)).padStart(8, '0').slice(-8) });
  assert.strictEqual(p.status, 201, JSON.stringify(p.body));
  const v = await post('/visits', { patientId: p.body.id, specialty: 'باطنة' });
  assert.strictEqual(v.status, 201, JSON.stringify(v.body));
  await read(/"topic":"queue"/);
  ctrl.abort();
  assert.ok(!text.includes('مريض البث المباشر'), 'patient name must not travel in the stream');
  assert.ok(!text.includes(`"patientId"`), 'no payload fields in the stream');
});
