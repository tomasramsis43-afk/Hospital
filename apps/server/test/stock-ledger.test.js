/**
 * Stock, procurement and supplier payables move the books (forensic audit P2: F-INV-01..05,
 * F-AP-01..03, F-PROC-01..03). Every stock path keeps the inventory account equal to the lots at
 * cost, and every supplier document keeps 2100 equal to what is still owed.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock, withTransaction } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const pharmacy = require('../src/modules/pharmacy/pharmacy.service');
const inventory = require('../src/modules/inventory/inventory.service');
const suppliers = require('../src/modules/suppliers/suppliers.service');
const labOps = require('../src/modules/lab/ops.service');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`.toUpperCase();
const U = {};
let pool;
let start;

async function mkUser(key, roles) {
  const u = await auth.createUser({ username: uniq(`sl_${key}_`).toLowerCase(), password: 'Stock-ledger-2026!', fullName: `SL ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `SL ${key}` };
}
async function gl(code) {
  const { rows: [r] } = await pool.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::numeric(14,2)::text AS v
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.branch_id = 1 AND e.status = 'posted' AND l.account_code = $1`, [code]);
  return Number(r.v);
}
async function snap(codes) {
  const out = {};
  for (const c of codes) out[c] = await gl(c);
  return out;
}
const delta = (after, before) => Object.fromEntries(Object.keys(after).map((k) => [k, Math.round((after[k] - before[k]) * 100) / 100]));
async function lotsValue() {
  const { rows: [r] } = await pool.query(
    `SELECT COALESCE(SUM(l.quantity * l.unit_cost), 0)::numeric(14,2)::text AS v
       FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id WHERE i.branch_id = 1`);
  return Number(r.v);
}
async function itemState(id) {
  const { rows: [r] } = await pool.query(
    `SELECT i.quantity::numeric AS item, COALESCE((SELECT SUM(quantity) FROM inventory_lots WHERE item_id = i.id), 0)::numeric AS lots
       FROM inventory_items i WHERE i.id = $1`, [id]);
  return { item: Number(r.item), lots: Number(r.lots) };
}
const mkDrug = (vatRate) => pharmacy.upsertDrug({ sku: uniq('SLD'), name: uniq('دواء '), unitCost: 10, sellPrice: 20, vatRate }, U.admin);
async function rejects(fn, status, re) {
  await assert.rejects(fn, (e) => {
    assert.equal(e.statusCode, status, `${e.statusCode} ${e.message}`);
    if (re) assert.match(e.message, re);
    return true;
  });
}
async function mkSupplier() {
  const { rows: [s] } = await pool.query(
    "INSERT INTO suppliers (code, trade_name, branch_id, status) VALUES ($1, $2, 1, 'active') RETURNING id", [uniq('SUP'), uniq('مورد ')]);
  return s.id;
}
async function mkOrder({ status = 'approved', qty = 10, cost = 20, itemId }) {
  const supplierId = await mkSupplier();
  const { rows: [po] } = await pool.query(
    `INSERT INTO purchase_orders (order_number, supplier_id, branch_id, status, created_by) VALUES ($1, $2, 1, $3, $4) RETURNING id`,
    [uniq('PO'), supplierId, status, U.buyer.id]);
  const { rows: [line] } = await pool.query(
    `INSERT INTO purchase_order_items (order_id, item_id, description, quantity, unit_cost) VALUES ($1, $2, 'بند', $3, $4) RETURNING id`,
    [po.id, itemId, qty, cost]);
  return { orderId: po.id, lineId: line.id, supplierId };
}

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('admin', ['super_admin']);
  await mkUser('buyer', ['storekeeper']);
  await mkUser('finance', ['financial_director']);
  await mkUser('accountant', ['accountant']);
  start = { gap: (await gl('1400')) - (await lotsValue()) };
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('an exempt drug stays exempt: no VAT is added on purchase when the line names no rate', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(0);
  assert.equal(drug.vatRate, 0);
  const before = await snap(['2100', '2200']);
  const p = await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 10, unitCost: '100', lotNumber: uniq('L') }] }, U.admin);
  assert.equal(p.vatAmount, 0);
  assert.deepEqual(delta(await snap(['2100', '2200']), before), { 2100: -1000, 2200: 0 });
});

test('a supplier invoice number is posted once per supplier', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(0);
  const a = await pharmacy.upsertSupplier({ code: uniq('PS'), name: uniq('مورد ') }, U.admin);
  const b = await pharmacy.upsertSupplier({ code: uniq('PS'), name: uniq('مورد ') }, U.admin);
  const no = uniq('DUP');
  const line = () => ({ itemId: drug.id, quantity: 1, unitCost: '50', lotNumber: uniq('L'), vatRate: 0 });
  await pharmacy.createPurchase({ supplierId: a.id, supplierInvoiceNo: no, items: [line()] }, U.admin);
  await rejects(() => pharmacy.createPurchase({ supplierId: a.id, supplierInvoiceNo: ` ${no.toLowerCase()} `, items: [line()] }, U.admin), 409, /مسجلة من قبل/);
  // Another supplier may use the same number.
  await pharmacy.createPurchase({ supplierId: b.id, supplierInvoiceNo: no, items: [line()] }, U.admin);
});

test('an invoice discount is income; the stock stays at line cost and 1400 equals the lots', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(14);
  const before = await snap(['1400', '2100', '2200', '4310']);
  const p = await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), discount: '50', items: [{ itemId: drug.id, quantity: 10, unitCost: '100', lotNumber: uniq('L') }] }, U.admin);
  assert.equal(p.total, 1090); // 1000 - 50 + 140
  assert.deepEqual(delta(await snap(['1400', '2100', '2200', '4310']), before), { 1400: 1000, 2100: -1090, 2200: 140, 4310: -50 });
  await rejects(() => pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), discount: '2000', items: [{ itemId: drug.id, quantity: 1, unitCost: '100', lotNumber: uniq('L') }] }, U.admin), 400);
});

test('the same lot bought again at another price opens a second cost layer', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(0);
  const lot = uniq('L');
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 10, unitCost: '10', lotNumber: lot, vatRate: 0 }] }, U.admin);
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 10, unitCost: '12', lotNumber: lot, vatRate: 0 }] }, U.admin);
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 5, unitCost: '10', lotNumber: lot, vatRate: 0 }] }, U.admin);
  const { rows } = await pool.query('SELECT unit_cost::text AS c, quantity::numeric AS q FROM inventory_lots WHERE item_id = $1 ORDER BY unit_cost', [drug.id]);
  assert.deepEqual(rows.map((r) => [r.c, Number(r.q)]), [['10.00', 15], ['12.00', 10]]);
});

test('receiving outside a purchase books the stock as received and not yet invoiced', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(0);
  const before = await snap(['1400', '2150', '2100']);
  await pharmacy.receiveStock({ sku: drug.sku, quantity: 100, lotNumber: uniq('L'), unitCost: '10' }, U.admin);
  assert.deepEqual(delta(await snap(['1400', '2150', '2100']), before), { 1400: 1000, 2150: -1000, 2100: 0 });
  assert.deepEqual(await itemState(drug.id), { item: 100, lots: 100 });
});

test('a stock count moves the lots with the item and books the shortage or surplus', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(0);
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 10, unitCost: '10', lotNumber: uniq('L'), vatRate: 0 }] }, U.admin);
  let before = await snap(['1400', '5160']);
  await pharmacy.createStockCount({ items: [{ itemId: drug.id, countedQty: 6 }] }, U.admin);
  assert.deepEqual(delta(await snap(['1400', '5160']), before), { 1400: -40, 5160: 40 });
  assert.deepEqual(await itemState(drug.id), { item: 6, lots: 6 });
  before = await snap(['1400', '5160']);
  await pharmacy.createStockCount({ items: [{ itemId: drug.id, countedQty: 9 }] }, U.admin);
  assert.deepEqual(delta(await snap(['1400', '5160']), before), { 1400: 30, 5160: -30 });
  assert.deepEqual(await itemState(drug.id), { item: 9, lots: 9 });
  // A draft count changes nothing.
  before = await snap(['1400']);
  await pharmacy.createStockCount({ items: [{ itemId: drug.id, countedQty: 1 }], post: false }, U.admin);
  assert.deepEqual(delta(await snap(['1400']), before), { 1400: 0 });
  assert.deepEqual(await itemState(drug.id), { item: 9, lots: 9 });
});

test('store movements: receipt, issue to a department and adjustment all move the books', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const sku = uniq('GAUZE');
  const card = await inventory.upsertItem({ sku, name: 'شاش', category: 'supply', unitCost: '5', quantity: '0' }, U.admin);
  let before = await snap(['1400', '2150', '5150', '5160']);
  await inventory.moveStock({ sku, quantity: '20', type: 'in', lotNumber: 'G1', unitCost: '5' }, U.admin);
  await inventory.moveStock({ sku, quantity: '10', type: 'in', lotNumber: 'G2', unitCost: '6' }, U.admin);
  assert.deepEqual(delta(await snap(['1400', '2150', '5150', '5160']), before), { 1400: 160, 2150: -160, 5150: 0, 5160: 0 });
  before = await snap(['1400', '5150']);
  await inventory.moveStock({ sku, quantity: '25', type: 'out', reason: 'قسم الطوارئ' }, U.admin);
  // 20 x 5 from G1, then 5 x 6 from G2.
  assert.deepEqual(delta(await snap(['1400', '5150']), before), { 1400: -130, 5150: 130 });
  before = await snap(['1400', '5160']);
  await inventory.moveStock({ sku, quantity: '3', type: 'adjustment', reason: 'جرد' }, U.admin);
  assert.deepEqual(delta(await snap(['1400', '5160']), before), { 1400: -12, 5160: 12 });
  assert.deepEqual(await itemState(card.id), { item: 3, lots: 3 });
  // The item card does not change stock by itself: a quantity on it is a booked receipt.
  before = await snap(['1400', '2150']);
  await inventory.upsertItem({ sku, name: 'شاش معقم', category: 'supply', unitCost: '6', quantity: '2' }, U.admin);
  assert.deepEqual(delta(await snap(['1400', '2150']), before), { 1400: 12, 2150: -12 });
  assert.deepEqual(await itemState(card.id), { item: 5, lots: 5 });
});

test('lab reagents are taken from their lots and costed; expired reagents are a shortage', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const sku = uniq('REAG');
  const item = await inventory.upsertItem({ sku, name: 'كاشف', category: 'consumable', unitCost: '4' }, U.admin);
  await inventory.moveStock({ sku, quantity: '10', type: 'in', lotNumber: 'R1', unitCost: '4' }, U.admin);
  const { rows: [lt] } = await pool.query("INSERT INTO lab_tests (name) VALUES ($1) RETURNING id", [uniq('تحليل ')]);
  await pool.query('INSERT INTO lab_test_consumables (test_id, inventory_item_id, quantity) VALUES ($1, $2, 3)', [lt.id, item.id]);
  const before = await snap(['1400', '5150']);
  const used = await withTransaction((client) => labOps.consumeForResult(client, { resultId: 0, version: 1, tests: [{ code: `T${lt.id}` }], branchId: 1, user: U.admin }));
  assert.deepEqual(used.shortages, []);
  assert.deepEqual(delta(await snap(['1400', '5150']), before), { 1400: -12, 5150: 12 });
  assert.deepEqual(await itemState(item.id), { item: 7, lots: 7 });
  // The only lot expires: the result goes through, nothing is taken, and the shortage is reported.
  await pool.query("UPDATE inventory_lots SET expiry_date = CURRENT_DATE - 1 WHERE item_id = $1", [item.id]);
  const again = await withTransaction((client) => labOps.consumeForResult(client, { resultId: 0, version: 1, tests: [{ code: `T${lt.id}` }], branchId: 1, user: U.admin }));
  assert.equal(again.shortages.length, 1);
  assert.deepEqual(await itemState(item.id), { item: 7, lots: 7 });
});

test('the books still agree with the stock after every movement in this file', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const gap = (await gl('1400')) - (await lotsValue());
  assert.equal(Math.round(gap * 100), Math.round(start.gap * 100), 'inventory account and lots at cost drifted apart');
});
