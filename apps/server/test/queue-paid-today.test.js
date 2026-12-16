/**
 * The doctor queue and the call screen show a patient only once the invoice is paid (or nothing is due),
 * and only visits queued today: old open visits no longer pile up in today's queue.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { freeTreasury } = require('./helpers/drawers');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = `Qu-${crypto.randomUUID()}`;
const sfx = String(Date.now()).slice(-7);
let server, base, pool, tok;

async function req(path, who, body) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok[who]}`, 'Idempotency-Key': crypto.randomUUID() },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function call(path, who, body) {
  const r = await req(path, who, body);
  assert.ok(r.status < 300, `${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

let n = 0;
async function patient() {
  n += 1;
  return call('/api/patients', 'rec', { fullName: `مريض طابور ${sfx} ${n}`, phone: `015${sfx}${n}`, confirmNotDuplicate: true });
}
async function service(price) {
  n += 1;
  return call('/api/services', 'admin', { code: `QU-${sfx}-${n}`, nameAr: `كشف طابور ${sfx} ${n}`, category: 'clinic', price: String(price) });
}
const openIds = async () => (await call('/api/visits/open?limit=200', 'admin')).map((v) => v.id);
const queueOf = async (visitId) => (await pool.query('SELECT queue_status FROM visits WHERE id = $1', [visitId])).rows[0].queue_status;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  pool = getPool();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  tok = {};
  for (const [key, role] of [['rec', 'reception'], ['cash', 'cashier'], ['admin', 'super_admin']]) {
    await auth.createUser({ username: `qu_${key}_${sfx}`, password, fullName: `qu ${key}`, roles: [role] });
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: `qu_${key}_${sfx}`, password })
    });
    tok[key] = (await res.json()).token;
  }
});
test.after(() => server.close());

test('an unpaid clinic invoice keeps the patient out of the queue until it is paid', async () => {
  const spec = `عيادة دفع ${sfx}`;
  const svc = await service(300);
  const p = await patient();
  const inv = await call('/api/invoices', 'rec', { patientId: p.id, specialty: spec, items: [{ serviceId: svc.id }] });
  assert.ok(inv.visitId);
  assert.equal(await queueOf(inv.visitId), 'awaiting_payment');
  assert.ok(!(await openIds()).includes(inv.visitId), 'not listed for the doctor or the call screen');
  assert.equal((await req('/api/visits/queue/call-next', 'admin', { specialty: spec })).status, 404, 'cannot be called');

  await call(`/api/invoices/${inv.id}/approve`, 'cash', {});
  assert.equal(await queueOf(inv.visitId), 'awaiting_payment', 'approved is not paid');

  await freeTreasury();
  await call('/api/shifts/open', 'cash', { countedBalance: '0', varianceReason: 'اختبار' });
  await call(`/api/invoices/${inv.id}/pay`, 'cash', { amount: 300, method: 'cash', bookReceiptNumber: `Q${sfx}` });
  assert.equal(await queueOf(inv.visitId), 'waiting');
  assert.ok((await openIds()).includes(inv.visitId), 'listed once paid');
  const called = await call('/api/visits/queue/call-next', 'admin', { specialty: spec });
  assert.equal(called.id, inv.visitId);
});

test('nothing due (a contract covers it all): the patient joins the queue at once', async () => {
  const spec = `عيادة تعاقد ${sfx}`;
  const svc = await service(200);
  const p = await patient();
  const contract = await call('/api/contracts', 'admin', { companyName: `جهة طابور ${sfx}`, contractNumber: `QU-${sfx}`,
    startDate: '2020-01-01', endDate: '2099-01-01', coveragePercent: 100, hospitalSharePercent: 0 });
  const inv = await call('/api/invoices', 'rec', { patientId: p.id, specialty: spec, contractId: contract.id, items: [{ serviceId: svc.id }] });
  assert.equal(Number(inv.patientShare), 0, 'the patient owes nothing');
  assert.equal(await queueOf(inv.visitId), 'waiting');
  assert.ok((await openIds()).includes(inv.visitId));
});

test('only today\'s queue is listed and called; open ER stays listed', async () => {
  const spec = `عيادة قديمة ${sfx}`;
  const p = await patient();
  const old = await call('/api/visits', 'admin', { patientId: p.id, specialty: spec });
  await pool.query("UPDATE visits SET opened_at = NOW() - INTERVAL '3 days' WHERE id = $1", [old.id]);
  assert.ok(!(await openIds()).includes(old.id), 'an old open visit is not in today\'s queue');
  assert.equal((await req('/api/visits/queue/call-next', 'admin', { specialty: spec })).status, 404);

  const today = await call('/api/visits', 'admin', { patientId: p.id, specialty: spec });
  assert.ok((await openIds()).includes(today.id));
  assert.equal((await call('/api/visits/queue/call-next', 'admin', { specialty: spec })).id, today.id);

  const er = await call('/api/visits', 'admin', { patientId: p.id, specialty: `طوارئ ${sfx}`, visitType: 'emergency' });
  await pool.query("UPDATE visits SET opened_at = NOW() - INTERVAL '3 days' WHERE id = $1", [er.id]);
  assert.ok((await openIds()).includes(er.id), 'an ER stay open since earlier days is still listed');
});

test('an invoice drafted on an earlier day and paid today puts the patient in today\'s queue', async () => {
  const spec = `عيادة أمس ${sfx}`;
  const svc = await service(120);
  const p = await patient();
  const inv = await call('/api/invoices', 'rec', { patientId: p.id, specialty: spec, items: [{ serviceId: svc.id }] });
  await pool.query("UPDATE visits SET opened_at = NOW() - INTERVAL '2 days' WHERE id = $1", [inv.visitId]);
  await call(`/api/invoices/${inv.id}/approve`, 'cash', {});
  await freeTreasury();
  await call('/api/shifts/open', 'cash', { countedBalance: '0', varianceReason: 'اختبار' });
  await call(`/api/invoices/${inv.id}/pay`, 'cash', { amount: 120, method: 'cash', bookReceiptNumber: `QY${sfx}` });
  assert.ok((await openIds()).includes(inv.visitId));
  assert.equal((await call('/api/visits/queue/call-next', 'admin', { specialty: spec })).id, inv.visitId);
});
