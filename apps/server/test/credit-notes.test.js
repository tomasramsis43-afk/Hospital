/**
 * A refund is a credit note (finding F-REV-01 of the forensic audit): revenue falls, the refunded
 * amount is not owed again, and a later void reverses only what is left.
 * Needs a migrated database in DATABASE_URL.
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
const U = {};
let pool;

async function mkUser(key, roles) {
  const username = uniq(`cn_${key}_`);
  const u = await auth.createUser({ username, password: 'Credit-notes-2026!', fullName: `CN ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `CN ${key}`, username };
}
async function paidInvoice(price) {
  const patient = await patients.registerPatient({ fullName: `مريض إشعار ${uniq('')}`, phone: `012${String(Date.now()).slice(-8)}` }, U.reception);
  const { rows: [s] } = await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate)
     VALUES ($1, 'خدمة إشعار', 'clinic', $2, 1, true, 0) RETURNING id`, [uniq('CNS'), price]);
  const inv = await billing.createInvoice({ patientId: patient.id || patient.patient?.id, specialty: 'عام', items: [{ serviceId: s.id, quantity: 1 }] }, U.reception);
  await billing.approve(inv.id, U.cashier);
  await billing.pay(inv.id, { amount: String(price), method: 'cash', bookReceiptNumber: uniq('CN-') }, U.cashier);
  return inv;
}
const invoiceNet = async (invoiceId) => Object.fromEntries((await pool.query(
  `SELECT jl.account_code, SUM(jl.debit - jl.credit)::numeric(14,2)::text AS v
     FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
     LEFT JOIN payments p ON je.reference_type = 'payment' AND p.id::text = je.reference_id
    WHERE (je.reference_type LIKE 'invoice\\_%' AND je.reference_id = $1) OR p.invoice_id = $2
    GROUP BY jl.account_code`, [String(invoiceId), invoiceId])).rows.map((r) => [r.account_code, r.v]));

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('reception', ['reception']);
  await mkUser('cashier', ['cashier']);
  await mkUser('finance', ['financial_director']);
  await freeTreasury();
  await cashier.openShift('0', U.cashier, { varianceReason: 'اختبار' });
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

// There is no direct void or refund: reception asks and the treasury decides.
async function viaRequest(invoiceId, reason, decider, { amount = null, refundMethod = null } = {}) {
  const req = await billing.requestCancellation(invoiceId, reason, U.reception, { amount });
  return billing.decideCancellation(req.id, { approve: true, refundMethod, originalReceiptReturned: true }, decider);
}

test('a partial refund lowers revenue and is not owed again', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const inv = await paidInvoice(1000);
  const r = await viaRequest(inv.id, 'جزء من الخدمة لم يقدم', U.finance, { amount: '300', refundMethod: 'card' });
  assert.equal(r.invoice.status, 'paid');
  assert.equal(r.invoice.creditedAmount, '300.00');
  assert.equal(Number(r.invoice.remaining), 0);
  assert.deepEqual(await invoiceNet(inv.id), { 1100: '1000.00', 1200: '-300.00', 1300: '0.00', 4100: '-700.00' });
  await assert.rejects(billing.pay(inv.id, { amount: '300', method: 'cash', bookReceiptNumber: uniq('CN-') }, U.cashier),
    (e) => e.statusCode === 409);
});

test('cancelling the rest after a partial refund reverses only what is left', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const inv = await paidInvoice(1000);
  await viaRequest(inv.id, 'جزء لم يقدم', U.finance, { amount: '300', refundMethod: 'card' });
  const req = await billing.requestCancellation(inv.id, 'إلغاء الباقي', U.reception);
  // The refund of what is left is approved by finance besides the cashier who decides (F-SOD-04).
  const out = await billing.decideCancellation(req.id, { approve: true, refundMethod: 'card', originalReceiptReturned: true,
    approvalUsername: U.finance.username, approvalPassword: 'Credit-notes-2026!' }, U.cashier);
  assert.equal(out.invoice.status, 'voided');
  const net = await invoiceNet(inv.id);
  assert.equal(net[1300], '0.00', 'nothing owed');
  assert.equal(net[4100], '0.00', 'no revenue left');
  assert.equal(Number(net[1100]) + Number(net[1200]), 0, 'all money returned');
});
