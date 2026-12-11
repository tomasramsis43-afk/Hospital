/**
 * Patient advances (finding F-REV-07 of the forensic audit): money taken before the service is owed to
 * the patient (2460) until an invoice is paid from it; cash advances belong to the cashier's drawer;
 * nothing is applied or handed back beyond the patient's balance; handing money back needs a supervisor.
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
const deposits = require('../src/modules/billing/deposits.service');
const cashier = require('../src/modules/cashier/cashier.service');
const finance = require('../src/modules/ledger/finance.service');
const { freeTreasury } = require('./helpers/drawers');

const PW = 'Patient-advance-2026!';
const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`;
const U = {};
let pool;
let shiftId;

async function mkUser(key, roles) {
  const username = uniq(`pa_${key}_`);
  const u = await auth.createUser({ username, password: PW, fullName: `PA ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `PA ${key}`, username };
}
async function gl(code) {
  const { rows: [r] } = await pool.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::numeric(14,2)::text AS v
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.branch_id = 1 AND e.status = 'posted' AND l.account_code = $1`, [code]);
  return Number(r.v);
}
const snap = async () => ({ cash: await gl('1100'), ar: await gl('1300'), adv: await gl('2460'), drawer: await drawer() });
const delta = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, Math.round((a[k] - b[k]) * 100) / 100]));
async function drawer() {
  const { rows: [{ expected }] } = await pool.query(cashier.EXPECTED_SQL, [shiftId]);
  return Number(expected);
}
async function mkPatient() {
  const p = await patients.registerPatient({ fullName: `مريض دفعة ${uniq('')}`, phone: `011${String(Date.now()).slice(-8)}` }, U.reception);
  return p.id || p.patient?.id;
}
async function approvedInvoice(patientId, price) {
  const { rows: [s] } = await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate) VALUES ($1, 'خدمة دفعة', 'clinic', $2, 1, true, 0) RETURNING id`,
    [uniq('PAS'), price]);
  const inv = await billing.createInvoice({ patientId, specialty: 'باطنة', items: [{ serviceId: s.id, quantity: 1 }] }, U.reception);
  return billing.approve(inv.id, U.cashier);
}
async function rejects(fn, status, check) {
  await assert.rejects(fn, (e) => { assert.equal(e.statusCode, status, `${e.statusCode} ${e.message}`); if (check) check(e); return true; });
}

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('reception', ['reception']);
  await mkUser('cashier', ['cashier']);
  await mkUser('supervisor', ['cashier_supervisor']);
  await freeTreasury();
  shiftId = (await cashier.openShift('0', U.cashier, { varianceReason: 'اختبار' })).id;
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

// There is no direct void or refund: reception asks and the treasury decides.
async function viaRequest(invoiceId, reason, decider, { amount = null, refundMethod = null } = {}) {
  const req = await billing.requestCancellation(invoiceId, reason, U.reception, { amount });
  return billing.decideCancellation(req.id, { approve: true, refundMethod, originalReceiptReturned: true }, decider);
}

test('an advance of 500 then a service of 800: 500 from the advance, 300 in cash, and the books agree', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const patientId = await mkPatient();
  let before = await snap();
  const shiftBefore = (await cashier.getCurrentShift(U.cashier)).patientAdvances;
  const dep = await deposits.collectDeposit(patientId, { amount: '500', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier);
  assert.equal(dep.balance, 500);
  // The cashier's shift panel shows the cash advance it now holds.
  const shiftAfter = (await cashier.getCurrentShift(U.cashier)).patientAdvances;
  assert.equal(Number(shiftAfter.net) - Number(shiftBefore.net), 500);
  assert.equal(shiftAfter.count - shiftBefore.count, 1);
  // Cash is in the drawer and owed to the patient; nothing is revenue or receivable yet.
  assert.deepEqual(delta(await snap(), before), { cash: 500, ar: 0, adv: -500, drawer: 500 });

  const inv = await approvedInvoice(patientId, 800);
  await rejects(() => billing.pay(inv.id, { amount: '500.01', method: 'deposit' }, U.cashier), 409);
  before = await snap();
  const fromAdvance = await billing.pay(inv.id, { amount: '500', method: 'deposit' }, U.cashier);
  assert.equal(fromAdvance.invoice.status, 'partial');
  // The advance settles the receivable; no cash moves.
  assert.deepEqual(delta(await snap(), before), { cash: 0, ar: -500, adv: 500, drawer: 0 });
  await rejects(() => billing.pay(inv.id, { amount: '1', method: 'deposit' }, U.cashier), 409, (e) => assert.equal(e.details.balance, '0.00'));
  const rest = await billing.pay(inv.id, { amount: '300', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier);
  assert.equal(rest.invoice.status, 'paid');
  const view = await deposits.getDeposits(patientId, U.cashier);
  assert.equal(view.balance, 0);
  assert.deepEqual(view.movements.map((m) => [m.kind, m.amount]).sort(), [['applied', 500], ['deposit', 500]]);
});

test('handing an advance back needs a supervisor and never exceeds the balance or the drawer', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const patientId = await mkPatient();
  await deposits.collectDeposit(patientId, { amount: '200', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier);
  await rejects(() => deposits.refundDeposit(patientId, { amount: '50', method: 'cash', reason: 'لم يحضر' }, U.cashier), 403,
    (e) => assert.equal(e.details.requiresApproval, true));
  await rejects(() => deposits.refundDeposit(patientId, { amount: '50', method: 'cash', reason: 'لم يحضر',
    approvalUsername: U.supervisor.username, approvalPassword: 'wrong-password' }, U.cashier), 401);
  const approval = { approvalUsername: U.supervisor.username, approvalPassword: PW };
  await rejects(() => deposits.refundDeposit(patientId, { amount: '200.01', method: 'cash', reason: 'لم يحضر', ...approval }, U.cashier), 409);
  const before = await snap();
  const back = await deposits.refundDeposit(patientId, { amount: '150', method: 'cash', reason: 'لم يحضر', ...approval }, U.cashier);
  assert.equal(back.balance, 50);
  assert.deepEqual(delta(await snap(), before), { cash: -150, ar: 0, adv: 150, drawer: -150 });
  const { rows: [row] } = await pool.query('SELECT approved_by FROM patient_deposits WHERE id = $1', [back.id]);
  assert.equal(row.approved_by, U.supervisor.id);
});

test('a refund of an invoice paid from the advance can go back to the advance', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const patientId = await mkPatient();
  await deposits.collectDeposit(patientId, { amount: '400', method: 'card', bookReceiptNumber: uniq('BK') }, U.cashier);
  const inv = await approvedInvoice(patientId, 400);
  await billing.pay(inv.id, { amount: '400', method: 'deposit' }, U.cashier);
  assert.equal((await deposits.getDeposits(patientId, U.cashier)).balance, 0);
  const before = await snap();
  await viaRequest(inv.id, 'خدمة لم تُقدَّم', U.supervisor, { amount: '100', refundMethod: 'deposit' });
  assert.equal((await deposits.getDeposits(patientId, U.cashier)).balance, 100);
  const d = delta(await snap(), before);
  assert.equal(d.cash, 0);
  assert.equal(d.drawer, 0);
  assert.equal(d.adv, -100);
});

test('the advances account reconciles to the patients\' balances and the cash to the drawers', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const report = await finance.reconciliation({ ...U.supervisor, roles: ['financial_director'] });
  const line = report.items.find((i) => i.key === 'advances');
  assert.equal(line.difference, 0, JSON.stringify(line));
  assert.ok(line.book > 0);
});
