// Orders: only the treasury marks an order paid, and a paid order is cancelled through the treasury. Needs a migrated database.
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = `Op-${crypto.randomBytes(9).toString('hex')}`;
let server;
let base;

async function call(path, { body, token, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key) headers['Idempotency-Key'] = key;
  const res = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  const auth = require('../src/modules/auth/auth.service');
  for (const [username, role] of [['onp_tech', 'lab_tech'], ['onp_reception', 'reception'], ['onp_cashier', 'cashier_supervisor']]) {
    await auth.createUser({ username, password, fullName: username, roles: [role] }).catch(() => {});
  }
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (!isDatabaseMock()) await getPool().end();
});

test('orders: no manual paid, a paid order is cancelled only after the treasury refunds it', async (t) => {
  if (isDatabaseMock()) return t.skip('no real DB');
  const login = async (username) => (await call('/auth/login', { body: { username, password } })).body.token;
  const [tech, reception, cashier] = await Promise.all(['onp_tech', 'onp_reception', 'onp_cashier'].map(login));
  const tag = crypto.randomBytes(4).toString('hex');
  const { rows: [service] } = await getPool().query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active) VALUES ($1,$2,'lab',100,1,true) RETURNING id`,
    [`ONP-${tag}`, `تحليل ${tag}`]);
  const patient = await call('/patients', { token: reception, body: { fullName: `مريض طلبات ${tag}`, phone: `011${Date.now().toString().slice(-8)}`, gender: 'female' } });
  assert.equal(patient.status, 201, JSON.stringify(patient.body));
  const invoice = await call('/invoices', { token: reception, key: crypto.randomUUID(), body: { patientId: patient.body.id, items: [{ serviceId: service.id, quantity: 1 }] } });
  assert.equal(invoice.status, 201, JSON.stringify(invoice.body));
  const order = (await call('/orders/worklist/lab?status=paid', { token: tech })).body.find((o) => o.patientId === patient.body.id);
  assert.ok(order, 'the held request reached the lab');

  // A doctor's request still waiting for payment: nobody can mark it paid by hand.
  const { rows: [pending] } = await getPool().query(
    `INSERT INTO clinical_orders (visit_id, patient_id, order_type, items, branch_id)
     VALUES ($1,$2,'lab',$3::jsonb,1) RETURNING id, status`,
    [order.visitId, patient.body.id, JSON.stringify([{ name: 'CBC' }])]);
  assert.equal(pending.status, 'pending');
  const manual = await call(`/orders/${pending.id}/status`, { token: tech, body: { status: 'paid' } });
  assert.equal(manual.status, 409, JSON.stringify(manual.body));
  assert.equal((await call(`/lab/samples`, { token: tech, body: { orderId: pending.id } })).status, 409, 'no sample without payment');
  const { rows: [still] } = await getPool().query('SELECT status FROM clinical_orders WHERE id = $1', [pending.id]);
  assert.equal(still.status, 'pending');
  assert.equal((await call(`/orders/${pending.id}/status`, { token: tech, body: { status: 'cancelled', note: 'خطأ' } })).status, 200,
    'an unpaid order is still cancelled here');

  // The held request goes to the treasury and is paid.
  await freeTreasury();
  await call('/shifts/open', { token: cashier, key: crypto.randomUUID(), body: { openingBalance: 0, countedBalance: 0, varianceReason: 'test' } });
  assert.equal((await call(`/orders/${order.id}/send-to-cashier`, { token: tech, body: {} })).status, 200);
  assert.equal((await call(`/invoices/${invoice.body.id}/approve`, { token: cashier, key: crypto.randomUUID(), body: {} })).status, 200);
  const paid = await call(`/invoices/${invoice.body.id}/pay`, { token: cashier, key: crypto.randomUUID(), body: { amount: '100.00', method: 'cash', bookReceiptNumber: `P${tag}` } });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));

  const blocked = await call(`/orders/${order.id}/status`, { token: tech, body: { status: 'cancelled', note: 'x' } });
  assert.equal(blocked.status, 409, 'a paid order is not cancelled without a refund');
  assert.equal(blocked.body.error.details.invoiceId, invoice.body.id, 'points to the invoice to refund');
  assert.equal((await call('/lab/samples', { token: tech, body: { orderId: order.id } })).status, 201);
  assert.equal((await call(`/orders/${order.id}/status`, { token: tech, body: { status: 'cancelled', note: 'x' } })).status, 409,
    'nor once the sample is in');

  // The treasury refunds the service: the lab may then close the order.
  const { rows: [item] } = await getPool().query('SELECT id FROM invoice_items WHERE invoice_id = $1', [invoice.body.id]);
  const req = await call(`/invoices/${invoice.body.id}/cancel-request`, { token: reception, key: crypto.randomUUID(), body: { reason: 'لم يتم', itemId: item.id } });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  const refunded = await call(`/invoices/cancel-requests/${req.body.id}/approve`, { token: cashier, key: crypto.randomUUID(), body: { refundMethod: 'cash' } });
  assert.equal(refunded.status, 200, JSON.stringify(refunded.body));
  const closed = await call(`/orders/${order.id}/status`, { token: tech, body: { status: 'cancelled', note: 'استُرد' } });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal(closed.body.status, 'cancelled');
});
