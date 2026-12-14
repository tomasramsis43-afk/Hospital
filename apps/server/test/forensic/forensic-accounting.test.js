/**
 * Forensic accounting scenarios (audit 2026-12-10).
 *
 * Each test states what CORRECT accounting must look like. A failing test is evidence of a
 * finding in docs/forensic-audit/FORENSIC_AUDIT_REPORT.md (the finding id is in the test name).
 * Tests that pass confirm a control works.
 *
 * Needs an EMPTY, migrated, NON-production database in DATABASE_URL. It writes test data only.
 * Run:  node --test --test-concurrency=1 apps/server/test/forensic/
 * Kept outside apps/server/test/*.test.js on purpose: it is expected to fail until the fixes land.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../../src/core/db/pool');
const auth = require('../../src/modules/auth/auth.service');
const patients = require('../../src/modules/patients/patients.service');
const billing = require('../../src/modules/billing/billing.service');
const cashier = require('../../src/modules/cashier/cashier.service');
const cashbox = require('../../src/modules/cashier/cashbox.service');
const ledger = require('../../src/modules/ledger/ledger.service');
const finance = require('../../src/modules/ledger/finance.service');
const contracts = require('../../src/modules/contracts/contracts.service');
const pharmacy = require('../../src/modules/pharmacy/pharmacy.service');
const hr = require('../../src/modules/hr/hr.service');
const deposits = require('../../src/modules/billing/deposits.service');
const suppliers = require('../../src/modules/suppliers/suppliers.service');
const { hasPermission } = require('../../../../packages/shared/roles');
const { freeTreasury } = require('../helpers/drawers');
const { fund } = require('../helpers/funds');

const PW = 'Forensic-audit-2026!';
const U = {};
let pool;
let seq = 0;
const uniq = (p) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

async function mkUser(key, roles) {
  const username = uniq(`fx_${key}_`);
  await auth.createUser({ username, password: PW, fullName: `FX ${key}`, roles });
  const { rows: [r] } = await pool.query('SELECT id FROM users WHERE username = $1', [username]);
  U[key] = { id: r.id, roles, branchId: 1, fullName: `FX ${key}`, username };
  return U[key];
}

/** Net GL balance (debit - credit) of an account, branch 1, posted entries, as a string. */
async function gl(code) {
  const { rows: [r] } = await pool.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::numeric(14,2)::text AS v
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.branch_id = 1 AND e.status = 'posted' AND l.account_code = $1`, [code]);
  return Number(r.v);
}
async function glSnapshot(codes) {
  const out = {};
  for (const c of codes) out[c] = await gl(c);
  return out;
}
const delta = (after, before) => Object.fromEntries(Object.keys(after).map((k) => [k, Math.round((after[k] - before[k]) * 100) / 100]));

async function mkService(price, extra = {}) {
  const { rows: [s] } = await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate)
     VALUES ($1, $2, $3, $4, 1, true, $5) RETURNING id`,
    [uniq('FXS'), extra.name || 'خدمة تدقيق', extra.category || 'clinic', price, extra.vatRate || 0]);
  return s.id;
}
async function mkPatient() {
  const p = await patients.registerPatient({ fullName: `مريض تدقيق ${seq++}`, phone: `010${String(Date.now()).slice(-8)}` }, U.reception);
  return p.id || p.patient?.id;
}
async function openTreasury(user = U.cashier, balance = '0') {
  await freeTreasury();
  await pool.query("UPDATE shifts SET status = 'closed', closed_at = NOW() WHERE user_id = $1 AND status <> 'closed'", [user.id]);
  return cashier.openShift(balance, user, { varianceReason: 'اختبار تدقيق' });
}
/** reception invoice -> cashier approval -> returns invoice row */
// There is no direct void or refund any more: reception asks and the treasury decides.
async function cancelViaRequest(invoiceId, reason, { amount = null, refundMethod = null } = {}) {
  const req = await billing.requestCancellation(invoiceId, reason, U.reception, { amount });
  return billing.decideCancellation(req.id, { approve: true, refundMethod, originalReceiptReturned: true }, U.supervisor);
}

async function approvedInvoice(price, { contractId, qty = 1 } = {}) {
  const patientId = await mkPatient();
  const serviceId = await mkService(price);
  const inv = await billing.createInvoice({ patientId, specialty: 'تدقيق', items: [{ serviceId, quantity: qty }], contractId }, U.reception);
  return billing.approve(inv.id, U.cashier);
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'forensic tests need a real (test) database');
  pool = getPool();
  await mkUser('reception', ['reception']);
  await mkUser('cashier', ['cashier']);
  await mkUser('cashier2', ['cashier']);
  await mkUser('supervisor', ['cashier_supervisor']);
  await mkUser('accountant', ['accountant']);
  await mkUser('accountant2', ['accountant']);
  await mkUser('director', ['financial_director']);
  await mkUser('pharmacist', ['pharmacist']);
  await mkUser('pharmacist2', ['pharmacist']);
  await mkUser('itadmin', ['it_admin']);
  await mkUser('hr', ['general_manager']);
  await mkUser('admin', ['super_admin']);
});

test.after(async () => { await pool.end().catch(() => {}); });

// ------------------------------------------------------------------ scenario 1
test('S01 cash patient pays 1000: invoice, receipt, drawer, revenue and journal agree', async () => {
  const before = await glSnapshot(['1100', '1300', '4100']);
  const shift = await openTreasury();
  const inv = await approvedInvoice(1000);
  const r = await billing.pay(inv.id, { amount: '1000', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier);
  assert.strictEqual(r.invoice.status, 'paid');
  const d = delta(await glSnapshot(['1100', '1300', '4100']), before);
  assert.deepStrictEqual(d, { 1100: 1000, 1300: 0, 4100: -1000 });
  const { rows: [{ expected }] } = await pool.query(cashier.EXPECTED_SQL, [shift.id]);
  assert.strictEqual(Number(expected), 1000);
  const tb = await ledger.trialBalance({}, U.accountant);
  assert.ok(tb.balanced, 'trial balance must balance');
});

// ------------------------------------------------------------------ scenario 2
test('S02 [F-REV-07] patient advance of 500 then a service of 800: advance, application and cash agree', async () => {
  const shift = await openTreasury(U.cashier, '0');
  const patientId = await mkPatient();
  const before = await glSnapshot(['1100', '1300', '2460', '4100']);
  await deposits.collectDeposit(patientId, { amount: '500', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier);
  assert.deepStrictEqual(delta(await glSnapshot(['1100', '1300', '2460', '4100']), before), { 1100: 500, 1300: 0, 2460: -500, 4100: 0 });
  const serviceId = await mkService(800);
  const created = await billing.createInvoice({ patientId, specialty: 'تدقيق', items: [{ serviceId, quantity: 1 }] }, U.reception);
  const inv = await billing.approve(created.id, U.cashier);
  await billing.pay(inv.id, { amount: '500', method: 'deposit' }, U.cashier);
  await billing.pay(inv.id, { amount: '300', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier);
  // 800 cash in the drawer, 800 revenue, nothing owed either way.
  assert.deepStrictEqual(delta(await glSnapshot(['1100', '1300', '2460', '4100']), before), { 1100: 800, 1300: 0, 2460: 0, 4100: -800 });
  const { rows: [{ expected }] } = await pool.query(cashier.EXPECTED_SQL, [shift.id]);
  assert.strictEqual(Number(expected), 800);
  assert.strictEqual((await deposits.getDeposits(patientId, U.cashier)).balance, 0);
});

// ------------------------------------------------------------------ scenario 3
test('S03 cancel after payment through the cancel request: refund + full revenue reversal', async () => {
  await openTreasury();
  const inv = await approvedInvoice(600);
  await billing.pay(inv.id, { amount: '600', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier);
  const before = await glSnapshot(['1100', '1300', '4100']);
  const req = await billing.requestCancellation(inv.id, 'خطأ تسجيل', U.reception);
  // The cashier holds the drawer and the decision; handing money back also needs a supervisor (F-SOD-04).
  await assert.rejects(billing.decideCancellation(req.id, { approve: true, refundMethod: 'cash', originalReceiptReturned: true }, U.cashier),
    (e) => e.statusCode === 403 && e.details?.requiresApproval === true);
  const out = await billing.decideCancellation(req.id, { approve: true, refundMethod: 'cash', originalReceiptReturned: true,
    approvalUsername: U.supervisor.username, approvalPassword: PW }, U.cashier);
  assert.strictEqual(out.invoice.status, 'voided');
  assert.deepStrictEqual(delta(await glSnapshot(['1100', '1300', '4100']), before), { 1100: -600, 1300: 0, 4100: 600 });
});

test('S03b [F-REV-01] partial refund of 300 on a paid 1000 invoice must reduce revenue, not re-open a receivable', async () => {
  await freeTreasury();
  await pool.query("UPDATE shifts SET status = 'closed', closed_at = NOW() WHERE user_id = $1 AND status <> 'closed'", [U.supervisor.id]);
  await cashier.openShift('0', U.supervisor, { varianceReason: 'اختبار' });
  const inv = await approvedInvoice(1000);
  await billing.pay(inv.id, { amount: '1000', method: 'cash', bookReceiptNumber: uniq('BK') }, U.supervisor);
  const before = await glSnapshot(['1100', '1300', '4100']);
  const r = await cancelViaRequest(inv.id, 'جزء من الخدمة لم يقدم', { amount: '300', refundMethod: 'cash' });
  const d = delta(await glSnapshot(['1100', '1300', '4100']), before);
  assert.strictEqual(d[1100], -300, 'cash leaves the drawer');
  assert.strictEqual(d[1300], 0, `patient must not owe the refunded 300 again (AR moved ${d[1300]}, invoice is now "${r.invoice.status}" with ${r.invoice.remaining ?? 'n/a'} remaining)`);
  assert.strictEqual(d[4100], 300, 'revenue must fall by the refund');
});

// ------------------------------------------------------------------ scenario 4
async function mkContract(cov, hosp = 0) {
  return contracts.createContract({ companyName: uniq('شركة '), contractNumber: uniq('C'), startDate: '2026-01-01', endDate: '2027-12-31',
    coveragePercent: cov, hospitalSharePercent: hosp, requiresApprovalAbove: 0 }, U.admin);
}

test('S04 insurance 80% company / 20% patient: claim settles the receivable exactly', async () => {
  await openTreasury();
  const c = await mkContract(80);
  const before = await glSnapshot(['1200', '1300', '1100', '4100']);
  const inv = await approvedInvoice(1000, { contractId: c.id });
  assert.strictEqual(Number(inv.patientShare), 200);
  await billing.pay(inv.id, { amount: '200', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier);
  const now = new Date();
  const claim = await contracts.generateMonthlyClaim(c.id, now.getUTCFullYear(), now.getUTCMonth() + 1, U.admin);
  assert.strictEqual(claim.totalCompanyShare, 800);
  await contracts.updateClaimStatus(claim.id, 'submitted', U.admin);
  await contracts.updateClaimStatus(claim.id, 'paid', U.admin, { receivedAmount: '800' });
  assert.deepStrictEqual(delta(await glSnapshot(['1200', '1300', '1100', '4100']), before), { 1200: 800, 1300: 0, 1100: 200, 4100: -1000 });
});

test('S04b [F-INS-01] hospital-borne share (10%) is never written off: receivable stays forever', async () => {
  await openTreasury();
  const c = await mkContract(70, 10);
  const before = await glSnapshot(['1300', '4100', '4160']);
  const inv = await approvedInvoice(1000, { contractId: c.id });
  assert.strictEqual(Number(inv.hospitalShare), 100);
  await billing.pay(inv.id, { amount: '200', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier);
  const now = new Date();
  const claim = await contracts.generateMonthlyClaim(c.id, now.getUTCFullYear(), now.getUTCMonth() + 1, U.admin);
  await contracts.updateClaimStatus(claim.id, 'paid', U.admin, { receivedAmount: String(claim.totalCompanyShare) });
  const d = delta(await glSnapshot(['1300', '4100', '4160']), before);
  assert.strictEqual(d[1300], 0, `everything is settled, receivable must be 0 (left: ${d[1300]})`);
  // Net revenue: 4100 less the hospital-borne share, which may sit in its own contra account (4160).
  const net = Math.round((d[4100] + (d[4160] || 0)) * 100) / 100;
  assert.strictEqual(net, -900, `net revenue is 900 after the hospital's 10% (booked: ${-net})`);
});

test('S04c [F-INS-02] a claim cannot be settled for less than billed: "paid" books the whole company share to bank', async () => {
  // A company that pays 600 of an 800 claim and rejects 200: the bank must show 600, the receivable
  // must clear, and the 200 must be recognised as a rejection, not as money received.
  await openTreasury();
  const c = await mkContract(80);
  const inv = await approvedInvoice(1000, { contractId: c.id });
  await billing.pay(inv.id, { amount: '200', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier);
  const now = new Date();
  const claim = await contracts.generateMonthlyClaim(c.id, now.getUTCFullYear(), now.getUTCMonth() + 1, U.admin);
  assert.strictEqual(claim.totalCompanyShare, 800);
  const before = await glSnapshot(['1200', '1300', '4150']);
  let refusedWithoutAmount = false;
  try { await contracts.updateClaimStatus(claim.id, 'paid', U.admin); } catch { refusedWithoutAmount = true; }
  assert.ok(refusedWithoutAmount, 'settling without the amount received must be refused');
  await contracts.updateClaimStatus(claim.id, 'paid', U.admin, { receivedAmount: '600', reason: 'رفض بنود' });
  const d = delta(await glSnapshot(['1200', '1300', '4150']), before);
  assert.strictEqual(d[1200], 600, `bank moved ${d[1200]} for 600 received`);
  assert.strictEqual(d[1300], -800, `receivable moved ${d[1300]}`);
  assert.strictEqual(d[4150], 200, `rejection booked ${d[4150]}`);
});

test('S04d [F-INS-03] voiding a fully-covered invoice after its claim was collected drives the receivable negative', async () => {
  const c = await mkContract(100);
  const before = await glSnapshot(['1300']);
  const inv = await approvedInvoice(500, { contractId: c.id });
  assert.strictEqual(inv.status, 'paid', 'nothing due from patient: settled on approval');
  const now = new Date();
  const claim = await contracts.generateMonthlyClaim(c.id, now.getUTCFullYear(), now.getUTCMonth() + 1, U.admin);
  await contracts.updateClaimStatus(claim.id, 'paid', U.admin, { receivedAmount: String(claim.totalCompanyShare) });
  let refused = false;
  try { await cancelViaRequest(inv.id, 'اختبار'); } catch { refused = true; }
  const d = delta(await glSnapshot(['1300']), before);
  assert.ok(refused || d[1300] >= 0, `void after the company paid must be refused (AR moved to ${d[1300]})`);
});

test('S04e [F-INS-04] a claim includes only approved invoices, never returned ones', async () => {
  const c = await mkContract(80);
  const patientId = await mkPatient();
  const serviceId = await mkService(1000);
  const inv = await billing.createInvoice({ patientId, specialty: 'تدقيق', items: [{ serviceId, quantity: 1 }], contractId: c.id }, U.reception);
  await billing.returnInvoice(inv.id, 'بيانات ناقصة', U.cashier);
  const now = new Date();
  const claim = await contracts.generateMonthlyClaim(c.id, now.getUTCFullYear(), now.getUTCMonth() + 1, U.admin);
  assert.strictEqual(claim.totalCompanyShare, 0, `a returned (unapproved) invoice was claimed: ${claim.totalCompanyShare}`);
});

// ------------------------------------------------------------------ scenario 5
async function mkDrug(vatRate) {
  return pharmacy.upsertDrug({ sku: uniq('FXD'), name: uniq('دواء '), unitCost: 10, sellPrice: 20, vatRate }, U.admin);
}

test('S05 [F-AP-01] buy supplies for 10,000 and pay 4,000: supplier balance must show 6,000', async () => {
  const drug = await mkDrug(0);
  await fund('1200', 4000); // test money in the bank, so the transfer passes the funds check (F-CASH-02)
  const before = await glSnapshot(['1400', '2100', '1200', '2200']);
  const p = await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SINV'), items: [{ itemId: drug.id, quantity: 1000, unitCost: '10', lotNumber: uniq('L'), vatRate: 0 }] }, U.admin);
  assert.deepStrictEqual(delta(await glSnapshot(['1400', '2100', '1200', '2200']), before), { 1400: 10000, 2100: -10000, 1200: 0, 2200: 0 });
  // Pay 4,000: requested by one person, approved and paid by another, by bank transfer.
  const req = await suppliers.requestPayment({ pharmacyPurchaseId: p.id, amount: '4000', paymentMethod: 'transfer' }, U.admin);
  await suppliers.approvePayment(req.id, U.accountant);
  await suppliers.payPayment(req.id, { reference: uniq('TRX') }, U.accountant);
  assert.deepStrictEqual(delta(await glSnapshot(['1400', '2100', '1200', '2200']), before), { 1400: 10000, 2100: -6000, 1200: -4000, 2200: 0 });
  const open = await suppliers.payablesOutstanding(U.accountant);
  const row = open.items.find((x) => x.kind === 'purchase' && x.id === Number(p.id));
  assert.strictEqual(row && row.remaining, 6000, `the purchase still owes ${row && row.remaining}`);
});

test('S05b [F-AP-02] an exempt (0% VAT) drug bought without a line vatRate gets 14% VAT added to the payable', async () => {
  const drug = await mkDrug(0);
  const before = await glSnapshot(['2100', '2200']);
  const p = await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SINV'), items: [{ itemId: drug.id, quantity: 10, unitCost: '100', lotNumber: uniq('L') }] }, U.admin);
  assert.strictEqual(p.vatAmount, 0, `exempt item charged VAT ${p.vatAmount}`);
  assert.deepStrictEqual(delta(await glSnapshot(['2100', '2200']), before), { 2100: -1000, 2200: 0 });
});

test('S05c [F-AP-03] the same supplier invoice number can be posted twice', async () => {
  const drug = await mkDrug(0);
  const { id: supplierId } = await pharmacy.upsertSupplier({ code: uniq('PS'), name: uniq('مورد ') }, U.admin);
  const no = uniq('DUP');
  const line = () => ({ itemId: drug.id, quantity: 1, unitCost: '50', lotNumber: uniq('L'), vatRate: 0 });
  await pharmacy.createPurchase({ supplierId, supplierInvoiceNo: no, items: [line()] }, U.admin);
  let dup = true;
  try { await pharmacy.createPurchase({ supplierId, supplierInvoiceNo: no, items: [line()] }, U.admin); } catch { dup = false; }
  assert.strictEqual(dup, false, 'a duplicate supplier invoice must be refused');
});

test('S05d [F-INV-01] receiving stock outside a purchase (pharmacy receive) raises stock with no journal', async () => {
  const drug = await mkDrug(0);
  const before = await glSnapshot(['1400']);
  await pharmacy.receiveStock({ sku: drug.sku, quantity: 100, lotNumber: uniq('L'), unitCost: '10' }, U.admin);
  const d = delta(await glSnapshot(['1400']), before);
  assert.strictEqual(d[1400], 1000, `stock worth 1,000 entered; inventory account moved ${d[1400]}`);
});

test('S05e [F-INV-02] procurement goods receipt raises stock with no journal and no payable', async () => {
  const drug = await mkDrug(0);
  const before = await glSnapshot(['1400', '2150', '2100']);
  const { rows: [sup] } = await pool.query(
    `INSERT INTO suppliers (code, trade_name, branch_id, status) VALUES ($1, $2, 1, 'active') RETURNING id`, [uniq('SUP'), uniq('مورد')]);
  const { rows: [po] } = await pool.query(
    `INSERT INTO purchase_orders (order_number, supplier_id, branch_id, status) VALUES ($1, $2, 1, 'approved') RETURNING id`, [uniq('PO'), sup.id]);
  const { rows: [poi] } = await pool.query(
    `INSERT INTO purchase_order_items (order_id, item_id, description, quantity, unit_cost) VALUES ($1, $2, 'بند', 50, 20) RETURNING id`, [po.id, drug.id]);
  await suppliers.receiveOrder({ orderId: po.id, items: [{ itemId: drug.id, orderItemId: poi.id, quantity: 50, unitCost: 20, lotNumber: uniq('L') }] }, U.admin);
  // Received, not yet invoiced: the stock is owed to the supplier in 2150 until the invoice moves it to 2100.
  const d = delta(await glSnapshot(['1400', '2150', '2100']), before);
  assert.deepStrictEqual(d, { 1400: 1000, 2150: -1000, 2100: 0 });
});

test('S05h [F-PROC-02] goods can be received against a cancelled order and above the ordered quantity', async () => {
  const drug = await mkDrug(0);
  const { rows: [sup] } = await pool.query(
    `INSERT INTO suppliers (code, trade_name, branch_id, status) VALUES ($1, $2, 1, 'active') RETURNING id`, [uniq('SUP'), uniq('مورد')]);
  const { rows: [po] } = await pool.query(
    `INSERT INTO purchase_orders (order_number, supplier_id, branch_id, status) VALUES ($1, $2, 1, 'cancelled') RETURNING id`, [uniq('PO'), sup.id]);
  const { rows: [poi] } = await pool.query(
    `INSERT INTO purchase_order_items (order_id, item_id, description, quantity, unit_cost) VALUES ($1, $2, 'بند', 5, 10) RETURNING id`, [po.id, drug.id]);
  let accepted = true;
  try {
    await suppliers.receiveOrder({ orderId: po.id, items: [{ itemId: drug.id, orderItemId: poi.id, quantity: 500, unitCost: 10, lotNumber: uniq('L') }] }, U.admin);
  } catch { accepted = false; }
  assert.strictEqual(accepted, false, 'receipt of 500 against a CANCELLED order for 5 was accepted');
});

test('S05i [F-PROC-01] a supplier invoice creates no payable, and its totals are taken from the client as sent', async () => {
  const { rows: [sup] } = await pool.query(
    `INSERT INTO suppliers (code, trade_name, branch_id, status) VALUES ($1, $2, 1, 'active') RETURNING id`, [uniq('SUP'), uniq('مورد')]);
  const before = await glSnapshot(['2100']);
  const inv = await suppliers.createInvoice({ supplierId: sup.id, invoiceNumber: uniq('SI'), subtotal: 100, vatAmount: 14, total: 9999 }, U.admin);
  const d = delta(await glSnapshot(['2100']), before);
  assert.strictEqual(inv.total, 114, `subtotal 100 + VAT 14 was stored as total ${inv.total}`);
  assert.strictEqual(d[2100], -114, `payable moved ${d[2100]}`);
});

test('S05f [F-INV-03] stock count adjustments change quantities but not the books, and leave lots out of step', async () => {
  const drug = await mkDrug(0);
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SINV'), items: [{ itemId: drug.id, quantity: 10, unitCost: '10', lotNumber: uniq('L'), vatRate: 0 }] }, U.admin);
  const before = await glSnapshot(['1400']);
  await pharmacy.createStockCount({ items: [{ itemId: drug.id, countedQty: 6 }] }, U.admin);
  const d = delta(await glSnapshot(['1400']), before);
  const { rows: [q] } = await pool.query(
    'SELECT i.quantity::numeric AS item, (SELECT SUM(quantity) FROM inventory_lots WHERE item_id = i.id)::numeric AS lots FROM inventory_items i WHERE i.id = $1', [drug.id]);
  assert.strictEqual(Number(q.item), Number(q.lots), `item qty ${q.item} vs lots ${q.lots}`);
  assert.strictEqual(d[1400], -40, `4 units x 10 lost; inventory account moved ${d[1400]}`);
});

test('S05g [F-PH-01] pharmacy cash sale paid in part: books and drawer take the full total as cash', async () => {
  const drug = await mkDrug(0);
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SINV'), items: [{ itemId: drug.id, quantity: 10, unitCost: '10', lotNumber: uniq('L'), vatRate: 0 }] }, U.admin);
  await pool.query("UPDATE shifts SET status = 'closed', closed_at = NOW() WHERE user_id = $1 AND status <> 'closed'", [U.pharmacist.id]);
  const shift = await cashier.openShift('0', U.pharmacist, { drawer: 'pharmacy', varianceReason: 'اختبار' });
  const before = await glSnapshot(['1100', '1300']);
  // Two correct outcomes: the part payment is refused, or it is booked as 40 cash + 60 receivable.
  let sale = null;
  try {
    sale = await pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 5 }], paymentMethod: 'cash', paidAmount: '40' }, U.pharmacist);
  } catch (err) {
    assert.strictEqual(err.statusCode, 400, err.message);
  }
  const d = delta(await glSnapshot(['1100', '1300']), before);
  const { rows: [{ expected }] } = await pool.query(cashier.EXPECTED_SQL, [shift.id]);
  if (!sale) {
    assert.strictEqual(d[1100] || 0, 0, `refused sale still moved cash by ${d[1100]}`);
    assert.strictEqual(Number(expected), 0, `refused sale still in the drawer: ${expected}`);
    return;
  }
  assert.strictEqual(Number(sale.total), 100);
  assert.strictEqual(d[1100], 40, `only 40 was received; cash account moved ${d[1100]}`);
  assert.strictEqual(d[1300], 60, `60 is owed by the customer; receivable moved ${d[1300]}`);
  assert.strictEqual(Number(expected), 40, `drawer expects ${expected}`);
});

// ------------------------------------------------------------------ scenario 6
test('S06 payroll of 100,000: accrual, withholdings, bank payment and liabilities agree', async () => {
  const month = 1; const year = 2031;
  await pool.query('UPDATE employees SET is_active = false WHERE branch_id = 1');
  for (const base of [40000, 35000, 25000]) {
    await hr.upsertEmployee({ fullName: uniq('موظف '), baseSalary: base, department: 'تدقيق', isInsured: true }, U.admin);
  }
  await fund('1200', 100000); // test money in the bank (F-CASH-02)
  const before = await glSnapshot(['5300', '5310', '2410', '2420', '2430', '1200']);
  const run = await hr.generatePayroll({ year, month, workingDays: 30 }, U.hr);
  assert.strictEqual(Number(run.totalGross), 100000);
  await hr.approvePayroll(run.id, U.admin);
  await hr.payPayroll(run.id, { method: 'bank' }, U.accountant);
  const d = delta(await glSnapshot(['5300', '5310', '2410', '2420', '2430', '1200']), before);
  const r = await hr.getPayrollRun(run.id, U.admin);
  const withheld = r.lines.reduce((s, l) => s + l.insuranceEmployee + l.incomeTax, 0);
  const employer = r.lines.reduce((s, l) => s + l.insuranceEmployer, 0);
  assert.strictEqual(d[5300], 100000);
  assert.strictEqual(d[2410], 0, 'net salaries fully paid');
  assert.strictEqual(Math.round(d[1200] * 100), -Math.round(Number(r.totalNet) * 100));
  assert.strictEqual(Math.round(-d[2420] * 100), Math.round(withheld * 100));
  assert.strictEqual(Math.round(d[5310] * 100), Math.round(employer * 100));
  assert.strictEqual(d[2430], -d[5310]);
});

test('S06b [F-HR-01] the payroll approver can be an IT administrator (hr:manage), not finance', async () => {
  assert.strictEqual(hasPermission(['it_admin'], 'hr:manage'), false, 'it_admin holds hr:manage, which generates AND approves payroll');
});

test('S06c [F-HR-02] withheld tax/insurance (2420) and employer insurance (2430) are remitted and the liabilities clear', async () => {
  const owed = { 2420: -Number(await gl('2420')), 2430: -Number(await gl('2430')) };
  assert.ok(owed[2420] > 0 && owed[2430] > 0, `S06 should have left withholdings to remit: ${JSON.stringify(owed)}`);
  await fund('1200', owed[2420] + owed[2430]);
  const before = await glSnapshot(['1200']);
  for (const code of ['2420', '2430']) {
    await hr.remitWithholdings({ accountCode: code, amount: owed[code].toFixed(2), method: 'bank', reference: uniq('REM') }, U.accountant);
  }
  assert.strictEqual(Number(await gl('2420')), 0);
  assert.strictEqual(Number(await gl('2430')), 0);
  assert.strictEqual(Math.round(delta(await glSnapshot(['1200']), before)[1200] * 100), -Math.round((owed[2420] + owed[2430]) * 100));
});

// ------------------------------------------------------------------ scenario 7
test('S07 transfer 5,000 from the drawer to the bank: total cash unchanged', async () => {
  const shift = await openTreasury(U.cashier, '0');
  const inv = await approvedInvoice(5000);
  await billing.pay(inv.id, { amount: '5000', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier);
  const before = await glSnapshot(['1100', '1110', '1200']);
  await cashbox.depositCash({ amount: '5000', destination: 'bank', slipNumber: uniq('SLIP') }, U.cashier);
  const d = delta(await glSnapshot(['1100', '1110', '1200']), before);
  assert.deepStrictEqual(d, { 1100: -5000, 1110: 0, 1200: 5000 });
  const { rows: [{ expected }] } = await pool.query(cashier.EXPECTED_SQL, [shift.id]);
  assert.strictEqual(Number(expected), 0);
});

test('S07b [F-CASH-01] the opening float of the first shift is cash the books never received', async () => {
  // Fresh drawer history on a separate branch so the first-float rule applies.
  const { rows: [b] } = await pool.query("INSERT INTO branches (code, name) VALUES ($1, 'فرع تدقيق') RETURNING id", [uniq('B').slice(0, 20)]);
  const user = { ...U.cashier2, branchId: b.id };
  await cashier.openShift('2000', user, { varianceReason: 'عهدة افتتاحية' });
  const { rows: [r] } = await pool.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::numeric AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.branch_id = $1 AND l.account_code = '1100'`, [b.id]);
  assert.strictEqual(Number(r.v), 2000, `drawer holds 2,000 but cash account shows ${r.v}`);
});

// ------------------------------------------------------------------ scenario 8
test('S08 a journal dated inside a closed month is refused (service and database)', async () => {
  await finance.closePeriod({ year: 2025, month: 3 }, U.accountant).catch(() => {});
  await assert.rejects(
    ledger.postJournal({ entryDate: '2025-03-15', description: 'تدقيق', lines: [{ accountCode: '5200', debit: '10' }, { accountCode: '1110', credit: '10' }] }, U.accountant),
    /مقفلة/);
  await assert.rejects(pool.query(
    `INSERT INTO journal_entries (entry_number, entry_date, branch_id) VALUES ($1, '2025-03-10', 1)`, [uniq('JVX')]), /مقفلة/);
});

test('S08b [F-GL-04] the same accountant can reopen a closed month, back-post and close it again', async () => {
  await finance.closePeriod({ year: 2025, month: 4 }, U.accountant).catch(() => {});
  let blocked = false;
  try { await finance.reopenPeriod({ year: 2025, month: 4, reason: 'تعديل' }, U.accountant); } catch { blocked = true; }
  assert.ok(blocked, 'reopening a closed period must need a second person (financial director)');
});

test('S08c [F-GL-05] posted journal lines can be edited and deleted in the database', async () => {
  const j = await ledger.postJournal({ entryDate: '2018-01-05', description: 'تدقيق ثبات', lines: [{ accountCode: '5200', debit: '10' }, { accountCode: '1110', credit: '10' }] }, U.accountant);
  let changed = true;
  try { await pool.query('UPDATE journal_lines SET debit = 999 WHERE entry_id = $1 AND debit > 0', [j.id]); } catch { changed = false; }
  let removed = true;
  try { await pool.query('DELETE FROM journal_entries WHERE id = $1', [j.id]); } catch { removed = false; }
  assert.ok(!changed && !removed, `posted entry editable=${changed} deletable=${removed} (payments and ledger_entries are append-only, the journal is not)`);
});

test('S08d [F-GL-06] an entry moved INTO a closed month by UPDATE is not stopped', async () => {
  await finance.closePeriod({ year: 2025, month: 5 }, U.accountant).catch(() => {});
  const j = await ledger.postJournal({ entryDate: '2018-01-06', description: 'تدقيق', lines: [{ accountCode: '5200', debit: '10' }, { accountCode: '1110', credit: '10' }] }, U.accountant);
  let moved = true;
  try { await pool.query("UPDATE journal_entries SET entry_date = '2025-05-20' WHERE id = $1", [j.id]); } catch { moved = false; }
  assert.strictEqual(moved, false);
});

// ------------------------------------------------------------------ scenario 9
test('S09 two simultaneous collections of the same invoice: only one goes through', async () => {
  await openTreasury();
  const inv = await approvedInvoice(700);
  await pool.query("UPDATE shifts SET status = 'closed', closed_at = NOW() WHERE user_id = $1 AND status <> 'closed'", [U.supervisor.id]);
  // second collector on the pharmacy drawer (the treasury runs one shift at a time)
  const sup = { ...U.supervisor, roles: ['cashier_supervisor', 'pharmacist'] };
  await cashier.openShift('0', sup, { drawer: 'pharmacy', varianceReason: 'اختبار' });
  const results = await Promise.allSettled([
    billing.pay(inv.id, { amount: '700', method: 'cash', bookReceiptNumber: uniq('BK') }, U.cashier),
    billing.pay(inv.id, { amount: '700', method: 'cash', bookReceiptNumber: uniq('BK') }, sup)
  ]);
  assert.strictEqual(results.filter((r) => r.status === 'fulfilled').length, 1);
  const { rows: [{ n }] } = await pool.query("SELECT COUNT(*)::int AS n FROM payments WHERE invoice_id = $1 AND kind = 'payment'", [inv.id]);
  assert.strictEqual(n, 1);
});

test('S09b [F-CTRL-05] the same paper receipt number can confirm two different collections', async () => {
  await openTreasury();
  const book = uniq('BK');
  const a = await approvedInvoice(10);
  const b = await approvedInvoice(10);
  await billing.pay(a.id, { amount: '10', method: 'cash', bookReceiptNumber: book }, U.cashier);
  let reused = true;
  try { await billing.pay(b.id, { amount: '10', method: 'cash', bookReceiptNumber: book }, U.cashier); } catch { reused = false; }
  assert.strictEqual(reused, false, 'a book receipt number must be used once');
});

// ------------------------------------------------------------------ scenario 10
test('S10 voiding an unpaid invoice reverses its accrual exactly once', async () => {
  const inv = await approvedInvoice(250);
  const before = await glSnapshot(['1300', '4100']);
  await cancelViaRequest(inv.id, 'خطأ');
  await assert.rejects(cancelViaRequest(inv.id, 'مرة ثانية'));
  assert.deepStrictEqual(delta(await glSnapshot(['1300', '4100']), before), { 1300: -250, 4100: 250 });
  const { rows: [{ n }] } = await pool.query("SELECT COUNT(*)::int AS n FROM journal_entries WHERE reference_type = 'invoice_void' AND reference_id = $1", [String(inv.id)]);
  assert.strictEqual(n, 1);
});

test('S10b [F-GL-07] a posted manual journal is reversed once by a linked entry', async () => {
  const before = await glSnapshot(['5200', '1110']);
  const original = await ledger.postJournal({ description: 'قيد خطأ', lines: [{ accountCode: '5200', debit: '75' }, { accountCode: '1110', credit: '75' }] }, U.accountant);
  const reversal = await ledger.reverseJournal(original.id, { reason: 'تدقيق' }, U.accountant);
  assert.strictEqual(String(reversal.reversalOf), String(original.id));
  assert.deepStrictEqual(delta(await glSnapshot(['5200', '1110']), before), { 5200: 0, 1110: 0 });
  await assert.rejects(ledger.reverseJournal(original.id, { reason: 'مرة ثانية' }, U.accountant), /معكوس/);
});

// ------------------------------------------------------------------ general ledger integrity
test('S11 [F-GL-01] a manual journal to a header (non-postable) account is accepted and drops out of the trial balance', async () => {
  let accepted = true;
  try {
    await ledger.postJournal({ entryDate: '2018-02-01', description: 'تدقيق حساب تجميعي', lines: [{ accountCode: '1000', debit: '77' }, { accountCode: '4300', credit: '77' }] }, U.accountant);
  } catch { accepted = false; }
  const tb = await ledger.trialBalance({}, U.accountant);
  assert.ok(!accepted, 'posting to a header account must be refused');
  assert.ok(tb.balanced, `trial balance out of balance: ${tb.totalDebit} / ${tb.totalCredit}`);
});

test('S12 [F-GL-02] deactivating an account that holds a balance makes the trial balance disagree with the journal', async () => {
  await ledger.upsertAccount({ code: '5299', nameAr: 'حساب تدقيق', type: 'expense' }, U.accountant);
  await ledger.postJournal({ entryDate: '2018-02-02', description: 'تدقيق', lines: [{ accountCode: '5299', debit: '55' }, { accountCode: '1110', credit: '55' }] }, U.accountant);
  let refused = false;
  try { await ledger.upsertAccount({ code: '5299', nameAr: 'حساب تدقيق', type: 'expense', active: false }, U.accountant); } catch { refused = true; }
  const tb = await ledger.trialBalance({}, U.accountant);
  assert.ok(refused || tb.balanced, `trial balance after deactivation: ${tb.totalDebit} / ${tb.totalCredit}`);
});

test('S12b [F-GL-03] an account that has postings can change type (revenue -> liability)', async () => {
  await ledger.upsertAccount({ code: '4399', nameAr: 'إيراد تدقيق', type: 'revenue' }, U.accountant);
  await ledger.postJournal({ entryDate: '2018-02-03', description: 'تدقيق', lines: [{ accountCode: '1110', debit: '20' }, { accountCode: '4399', credit: '20' }] }, U.accountant);
  let refused = false;
  try { await ledger.upsertAccount({ code: '4399', nameAr: 'إيراد تدقيق', type: 'liability' }, U.accountant); } catch { refused = true; }
  assert.ok(refused, 'changing the type of an account with postings must be refused');
});

test('S13 [F-GL-08] a manual journal can claim to be a system document and block the real reversal', async () => {
  const inv = await approvedInvoice(330);
  // accountant forges the marker the void step checks for
  await ledger.postJournal({ entryDate: null, description: 'قيد يدوي', referenceType: 'invoice_void', referenceId: String(inv.id),
    lines: [{ accountCode: '5200', debit: '1' }, { accountCode: '1110', credit: '1' }] }, U.accountant).catch(() => {});
  const before = await glSnapshot(['4100']);
  await cancelViaRequest(inv.id, 'إلغاء');
  const d = delta(await glSnapshot(['4100']), before);
  assert.strictEqual(d[4100], 330, `voided invoice revenue reversed by ${d[4100]}`);
});

test('S14 balance sheet balances (assets = liabilities + equity) and trial balance balances on all test data', async () => {
  const bs = await finance.balanceSheet({ asOf: '2099-12-31' }, U.accountant);
  assert.ok(bs.balanced, `A ${bs.totalAssets} vs L+E ${bs.totalLiabilities + bs.totalEquity}`);
});

test('S15 [F-REC-01] GL cash (1100) reconciles to the drawers computed from cash documents', async () => {
  const { rows: [{ branch_cash: drawers }] } = await pool.query(`SELECT (${cashier.BRANCH_CASH_SQL}) AS branch_cash`, [1]);
  const book = await gl('1100');
  assert.strictEqual(Number(book), Number(drawers), `GL 1100 = ${book}, drawers = ${drawers}`);
});

test('S16 [F-REC-02] GL inventory (1400) reconciles to stock on hand at cost', async () => {
  const { rows: [{ v }] } = await pool.query(
    `SELECT COALESCE(SUM(l.quantity * l.unit_cost), 0)::numeric(14,2) AS v FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id WHERE i.branch_id = 1`);
  const book = await gl('1400');
  assert.strictEqual(Number(book), Number(v), `GL 1400 = ${book}, stock at cost = ${v}`);
});

test('S17 [F-REC-03] patient receivable (1300) reconciles to open invoices (patient + company shares)', async () => {
  // From the documents: what patients still owe (their share less credit notes and payments), plus
  // company shares not yet settled by a paid claim, plus pharmacy credit sales.
  const { rows: [{ v }] } = await pool.query(
    `SELECT COALESCE(SUM(
              COALESCE(i.patient_share, i.total) - i.credited_amount - i.paid_amount
              + CASE WHEN EXISTS (SELECT 1 FROM insurance_claim_items ci JOIN insurance_claims c ON c.id = ci.claim_id
                                   WHERE ci.invoice_id = i.id AND c.status = 'paid')
                     THEN 0 ELSE COALESCE(i.company_share, 0) END), 0)::numeric(14,2) AS v
       FROM invoices i
      WHERE i.branch_id = 1 AND i.status <> 'voided'
        AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.reference_type = 'invoice_issue' AND je.reference_id = i.id::text)`);
  const pharmacyCredit = await pool.query(
    `SELECT COALESCE(SUM(total - paid_amount),0)::numeric AS v FROM pharmacy_sales WHERE branch_id = 1 AND payment_method = 'credit' AND status = 'completed'`);
  const expected = Number(v) + Number(pharmacyCredit.rows[0].v);
  const book = await gl('1300');
  assert.strictEqual(Math.round(book * 100), Math.round(expected * 100), `GL 1300 = ${book}, documents = ${expected}`);
});

// ------------------------------------------------------------------ controls
test('S18 [F-SOD-01] the internal auditor can collect cash from patients', async () => {
  assert.strictEqual(hasPermission(['internal_auditor'], 'invoice:pay'), false);
});

test('S18b [F-SOD-02] the accountant can both collect cash and post manual journals / approve expenses', async () => {
  const r = ['accountant'];
  const conflict = hasPermission(r, 'invoice:pay') && hasPermission(r, 'accounting:manage');
  assert.strictEqual(conflict, false);
});

test('S18c [F-SOD-03] the pharmacist can post purchases (payables), stock counts and write-offs with no approval', async () => {
  const r = ['pharmacist'];
  assert.strictEqual(hasPermission(r, 'inventory:manage') && hasPermission(r, 'shift:open'), false,
    'the seller who holds the pharmacy cash can also adjust stock and post purchases');
});

test('S19 [F-TZ-01] the database session works in Cairo time, as the business day does', async () => {
  const { rows: [{ TimeZone: tz }] } = await pool.query('SHOW timezone');
  assert.match(tz, /Cairo/, `CURRENT_DATE / EXTRACT(MONTH ...) run in ${tz}: entries posted 00:00-02:00 Cairo land on the previous day`);
});
