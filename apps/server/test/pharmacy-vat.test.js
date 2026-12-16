/**
 * Output VAT on pharmacy sales (finding F-PH-02). The shelf price includes VAT: the patient pays the
 * same total as before, and the sale journal splits it into revenue (4200) and VAT owed (2200) from
 * each item's own rate. Exempt medicines (rate 0) give no VAT. A void reverses the VAT, and the tax
 * report shows the VAT the sales posted, not a 14/114 estimate on the total.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const pharmacy = require('../src/modules/pharmacy/pharmacy.service');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`.toUpperCase();
const U = {};
let pool;

async function mkUser(key, roles) {
  const u = await auth.createUser({ username: uniq(`pv_${key}_`).toLowerCase(), password: 'Pharmacy-vat-2026!', fullName: `PV ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `PV ${key}` };
}
async function stockedDrug(sellPrice, vatRate) {
  const drug = await pharmacy.upsertDrug({ sku: uniq('PVD'), name: uniq('صنف '), unitCost: 1, sellPrice, vatRate }, U.admin);
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 20, unitCost: '1', lotNumber: uniq('L'), vatRate: 0 }] }, U.admin);
  return drug;
}
/** Net credit on an account from the journals of one pharmacy sale (sale and void). */
async function saleNet(saleId, code) {
  const { rows: [r] } = await pool.query(
    `SELECT COALESCE(SUM(l.credit - l.debit), 0)::numeric(14,2)::text AS v
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.reference_type IN ('pharmacy_sale', 'pharmacy_sale_void') AND e.reference_id = $1 AND l.account_code = $2`,
    [String(saleId), code]);
  return Number(r.v);
}

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('admin', ['super_admin']);
  await mkUser('seller', ['pharmacist']);
  await mkUser('voider', ['pharmacist']);
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('an exempt medicine posts no VAT and the whole total is revenue', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await stockedDrug(50, 0);
  const sale = await pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 2 }], paymentMethod: 'card' }, U.seller);
  assert.equal(sale.total, 100);
  assert.equal(sale.vatAmount, 0);
  assert.equal(await saleNet(sale.id, '2200'), 0);
  assert.equal(await saleNet(sale.id, '4200'), 100);
});

test('a taxable item keeps the price the patient pays and posts the VAT inside it to 2200', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const taxable = await stockedDrug(114, 14);
  const exempt = await stockedDrug(100, 0);
  const sale = await pharmacy.createSale({ items: [{ itemId: taxable.id, quantity: 1 }, { itemId: exempt.id, quantity: 1 }], paymentMethod: 'card' }, U.seller);
  assert.equal(sale.total, 214, 'the patient pays the shelf prices, nothing added');
  assert.equal(sale.vatAmount, 14);
  assert.equal(sale.items.find((i) => Number(i.itemId) === Number(taxable.id)).vatAmount, 14);
  assert.equal(sale.items.find((i) => Number(i.itemId) === Number(exempt.id)).vatAmount, 0);
  assert.equal(await saleNet(sale.id, '2200'), 14);
  assert.equal(await saleNet(sale.id, '4200'), 200);
  assert.equal(await saleNet(sale.id, '1200'), -214);

  // Voiding reverses revenue and VAT to zero.
  await pharmacy.voidSale(sale.id, 'خطأ', U.voider);
  for (const code of ['2200', '4200', '1200']) assert.equal(await saleNet(sale.id, code), 0, `void leaves ${code} at zero`);
});

test('a sale discount reduces the VAT base in proportion to each line', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const taxable = await stockedDrug(114, 14);
  const exempt = await stockedDrug(114, 0);
  // Subtotal 228, discount 22.80 (10%): the taxable line is 102.60 after its share, VAT 102.60 x 14/114 = 12.60.
  const sale = await pharmacy.createSale({
    items: [{ itemId: taxable.id, quantity: 1 }, { itemId: exempt.id, quantity: 1 }], discount: '22.80', discountReason: 'اختبار',
    paymentMethod: 'card'
  }, U.admin);
  assert.equal(sale.total, 205.2);
  assert.equal(sale.vatAmount, 12.6);
  assert.equal(await saleNet(sale.id, '2200'), 12.6);
  assert.equal(await saleNet(sale.id, '4200'), 192.6);
});

test('the tax report shows the VAT the sales posted, not 14/114 of their total', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const before = await pharmacy.taxReport({}, U.admin);
  const exempt = await stockedDrug(1140, 0);
  await pharmacy.createSale({ items: [{ itemId: exempt.id, quantity: 1 }], paymentMethod: 'card' }, U.seller);
  const after = await pharmacy.taxReport({}, U.admin);
  assert.equal(Math.round((after.sales.total - before.sales.total) * 100), 114000);
  assert.equal(Math.round((after.sales.vat - before.sales.vat) * 100), 0, 'an exempt sale adds no output VAT');
  const { rows: [{ v }] } = await pool.query(
    `SELECT COALESCE(SUM(vat_amount), 0)::numeric(14,2)::text AS v FROM pharmacy_sales
      WHERE branch_id = 1 AND status = 'completed' AND tax_report_included
        AND created_at::date BETWEEN $1::date AND $2::date`, [after.from, after.to]);
  assert.equal(after.sales.vat, Number(v));
});
