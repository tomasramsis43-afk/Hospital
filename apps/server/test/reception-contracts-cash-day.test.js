/** Reception picks a contract for one visit only, contracts link patients, and the cashier sees today's drawer figures. */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, isDatabaseMock, getPool } = require('../src/core/db/pool');
const query = (sql, params) => getPool().query(sql, params);
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = `Cc-${crypto.randomUUID()}`;
const sfx = String(Date.now()).slice(-7);
let server, base, reception, cashier, admin;

async function call(path, token, body) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': crypto.randomUUID() },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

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
  reception = await login('cc_rec', 'reception');
  cashier = await login('cc_cash', 'cashier');
  admin = await login('cc_admin', 'super_admin');
});
test.after(() => server.close());

test('reception lists contracts and links a patient but cannot create contracts', async () => {
  const contract = { companyName: 'مركز اختبار', contractNumber: `CC-${sfx}`, startDate: '2020-01-01', endDate: '2099-01-01', coveragePercent: 50 };
  assert.equal((await call('/api/contracts', reception, contract)).status, 403);
  const made = await call('/api/contracts', admin, contract);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const patient = await call('/api/patients', reception, { fullName: `مريض تعاقد ${sfx}`, phone: `010${sfx}1` });
  assert.equal((await call('/api/contracts', reception)).status, 200);
  const linked = await call('/api/contracts/link-patient', reception, { patientId: patient.body.id, contractId: made.body.id });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
});

test('a contract picked at reception applies to that invoice only, never to the next visit', async () => {
  const made = await call('/api/contracts', admin, { companyName: 'تعاقد زيارة', contractNumber: `CV-${sfx}`, startDate: '2020-01-01', endDate: '2099-01-01', coveragePercent: 40 });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const svc = await call('/api/services', admin, { code: `CV-${sfx}`, nameAr: `خدمة تعاقد ${sfx}`, category: 'procedure', price: '200' });
  assert.equal(svc.status, 201, JSON.stringify(svc.body));
  const patient = await call('/api/patients', reception, { fullName: `مريض زيارة ${sfx}`, phone: `011${sfx}2` });

  const first = await call('/api/invoices', reception, { patientId: patient.body.id, contractId: made.body.id, items: [{ serviceId: svc.body.id }] });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.contractId, made.body.id);
  assert.equal(Number(first.body.companyShare), 80);

  // Nothing was saved on the patient
  const standing = await call(`/api/patients/${patient.body.id}/contract`, reception);
  assert.equal(standing.status, 200);
  assert.ok(!standing.body?.contractId, JSON.stringify(standing.body));

  // The next visit is billed without a contract unless one is picked again
  const next = await call('/api/invoices', reception, { patientId: patient.body.id, contractId: null, items: [{ serviceId: svc.body.id }] });
  assert.equal(next.status, 201, JSON.stringify(next.body));
  assert.equal(next.body.contractId, null);
  assert.ok(!Number(next.body.companyShare));

  const bad = await call('/api/invoices', reception, { patientId: patient.body.id, contractId: 999999999, items: [{ serviceId: svc.body.id }] });
  assert.equal(bad.status, 404);
});

test('a fully covered invoice is approved without an amount or book receipt, and a stuck one can be settled', async () => {
  const made = await call('/api/contracts', admin, { companyName: 'تعاقد كامل', contractNumber: `CF-${sfx}`, startDate: '2020-01-01', endDate: '2099-01-01', coveragePercent: 100 });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const svc = await call('/api/services', admin, { code: `CF-${sfx}`, nameAr: `خدمة تعاقد كامل ${sfx}`, category: 'procedure', price: '110' });
  assert.equal(svc.status, 201, JSON.stringify(svc.body));
  const patient = await call('/api/patients', reception, { fullName: `مريض تعاقد كامل ${sfx}`, phone: `012${sfx}3` });
  const bill = () => call('/api/invoices', reception, { patientId: patient.body.id, contractId: made.body.id, items: [{ serviceId: svc.body.id }] });

  const fresh = await bill();
  assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
  const approved = await call(`/api/invoices/${fresh.body.id}/approve`, cashier, {});
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.status, 'paid');
  // The waiting receipt shows the contract's share and nothing left on the patient
  const slip = await call(`/api/invoices/${fresh.body.id}/waiting-receipt`, cashier);
  assert.equal(slip.status, 200, JSON.stringify(slip.body));
  assert.equal(Number(slip.body.companyShare), 110);
  assert.equal(Number(slip.body.patientShare), 0);
  assert.equal(Number(slip.body.remaining), 0);

  // An invoice left at 'approved' with nothing due (approved before that rule) closes with no collection
  const stuck = await bill();
  await query(`UPDATE invoices SET status = 'approved', approved_at = NOW() WHERE id = $1`, [stuck.body.id]);
  const settled = await call(`/api/invoices/${stuck.body.id}/settle`, cashier, {});
  assert.equal(settled.status, 200, JSON.stringify(settled.body));
  assert.equal(settled.body.status, 'paid');
  assert.equal((await call(`/api/invoices/${stuck.body.id}/settle`, cashier, {})).status, 409);
  const pays = await query('SELECT count(*)::int AS n FROM payments WHERE invoice_id = $1', [stuck.body.id]);
  assert.equal(pays.rows[0].n, 0);

  // Something still due for the patient: settle refuses
  const plain = await call('/api/invoices', reception, { patientId: patient.body.id, contractId: null, items: [{ serviceId: svc.body.id }] });
  await query(`UPDATE invoices SET status = 'approved', approved_at = NOW() WHERE id = $1`, [plain.body.id]);
  assert.equal((await call(`/api/invoices/${plain.body.id}/settle`, cashier, {})).status, 409);
});

test('cashier reads the four figures of today', async () => {
  const day = await call('/api/cashbox/today', cashier);
  assert.equal(day.status, 200, JSON.stringify(day.body));
  const { openingBalance, totalIn, totalOut, closingBalance } = day.body;
  assert.equal(Math.round((openingBalance + totalIn - totalOut) * 100), Math.round(closingBalance * 100));
  assert.equal((await call('/api/cashbox/today', reception)).status, 403);
});
