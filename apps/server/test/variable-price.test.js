/** A service ticked "variable" lets reception type the line amount (invoices and ER); fixed services stay locked. */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = `Vp-${crypto.randomUUID()}`;
const sfx = String(Date.now()).slice(-7);
let server, base, reception, admin, variable, fixed;

async function call(path, token, body, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': crypto.randomUUID() },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const patient = async () => (await call('/api/patients', reception,
  { fullName: `مريض متغير ${sfx} ${crypto.randomUUID().slice(0, 6)}`, phone: `011${sfx}2`, confirmNotDuplicate: true })).body.id;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (name, role) => {
    await auth.createUser({ username: `${name}_${sfx}`, password, fullName: name, roles: [role] });
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: `${name}_${sfx}`, password })
    });
    return (await res.json()).token;
  };
  reception = await login('vp_rec', 'reception');
  admin = await login('vp_admin', 'super_admin');
  const make = async (code, priceVariable) => (await call('/api/services', admin,
    { code: `${code}-${sfx}`, nameAr: `${code} ${sfx}`, category: 'procedure', price: '300', priceVariable })).body.id;
  variable = await make('VP-STITCH', true);
  fixed = await make('VP-FIXED', false);
});
test.after(() => server.close());

test('invoice takes the typed amount only for variable services', async () => {
  const ok = await call('/api/invoices', reception, { patientId: await patient(), items: [{ serviceId: variable, unitPrice: '750' }] });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(Number(ok.body.total), 750);
  const no = await call('/api/invoices', reception, { patientId: await patient(), items: [{ serviceId: fixed, unitPrice: '1' }] });
  assert.equal(no.status, 400);
});

test('ER charges carry the typed amount to the cashier', async () => {
  const ticket = await call('/api/er/tickets', reception, { patientId: await patient(), complaint: 'جرح قطعي' });
  assert.equal(ticket.status, 201, JSON.stringify(ticket.body));
  const path = `/api/er/tickets/${ticket.body.id}`;
  assert.equal((await call(`${path}/charges`, reception, { serviceId: fixed, unitPrice: '1' })).status, 400);
  await call(`${path}/charges`, reception, { serviceId: variable, unitPrice: '500' });
  await call(`${path}/charges`, reception, { serviceId: variable, unitPrice: '200' });
  await call(`${path}/charges`, reception, { serviceId: fixed });
  const sent = await call(`${path}/payment-request`, reception, {});
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal(Number(sent.body.total), 1000);
});
