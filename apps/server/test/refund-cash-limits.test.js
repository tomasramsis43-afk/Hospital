/**
 * Cash refunds (F-REF-03): cash leaves the drawer only for money that came in as cash, and only when the
 * drawer holds it. Card and transfer refunds keep the overall cap. Needs a migrated database.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const patients = require('../src/modules/patients/patients.service');
const billing = require('../src/modules/billing/billing.service');
const cashier = require('../src/modules/cashier/cashier.service');
const { freeTreasury } = require('./helpers/drawers');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`;
const password = `Rf-${crypto.randomBytes(9).toString('hex')}`;
const U = {};
let pool;

async function mkUser(key, roles) {
  const u = await auth.createUser({ username: uniq(`rf_${key}_`), password, fullName: `RF ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `RF ${key}` };
}
async function paidInvoice(price, payments) {
  const patient = await patients.registerPatient({ fullName: `مريض رد ${uniq('')}`, phone: `011${String(Date.now()).slice(-8)}` }, U.reception);
  const { rows: [s] } = await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate)
     VALUES ($1, 'خدمة رد', 'clinic', $2, 1, true, 0) RETURNING id`, [uniq('RFS'), price]);
  const inv = await billing.createInvoice({ patientId: patient.id || patient.patient?.id, specialty: 'عام', items: [{ serviceId: s.id, quantity: 1 }] }, U.reception);
  await billing.approve(inv.id, U.cashier);
  for (const [method, amount] of payments) {
    await billing.pay(inv.id, { amount: String(amount), method, bookReceiptNumber: uniq('RF-') }, U.cashier);
  }
  return inv;
}
async function refund(invoiceId, amount, refundMethod) {
  const req = await billing.requestCancellation(invoiceId, 'اختبار رد', U.reception, { amount: amount == null ? null : String(amount) });
  try {
    return await billing.decideCancellation(req.id, { approve: true, refundMethod, originalReceiptReturned: true }, U.cashier);
  } catch (err) {
    await billing.decideCancellation(req.id, { approve: false, note: 'رفض بعد الخطأ' }, U.cashier);
    throw err;
  }
}

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('reception', ['reception']);
  // collects, decides refunds (invoice:refund) and pays them out of its own drawer
  await mkUser('cashier', ['cashier_supervisor']);
  await freeTreasury();
  await cashier.openShift('1000', U.cashier, { varianceReason: 'اختبار' });
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('a card payment is not refunded in cash; it goes back by card', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const inv = await paidInvoice(400, [['card', 400]]);
  await assert.rejects(refund(inv.id, 100, 'cash'), (e) => e.statusCode === 409 && /نقداً/.test(e.message));
  const ok = await refund(inv.id, 100, 'card');
  assert.equal(ok.invoice.creditedAmount, '100.00');
  // a full cancellation of the rest in cash is refused for the same reason
  await assert.rejects(refund(inv.id, null, 'cash'), (e) => e.statusCode === 409);
});

test('a mixed payment refunds in cash only up to the cash part', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const inv = await paidInvoice(500, [['cash', 200], ['card', 300]]);
  await assert.rejects(refund(inv.id, 250, 'cash'), (e) => e.statusCode === 409);
  const cash = await refund(inv.id, 200, 'cash');
  assert.equal(cash.refund.method, 'cash');
  await assert.rejects(refund(inv.id, 1, 'cash'), (e) => e.statusCode === 409, 'the cash part is used up');
  const card = await refund(inv.id, 300, 'card');
  assert.equal(card.refund.method, 'card');
});

test('a cash refund needs the cash in the drawer it is paid from', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const inv = await paidInvoice(300, [['cash', 300]]);
  // the supervisor's drawer is a fresh, empty shift
  await freeTreasury();
  await cashier.openShift('0', U.cashier, { varianceReason: 'اختبار' });
  await assert.rejects(refund(inv.id, 300, 'cash'), (e) => e.statusCode === 409 && /الدرج/.test(e.message));
  await freeTreasury();
  await cashier.openShift('300', U.cashier, { varianceReason: 'اختبار' });
  const ok = await refund(inv.id, 300, 'cash');
  assert.equal(ok.refund.method, 'cash');
});
