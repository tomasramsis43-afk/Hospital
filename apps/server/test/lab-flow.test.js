// Lab end to end: linked catalogue, auto flags, correction versions, verified-only report. Needs a migrated database.
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Lab-flow-test-1234';
let server;
let base;

async function call(path, { body, method, token, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key) headers['Idempotency-Key'] = key;
  const res = await fetch(base + path, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers, body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  const auth = require('../src/modules/auth/auth.service');
  for (const [username, role] of [['lf_tech', 'lab_tech'], ['lf_tech2', 'lab_tech'], ['lf_reception', 'reception'], ['lf_cashier', 'cashier_supervisor'], ['lf_doctor', 'doctor']]) {
    await auth.createUser({ username, password, fullName: username, roles: [role] }).catch(() => {});
  }
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (!isDatabaseMock()) await getPool().end();
});

test('lab flow: linked test, correction, verified-only print, history, add-on and cancel request', async (t) => {
  if (isDatabaseMock()) return t.skip('no real DB');
  const login = async (username) => (await call('/auth/login', { body: { username, password } })).body.token;
  const [tech, reception, cashier, doctor] = await Promise.all(['lf_tech', 'lf_reception', 'lf_cashier', 'lf_doctor'].map(login));
  const tag = crypto.randomBytes(4).toString('hex');
  const { rows: [service] } = await getPool().query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active) VALUES ($1,$2,'lab',100,1,true) RETURNING id`,
    [`LF-${tag}`, `تحليل ${tag}`]);

  const saved = await call('/lab/catalog', { token: tech, body: {
    name: `Hb ${tag}`, sampleType: 'blood', serviceId: service.id,
    items: [{ name: `Hb ${tag}`, unit: 'g/dL', ranges: [{ low: 12, high: 16, criticalLow: 7 }] }]
  } });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.equal(saved.body.serviceId, service.id);

  const patient = await call('/patients', { token: reception, body: { fullName: `مريض معمل ${tag}`, phone: `010${Date.now().toString().slice(-8)}`, gender: 'male' } });
  assert.equal(patient.status, 201, JSON.stringify(patient.body));
  const invoice = await call('/invoices', { token: reception, key: crypto.randomUUID(), body: { patientId: patient.body.id, items: [{ serviceId: service.id, quantity: 1 }] } });
  assert.equal(invoice.status, 201, JSON.stringify(invoice.body));
  // An outpatient lab request goes to the lab first; the invoice waits until the result is entered
  assert.equal(invoice.body.status, 'draft');
  assert.equal(invoice.body.heldForService, true);
  await freeTreasury();
  await call('/shifts/open', { token: cashier, key: crypto.randomUUID(), body: { openingBalance: 0, countedBalance: 0, varianceReason: 'test' } });
  const approve = (id) => call(`/invoices/${id}/approve`, { token: cashier, key: crypto.randomUUID(), body: {} });
  const inbox = async () => (await call('/invoices?status=sent&limit=200', { token: cashier })).body.map((i) => i.id);
  assert.ok(!(await inbox()).includes(invoice.body.id), 'not at the treasury before the service');
  assert.equal((await approve(invoice.body.id)).status, 409);

  const orders = await call('/orders/worklist/lab?status=paid', { token: tech });
  const order = orders.body.find((o) => o.patientId === patient.body.id);
  assert.equal(order.items[0].serviceId, service.id);

  assert.equal(order.heldInvoiceNumber, invoice.body.invoiceNumber);
  const sample = await call('/lab/samples', { token: tech, body: { orderId: order.id, sampleType: 'blood' } });
  assert.equal(sample.status, 201, JSON.stringify(sample.body));
  assert.ok(!(await inbox()).includes(invoice.body.id), 'drawing the sample alone sends nothing');
  // The lab presses "send the invoice to the treasury": results can still come later
  const finished = await call(`/orders/${order.id}/send-to-cashier`, { token: tech, body: {} });
  assert.equal(finished.status, 200, JSON.stringify(finished.body));
  assert.equal(finished.body.invoiceNumber, invoice.body.invoiceNumber);
  assert.ok((await inbox()).includes(invoice.body.id), 'at the treasury after finishing the procedure');
  assert.equal((await approve(invoice.body.id)).status, 200);
  const paid = await call(`/invoices/${invoice.body.id}/pay`, { token: cashier, key: crypto.randomUUID(), body: { amount: '100.00', method: 'cash', bookReceiptNumber: `R${tag}` } });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  const row = { code: `T${saved.body.id}`, name: `Hb ${tag}`, value: '6' };
  const preview = await call('/lab/results/preview', { token: tech, body: { orderId: order.id, tests: [row] } });
  assert.equal(preview.body[0].flag, 'critical');

  const first = await call('/lab/results', { token: tech, body: { orderId: order.id, tests: [row] } });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  // The result entered after payment (the next day) is accepted on the same order
  const { rows: [kept] } = await getPool().query(
    "SELECT COUNT(*)::int AS n, MIN(status) AS status FROM clinical_orders WHERE patient_id = $1 AND order_type = 'lab'", [patient.body.id]);
  assert.deepEqual([kept.n, kept.status], [1, 'completed'], 'payment opens no second order and keeps it completed');
  const alerts = await call('/lab/critical/pending', { token: doctor });
  assert.ok(alerts.body.some((a) => a.resultId === first.body.id));

  const fixed = await call(`/lab/results/${first.body.id}/correct`, { token: tech, body: { reason: 'خطأ إدخال', tests: [{ ...row, value: '13' }] } });
  assert.equal(fixed.status, 201, JSON.stringify(fixed.body));
  assert.deepEqual([fixed.body.version, fixed.body.critical, fixed.body.status], [2, false, 'final']);
  assert.equal((await call(`/lab/results/${first.body.id}/correct`, { token: tech, body: { reason: 'x', tests: [row] } })).status, 409);
  assert.equal((await call(`/lab/results/${first.body.id}/verify`, { token: tech, body: {} })).status, 404);
  const stale = await call('/lab/critical/pending', { token: doctor });
  assert.ok(!stale.body.some((a) => a.resultId === first.body.id));

  assert.equal((await call(`/lab/results/${fixed.body.id}/report`, { token: tech })).status, 409);
  // the tech who entered the result does not verify it; a colleague does
  assert.equal((await call(`/lab/results/${fixed.body.id}/verify`, { token: tech, body: {} })).status, 403);
  const tech2 = await login('lf_tech2');
  assert.equal((await call(`/lab/results/${fixed.body.id}/verify`, { token: tech2, body: {} })).status, 200);
  const report = await call(`/lab/results/${fixed.body.id}/report`, { token: tech });
  assert.equal(report.body.reports[0].verifiedBy, 'lf_tech2');

  const history = await call(`/lab/results/${fixed.body.id}/timeline`, { token: tech });
  assert.deepEqual(history.body.map((e) => e.action),
    ['lab.sample.receive', 'lab.result.enter', 'lab.result.correct', 'lab.result.verify', 'lab.result.print']);
  const trend = await call(`/lab/trend?patientId=${patient.body.id}&test=${encodeURIComponent(`Hb ${tag}`)}`, { token: doctor });
  assert.deepEqual(trend.body.map((p) => p.value), ['13']);
  assert.equal((await call('/lab/consumable-alerts', { token: tech })).status, 200);

  const addOn = await call(`/lab/orders/${order.id}/add-tests`, { token: tech, body: { items: [{ serviceId: service.id }] } });
  assert.equal(addOn.status, 201, JSON.stringify(addOn.body));
  assert.equal((await call(`/lab/orders/${order.id}/cancel-request`, { token: tech, body: { reason: 'x' } })).status, 409);
  await approve(addOn.body.invoice.id);
  await call(`/invoices/${addOn.body.invoice.id}/pay`, { token: cashier, key: crypto.randomUUID(), body: { amount: '100.00', method: 'cash', bookReceiptNumber: `S${tag}` } });
  const next = (await call('/orders/worklist/lab?status=paid', { token: tech })).body.find((o) => o.patientId === patient.body.id);
  const cancel = await call(`/lab/orders/${next.id}/cancel-request`, { token: tech, body: { reason: 'المريض رفض' } });
  assert.equal(cancel.status, 201, JSON.stringify(cancel.body));
  assert.equal(cancel.body.status, 'pending');
});
