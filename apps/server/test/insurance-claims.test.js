/**
 * Insurance claims list their invoices (findings F-INS-03 and F-INS-04 of the forensic audit):
 * only treasury-approved invoices are claimed, each invoice once, and an invoice inside a
 * submitted or paid claim can be neither voided nor re-priced.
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
const contracts = require('../src/modules/contracts/contracts.service');
const { freeTreasury } = require('./helpers/drawers');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`;
const U = {};
let pool;
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

async function mkUser(key, roles) {
  const username = uniq(`ic_${key}_`);
  const u = await auth.createUser({ username, password: 'Insurance-claims-1!', fullName: `IC ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `IC ${key}`, username };
}
async function invoiceFor(contractId, price) {
  const patient = await patients.registerPatient({ fullName: `مريض مطالبة ${uniq('')}`, phone: `011${String(Date.now()).slice(-8)}` }, U.reception);
  const { rows: [s] } = await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate)
     VALUES ($1, 'خدمة مطالبة', 'clinic', $2, 1, true, 0) RETURNING id`, [uniq('ICS'), price]);
  return billing.createInvoice({ patientId: patient.id || patient.patient?.id, specialty: 'تأمين', items: [{ serviceId: s.id, quantity: 1 }], contractId }, U.reception);
}
const thisMonth = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1]; };
const claimLines = async (claimId) => (await pool.query(
  'SELECT invoice_id FROM insurance_claim_items WHERE claim_id = $1 ORDER BY invoice_id', [claimId])).rows.map((r) => r.invoice_id);

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('reception', ['reception']);
  await mkUser('cashier', ['cashier']);
  await mkUser('supervisor', ['cashier_supervisor']);
  await mkUser('admin', ['super_admin']);
  await freeTreasury();
  await cashier.openShift('0', U.cashier, { varianceReason: 'اختبار' });
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

// There is no direct void or refund: reception asks and the treasury decides.
async function viaRequest(invoiceId, reason, decider, { amount = null, refundMethod = null } = {}) {
  const req = await billing.requestCancellation(invoiceId, reason, U.reception, { amount });
  return billing.decideCancellation(req.id, { approve: true, refundMethod, originalReceiptReturned: true }, decider);
}

test('a claim lists only approved invoices, each once (F-INS-04)', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const c = await contracts.createContract({ companyName: uniq('شركة '), contractNumber: uniq('IC'), startDate: day(-30), endDate: day(300),
    coveragePercent: 100, hospitalSharePercent: 0, requiresApprovalAbove: 0 }, U.admin);
  const approved = await billing.approve((await invoiceFor(c.id, 300)).id, U.cashier);
  const returned = await invoiceFor(c.id, 500);
  await billing.returnInvoice(returned.id, 'بيانات ناقصة', U.cashier);
  const pending = await invoiceFor(c.id, 700);

  const claim = await contracts.generateMonthlyClaim(c.id, ...thisMonth(), U.admin);
  assert.equal(claim.totalInvoices, 1);
  assert.equal(claim.totalCompanyShare, 300);
  assert.deepEqual(await claimLines(claim.id), [approved.id]);
  assert.ok(![returned.id, pending.id].some((id) => id === approved.id));

  // Regenerating the draft rebuilds its lines without duplicating them.
  await billing.approve(pending.id, U.cashier);
  const again = await contracts.generateMonthlyClaim(c.id, ...thisMonth(), U.admin);
  assert.equal(again.id, claim.id);
  assert.equal(again.totalCompanyShare, 1000);
  assert.deepEqual(await claimLines(claim.id), [approved.id, pending.id].sort((a, b) => a - b));
});

test('an invoice in a submitted or paid claim cannot be voided; a stale draft cannot be submitted (F-INS-03)', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const c = await contracts.createContract({ companyName: uniq('شركة '), contractNumber: uniq('IC'), startDate: day(-30), endDate: day(300),
    coveragePercent: 100, hospitalSharePercent: 0, requiresApprovalAbove: 0 }, U.admin);
  const a = await billing.approve((await invoiceFor(c.id, 400)).id, U.cashier);
  const b = await billing.approve((await invoiceFor(c.id, 250)).id, U.cashier);
  const claim = await contracts.generateMonthlyClaim(c.id, ...thisMonth(), U.admin);

  // Still a draft: voiding is allowed, but the draft must be regenerated before it is sent.
  await viaRequest(b.id, 'خطأ', U.supervisor);
  await assert.rejects(contracts.updateClaimStatus(claim.id, 'submitted', U.admin), (e) => e.statusCode === 409 && /أعد توليد/.test(e.message));
  const fresh = await contracts.generateMonthlyClaim(c.id, ...thisMonth(), U.admin);
  assert.equal(fresh.totalCompanyShare, 400);
  await contracts.updateClaimStatus(claim.id, 'submitted', U.admin);

  // The request stays pending when the treasury's approval is refused, so the same one is tried again.
  const ask = await billing.requestCancellation(a.id, 'بعد الإرسال', U.reception);
  const approve = () => billing.decideCancellation(ask.id, { approve: true }, U.supervisor);
  await assert.rejects(approve(), (e) => e.code === 'HL001' && /مطالبة تأمين/.test(e.message));
  await contracts.updateClaimStatus(claim.id, 'paid', U.admin, { receivedAmount: '400' });
  await assert.rejects(approve(), (e) => e.code === 'HL001');
  const { rows: [inv] } = await pool.query('SELECT status FROM invoices WHERE id = $1', [a.id]);
  assert.notEqual(inv.status, 'voided');
});

test('the hospital-borne share leaves receivables at issue and comes back on void (F-INS-01)', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const c = await contracts.createContract({ companyName: uniq('شركة '), contractNumber: uniq('IC'), startDate: day(-30), endDate: day(300),
    coveragePercent: 70, hospitalSharePercent: 10, requiresApprovalAbove: 0 }, U.admin);
  const inv = await invoiceFor(c.id, 1000);
  assert.equal(Number(inv.hospitalShare), 100);
  await billing.approve(inv.id, U.cashier);
  const net = async (type) => Object.fromEntries((await pool.query(
    `SELECT jl.account_code, SUM(jl.debit - jl.credit)::numeric(14,2)::text AS v
       FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
      WHERE je.reference_id = $1 AND je.reference_type = ANY($2::text[]) GROUP BY jl.account_code`,
    [String(inv.id), type])).rows.map((r) => [r.account_code, r.v]));
  assert.deepEqual(await net(['invoice_issue']), { 1300: '900.00', 4100: '-1000.00', 4160: '100.00' });

  await viaRequest(inv.id, 'خطأ', U.supervisor);
  const all = await net(['invoice_issue', 'invoice_void']);
  assert.ok(Object.values(all).every((v) => v === '0.00'), `void reverses exactly what issue posted: ${JSON.stringify(all)}`);
});

test('an invoice drafted last month and approved this month is claimed this month, once', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const c = await contracts.createContract({ companyName: uniq('شركة '), contractNumber: uniq('IC'), startDate: day(-90), endDate: day(300),
    coveragePercent: 100, hospitalSharePercent: 0, requiresApprovalAbove: 0 }, U.admin);
  const inv = await invoiceFor(c.id, 450);
  // drafted at the end of last month (Cairo), approved now
  await pool.query("UPDATE invoices SET created_at = date_trunc('month', NOW()) - INTERVAL '2 hours' WHERE id = $1", [inv.id]);
  await billing.approve(inv.id, U.cashier);
  const { rows: [{ y, m }] } = await pool.query(
    "SELECT EXTRACT(YEAR FROM NOW() - INTERVAL '1 month')::int AS y, EXTRACT(MONTH FROM NOW() - INTERVAL '1 month')::int AS m");
  const last = await contracts.generateMonthlyClaim(c.id, y, m, U.admin);
  assert.equal(last.totalInvoices, 0, 'not owed by the company before approval');
  const { rows: [now] } = await pool.query('SELECT EXTRACT(YEAR FROM NOW())::int AS y, EXTRACT(MONTH FROM NOW())::int AS m');
  const current = await contracts.generateMonthlyClaim(c.id, now.y, now.m, U.admin);
  assert.deepEqual(await claimLines(current.id), [inv.id]);
  assert.equal(current.totalCompanyShare, 450);
});
