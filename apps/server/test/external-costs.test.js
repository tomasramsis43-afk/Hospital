/** External cost comes off before the split; several providers wait for a choice; a doctor can waive his share. */
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = `Ec-${crypto.randomUUID()}`;
const sfx = String(Date.now()).slice(-7);
let server, base, pool, tok, doctor, crown, exam;

async function call(path, who, body, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok[who]}`, 'Idempotency-Key': crypto.randomUUID() },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const ok = async (...args) => {
  const res = await call(...args);
  assert.ok(res.status < 300, `${args[0]} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const patient = async () => (await ok('/api/patients', 'rec',
  { fullName: `مريض تكلفة ${crypto.randomUUID().slice(0, 8)}`, phone: `012${sfx}3`, confirmNotDuplicate: true })).id;
const invoice = async (serviceId, extra = {}) => ok('/api/invoices', 'rec',
  { patientId: await patient(), doctorEmployeeId: doctor, items: [{ serviceId, ...extra }] });
const payAll = async (inv) => {
  await ok(`/api/invoices/${inv.id}/approve`, 'cash', {});
  await ok(`/api/invoices/${inv.id}/pay`, 'cash', { amount: Number(inv.total), method: 'cash', bookReceiptNumber: `B${crypto.randomUUID().slice(0, 8)}` });
};
const balance = async () => Number((await pool.query(
  'SELECT COALESCE(SUM(credit - debit), 0) AS b FROM doctor_account_entries WHERE employee_id = $1', [doctor])).rows[0].b);
const owed = async (name) => (await ok('/api/external-costs/providers', 'acc')).find((p) => p.name === name);

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  pool = getPool();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  tok = {};
  for (const [key, role] of [['rec', 'reception'], ['cash', 'cashier'], ['acc', 'accountant'], ['admin', 'super_admin']]) {
    await auth.createUser({ username: `ec_${key}_${sfx}`, password, fullName: key, roles: [role] });
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: `ec_${key}_${sfx}`, password })
    });
    tok[key] = (await res.json()).token;
  }
  doctor = (await pool.query(
    `INSERT INTO employees (employee_code, full_name, is_doctor, is_active, branch_id, doctor_default_share_percent)
     VALUES ($1, $2, true, true, 1, 70) RETURNING id`, [`EC${sfx}`, `د. أسنان ${sfx}`])).rows[0].id;
  const service = async (code, price) => (await ok('/api/services', 'admin',
    { code: `${code}-${sfx}`, nameAr: `${code} ${sfx}`, category: 'procedure', price })).id;
  crown = await service('EC-CROWN', '2000');
  exam = await service('EC-EXAM', '100');
  await freeTreasury();
  await ok('/api/shifts/open', 'cash', { countedBalance: '0', varianceReason: 'اختبار' });
});
test.after(() => server.close());

test('one provider: cost comes off, then the split', async () => {
  await ok(`/api/external-costs/services/${crown}`, 'admin', { providers: [{ name: `النور ${sfx}`, cost: '1000' }] }, 'PUT');
  const before = await balance();
  await payAll(await invoice(crown));
  assert.equal(await balance() - before, 700);
  assert.equal(Number((await owed(`النور ${sfx}`)).remaining), 1000);
});

test('several providers: nothing is due until one is chosen; the desk can then correct the line', async () => {
  await ok(`/api/external-costs/services/${crown}`, 'admin',
    { providers: [{ name: `النور ${sfx}`, cost: '1000' }, { name: `الشفا ${sfx}`, cost: '800' }] }, 'PUT');
  const before = await balance();
  const inv = await invoice(crown);
  await payAll(inv);
  assert.equal(await balance(), before);
  const [item] = await ok(`/api/external-costs/invoices/${inv.id}`, 'cash');
  assert.equal(item.needsProvider, true);
  const second = item.options.find((o) => o.name === `الشفا ${sfx}`);
  await ok(`/api/external-costs/items/${item.itemId}/provider`, 'cash', { providerId: second.providerId });
  assert.equal(await balance() - before, 840);
  assert.equal(Number((await owed(`الشفا ${sfx}`)).remaining), 800);
  assert.equal((await call(`/api/external-costs/items/${item.itemId}/provider`, 'cash', { providerId: second.providerId })).status, 403);
  assert.equal((await call(`/api/external-costs/items/${item.itemId}`, 'cash', { cost: '1', reason: 'x' }, 'PUT')).status, 403);
  await ok(`/api/external-costs/items/${item.itemId}`, 'acc', { cost: '1200', shareType: 'percent', shareValue: 50, reason: 'استثناء' }, 'PUT');
  assert.equal(await balance() - before, 400);
  assert.equal(Number((await owed(`الشفا ${sfx}`)).remaining), 1200);
});

test('waiver: the patient pays the hospital part only and the doctor earns nothing', async () => {
  const before = await balance();
  const inv = await invoice(exam, { doctorWaived: true });
  assert.equal(Number(inv.total), 30);
  await payAll(inv);
  assert.equal(await balance(), before);
});

test('a provider is paid through the treasury only what the released cost still owes him (F-CASH-04)', async () => {
  const svc = (await ok('/api/services', 'admin', { code: `EC-LAB-${sfx}`, nameAr: `تحليل خارجي ${sfx}`, category: 'procedure', price: '500' })).id;
  await ok(`/api/external-costs/services/${svc}`, 'admin', { providers: [{ name: `المعمل ${sfx}`, cost: '300' }] }, 'PUT');
  await payAll(await invoice(svc));
  const provider = await owed(`المعمل ${sfx}`);
  assert.equal(Number(provider.remaining), 300);
  const ask = (amount) => call('/api/cashbox/expenses', 'cash', { amount, beneficiary: 'مورد', reason: 'سداد تكلفة خارجية', providerId: provider.id });
  assert.equal((await ask('300.01')).status, 409, 'more than is owed');
  const first = await ask('200');
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal((await ask('150')).status, 409, 'a pending request counts against what is owed');
  const second = await ask('100');
  assert.equal(second.status, 201, JSON.stringify(second.body));
  await ok(`/api/cashbox/expenses/${first.body.id}/decision`, 'admin', { decision: 'approve' });
  await ok(`/api/cashbox/expenses/${second.body.id}/decision`, 'admin', { decision: 'approve' });
  assert.equal(Number((await owed(`المعمل ${sfx}`)).remaining), 0);
  // A request left pending from before this check cannot be approved past what is owed either.
  const { rows: [legacy] } = await pool.query(
    `INSERT INTO cash_expense_requests (request_number, amount, beneficiary, reason, expense_account, requested_by, requested_shift_id, branch_id, provider_id)
     SELECT 'EX' || lpad(nextval('cash_expense_seq')::text, 6, '0'), 50, beneficiary, reason, expense_account, requested_by, requested_shift_id, branch_id, provider_id
       FROM cash_expense_requests WHERE id = $1 RETURNING id`, [first.body.id]);
  assert.equal((await call(`/api/cashbox/expenses/${legacy.id}/decision`, 'admin', { decision: 'approve' })).status, 409);
  assert.equal(Number((await owed(`المعمل ${sfx}`)).remaining), 0);
});
