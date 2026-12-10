/**
 * Pharmacy credit sales can be collected (finding F-PH-03 of the forensic audit): a collection
 * reduces receivables, cash lands in the collector's pharmacy drawer, and nothing above what is
 * owed is taken. A credit sale collected in part is not voided whole.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const pharmacy = require('../src/modules/pharmacy/pharmacy.service');
const cashier = require('../src/modules/cashier/cashier.service');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`.toUpperCase();
const U = {};
let pool;
let shiftId;

async function mkUser(key, roles) {
  const u = await auth.createUser({ username: uniq(`pc_${key}_`).toLowerCase(), password: 'Pharmacy-credit-2026!', fullName: `PC ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `PC ${key}` };
}
async function gl(code) {
  const { rows: [r] } = await pool.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::numeric(14,2)::text AS v
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.branch_id = 1 AND e.status = 'posted' AND l.account_code = $1`, [code]);
  return Number(r.v);
}
async function rejects(fn, status) {
  await assert.rejects(fn, (e) => { assert.equal(e.statusCode, status, `${e.statusCode} ${e.message}`); return true; });
}
async function creditSale(total) {
  const drug = await pharmacy.upsertDrug({ sku: uniq('PCD'), name: uniq('دواء '), unitCost: 1, sellPrice: total, vatRate: 0 }, U.admin);
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 1, unitCost: '1', lotNumber: uniq('L'), vatRate: 0 }] }, U.admin);
  return pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 1 }], paymentMethod: 'credit', customerName: 'عميل آجل' }, U.seller);
}

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('admin', ['super_admin']);
  await mkUser('seller', ['pharmacist']);
  await mkUser('collector', ['pharmacist']);
  const shift = await cashier.openShift('0', U.collector, { drawer: 'pharmacy', varianceReason: 'اختبار' });
  shiftId = shift.id;
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('a credit sale is collected in parts, in cash and by card, never above what is owed', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const sale = await creditSale(300);
  const open = await pharmacy.listCreditSales({ q: sale.invoiceNumber }, U.collector);
  assert.equal(open.items.find((x) => x.id === Number(sale.id)).remaining, 300);

  const { rows: [{ expected: drawerBefore }] } = await pool.query(cashier.EXPECTED_SQL, [shiftId]);
  const before = { ar: await gl('1300'), cash: await gl('1100'), bank: await gl('1200') };
  const first = await pharmacy.collectCreditSale(sale.id, { amount: '100', method: 'cash' }, U.collector);
  assert.equal(first.remaining, 200);
  const second = await pharmacy.collectCreditSale(sale.id, { amount: '50', method: 'card' }, U.collector);
  assert.equal(second.remaining, 150);
  assert.equal(Math.round((await gl('1300') - before.ar) * 100), -15000);
  assert.equal(Math.round((await gl('1100') - before.cash) * 100), 10000);
  assert.equal(Math.round((await gl('1200') - before.bank) * 100), 5000);
  // The cash is in the collector's drawer.
  const { rows: [{ expected: drawerAfter }] } = await pool.query(cashier.EXPECTED_SQL, [shiftId]);
  assert.equal(Math.round((Number(drawerAfter) - Number(drawerBefore)) * 100), 10000);

  await rejects(() => pharmacy.collectCreditSale(sale.id, { amount: '150.01', method: 'card' }, U.collector), 409);
  await rejects(() => pharmacy.collectCreditSale(sale.id, { amount: '0', method: 'card' }, U.collector), 400);
  // Collected in part, the sale is no longer voided whole.
  await rejects(() => pharmacy.voidSale(sale.id, 'خطأ', U.collector), 409);
  await pharmacy.collectCreditSale(sale.id, { amount: '150', method: 'transfer' }, U.collector);
  const after = await pharmacy.listCreditSales({ q: sale.invoiceNumber }, U.collector);
  assert.equal(after.items.some((x) => x.id === Number(sale.id)), false);
});

test('cash is collected only into an open pharmacy drawer, and only on credit sales', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const sale = await creditSale(80);
  // The seller has no pharmacy shift open.
  await rejects(() => pharmacy.collectCreditSale(sale.id, { amount: '10', method: 'cash' }, U.seller), 409);
  const drug = await pharmacy.upsertDrug({ sku: uniq('PCD'), name: uniq('دواء '), unitCost: 1, sellPrice: 10, vatRate: 0 }, U.admin);
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 1, unitCost: '1', lotNumber: uniq('L'), vatRate: 0 }] }, U.admin);
  const cashSale = await pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 1 }], paymentMethod: 'card' }, U.seller);
  await rejects(() => pharmacy.collectCreditSale(cashSale.id, { amount: '1', method: 'card' }, U.collector), 409);
});

test('a cash collection keeps GL cash and the drawers in step', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const gap = async () => {
    const { rows: [{ branch_cash: drawers }] } = await pool.query(`SELECT (${cashier.BRANCH_CASH_SQL}) AS branch_cash`, [1]);
    return Math.round((await gl('1100') - Number(drawers)) * 100);
  };
  const sale = await creditSale(120);
  const before = await gap();
  await pharmacy.collectCreditSale(sale.id, { amount: '120', method: 'cash' }, U.collector);
  assert.equal(await gap(), before, 'a collection moved GL cash and the drawers by different amounts');
});
