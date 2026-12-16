// Doctor orders carry the service code: ER orders are charged, and the treasury pays the doctor's own
// order instead of opening a second one. Needs a migrated database.
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = `Do-${crypto.randomBytes(9).toString('hex')}`;
const tag = crypto.randomBytes(4).toString('hex');
let server;
let base;
const tok = {};
const svc = {};
let doctorId;

async function call(path, { body, token, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key) headers['Idempotency-Key'] = key;
  const res = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const k = () => crypto.randomUUID();
const ordersOf = async (patientId) => (await getPool().query(
  "SELECT id, status, notes, invoice_id, items FROM clinical_orders WHERE patient_id = $1 AND order_type = 'lab' ORDER BY id", [patientId])).rows;

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  const auth = require('../src/modules/auth/auth.service');
  for (const [name, role] of [['doc', 'doctor'], ['rec', 'reception'], ['tech', 'lab_tech'], ['cash', 'cashier_supervisor'], ['nurse', 'nurse']]) {
    const u = await auth.createUser({ username: `dos_${name}_${tag}`, password, fullName: `${name} ${tag}`, roles: [role] });
    if (name === 'doc') doctorId = u.id;
  }
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const name of ['doc', 'rec', 'tech', 'cash', 'nurse']) {
    tok[name] = (await call('/auth/login', { body: { username: `dos_${name}_${tag}`, password } })).body.token;
  }
  const add = async (key, code, nameAr, category) => {
    const { rows: [r] } = await getPool().query(
      `INSERT INTO services (code, name_ar, category, price, branch_id, is_active) VALUES ($1,$2,$3,100,1,true) RETURNING id`,
      [code, nameAr, category]);
    svc[key] = { id: r.id, code, nameAr };
  };
  await add('lab', `DOS-LAB-${tag}`, `صورة دم ${tag}`, 'lab');
  await add('lab2', `DOS-LB2-${tag}`, `سكر ${tag}`, 'lab');
  await add('rad', `DOS-RAD-${tag}`, `أشعة صدر ${tag}`, 'radiology');
  await add('other', `DOS-OTH-${tag}`, `رسوم ${tag}`, 'other');
  await freeTreasury();
  await call('/shifts/open', { token: tok.cash, key: k(), body: { openingBalance: 0, countedBalance: 0, varianceReason: 'test' } });
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (!isDatabaseMock()) await getPool().end();
});

let seq = 0;
async function clinicPatient() {
  seq += 1;
  const p = await call('/patients', { token: tok.rec, body: { fullName: `مريض طلب ${tag} ${seq}`, phone: `015${String(Date.now() + seq).slice(-8)}`, gender: 'male' } });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  const visit = await call('/visits', { token: tok.rec, body: { patientId: p.body.id, doctorId } });
  assert.equal(visit.status, 201, JSON.stringify(visit.body));
  return { patientId: p.body.id, visitId: visit.body.id };
}

test('the order is built from the catalogue by code; a name still works', async (t) => {
  if (isDatabaseMock()) return t.skip('no real DB');
  const { visitId } = await clinicPatient();
  const byCode = await call('/emr/orders', { token: tok.doc, body: { visitId, orderType: 'lab', items: [{ code: svc.lab.code, name: svc.lab.nameAr }] } });
  assert.equal(byCode.status, 201, JSON.stringify(byCode.body));
  assert.equal(byCode.body.status, 'pending', 'a clinic order waits for payment');
  assert.equal(byCode.body.items[0].serviceId, svc.lab.id);
  const byName = await call('/emr/orders', { token: tok.doc, body: { visitId, orderType: 'lab', items: [{ name: svc.lab2.nameAr }, { name: 'تحليل غير مسجل' }] } });
  assert.equal(byName.status, 201, JSON.stringify(byName.body));
  assert.equal(byName.body.items[0].serviceId, svc.lab2.id, 'an exact catalogue name is matched');
  assert.equal(byName.body.items[0].code, svc.lab2.code);
  assert.equal(byName.body.items[1].serviceId, undefined, 'an unknown name is kept as typed');
  const wrongKind = await call('/emr/orders', { token: tok.doc, body: { visitId, orderType: 'lab', items: [{ code: svc.rad.code, name: 'x' }] } });
  assert.equal(wrongKind.status, 400, 'an X-ray code is not a lab order');
});

test('an ER order picked by name from the catalogue is charged on the ticket', async (t) => {
  if (isDatabaseMock()) return t.skip('no real DB');
  seq += 1;
  const p = await call('/patients', { token: tok.rec, body: { fullName: `مريض طوارئ ${tag}`, phone: `016${String(Date.now() + seq).slice(-8)}`, gender: 'male' } });
  const ticket = await call('/er/tickets', { token: tok.nurse, body: { patientId: p.body.id, complaint: 'ألم', doctorId } });
  assert.equal(ticket.status, 201, JSON.stringify(ticket.body));
  const order = await call('/emr/orders', { token: tok.doc, body: { visitId: ticket.body.visitId, orderType: 'lab', items: [{ name: svc.lab.nameAr }] } });
  assert.equal(order.status, 201, JSON.stringify(order.body));
  assert.equal(order.body.status, 'paid', 'reaches the lab and is billed on the ER account');
  const { rows } = await getPool().query('SELECT service_id FROM encounter_charges WHERE er_ticket_id = $1', [ticket.body.id]);
  assert.deepEqual(rows.map((r) => r.service_id), [svc.lab.id]);
});

test('a held lab invoice takes over the doctor\'s order: one order, the doctor\'s notes, no duplicate', async (t) => {
  if (isDatabaseMock()) return t.skip('no real DB');
  const { patientId, visitId } = await clinicPatient();
  const order = await call('/emr/orders', { token: tok.doc, body: { visitId, orderType: 'lab', notes: 'صائم', items: [{ code: svc.lab.code, name: svc.lab.nameAr }] } });
  assert.equal(order.status, 201, JSON.stringify(order.body));
  const invoice = await call('/invoices', { token: tok.rec, key: k(), body: { patientId, items: [{ serviceId: svc.lab.id, quantity: 1 }] } });
  assert.equal(invoice.status, 201, JSON.stringify(invoice.body));
  assert.equal(invoice.body.heldForService, true);
  let rows = await ordersOf(patientId);
  assert.deepEqual(rows.map((r) => [r.id, r.status, r.invoice_id, r.notes]), [[order.body.id, 'paid', invoice.body.id, 'صائم']]);
  const listed = (await call('/orders/worklist/lab?status=paid', { token: tech() })).body.find((o) => o.id === order.body.id);
  assert.equal(listed.heldInvoiceNumber, invoice.body.invoiceNumber, 'the lab sees it as held for payment');
  assert.equal((await call(`/orders/${order.body.id}/send-to-cashier`, { token: tech(), body: {} })).status, 200);
  assert.equal((await call(`/invoices/${invoice.body.id}/approve`, { token: tok.cash, key: k(), body: {} })).status, 200);
  const paid = await call(`/invoices/${invoice.body.id}/pay`, { token: tok.cash, key: k(), body: { amount: '100.00', method: 'cash', bookReceiptNumber: `H${tag}` } });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  rows = await ordersOf(patientId);
  assert.deepEqual(rows.map((r) => [r.id, r.status]), [[order.body.id, 'paid']], 'payment opens no second order');
  // The money is held on the invoice: the order is not cancelled by hand
  assert.equal((await call(`/orders/${order.body.id}/status`, { token: tech(), body: { status: 'cancelled', note: 'x' } })).status, 409);
});

test('paying a mixed invoice marks the doctor\'s order paid; lines no order asked for still open one', async (t) => {
  if (isDatabaseMock()) return t.skip('no real DB');
  const { patientId, visitId } = await clinicPatient();
  const order = await call('/emr/orders', { token: tok.doc, body: { visitId, orderType: 'lab', items: [{ code: svc.lab.code, name: svc.lab.nameAr }] } });
  const invoice = await call('/invoices', { token: tok.rec, key: k(), body: { patientId, items: [
    { serviceId: svc.lab.id, quantity: 1 }, { serviceId: svc.lab2.id, quantity: 1 }, { serviceId: svc.other.id, quantity: 1 }] } });
  assert.equal(invoice.status, 201, JSON.stringify(invoice.body));
  assert.ok(!invoice.body.heldForService);
  assert.equal((await ordersOf(patientId)).find((r) => r.id === order.body.id).status, 'pending', 'unpaid until the treasury collects');
  assert.equal((await call(`/invoices/${invoice.body.id}/approve`, { token: tok.cash, key: k(), body: {} })).status, 200);
  const paid = await call(`/invoices/${invoice.body.id}/pay`, { token: tok.cash, key: k(), body: { amount: '300.00', method: 'cash', bookReceiptNumber: `M${tag}` } });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  const rows = await ordersOf(patientId);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].id, rows[0].status, rows[0].invoice_id], [order.body.id, 'paid', invoice.body.id]);
  assert.equal(rows[1].notes, `auto from invoice:${invoice.body.id}`);
  assert.deepEqual(rows[1].items.map((i) => i.serviceId), [svc.lab2.id], 'only the test the doctor did not ask for');
});

test('voiding the invoice puts the doctor\'s order back to waiting for payment', async (t) => {
  if (isDatabaseMock()) return t.skip('no real DB');
  const { patientId, visitId } = await clinicPatient();
  const order = await call('/emr/orders', { token: tok.doc, body: { visitId, orderType: 'lab', items: [{ code: svc.lab.code, name: svc.lab.nameAr }] } });
  const invoice = await call('/invoices', { token: tok.rec, key: k(), body: { patientId, items: [{ serviceId: svc.lab.id, quantity: 1 }] } });
  assert.equal((await ordersOf(patientId))[0].status, 'paid');
  const req = await call(`/invoices/${invoice.body.id}/cancel-request`, { token: tok.rec, key: k(), body: { reason: 'خطأ' } });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  const done = await call(`/invoices/cancel-requests/${req.body.id}/approve`, { token: tok.cash, key: k(), body: {} });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const rows = await ordersOf(patientId);
  assert.deepEqual(rows.map((r) => [r.id, r.status, r.invoice_id]), [[order.body.id, 'pending', null]]);
});

function tech() { return tok.tech; }
