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
const { fund } = require('./helpers/funds');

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
  // VAT is on the value after the discount: (1000 - 50) × 14% = 133.
  assert.equal(p.vatAmount, 133);
  assert.equal(p.total, 1083); // 1000 - 50 + 133
  assert.deepEqual(delta(await snap(['1400', '2100', '2200', '4310']), before), { 1400: 1000, 2100: -1083, 2200: 133, 4310: -50 });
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

test('the invoice discount is spread over the lines before their VAT', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const taxed = await mkDrug(14);
  const exempt = await mkDrug(0);
  const p = await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), discount: '100', items: [
    { itemId: taxed.id, quantity: 10, unitCost: '50', lotNumber: uniq('L') },
    { itemId: exempt.id, quantity: 10, unitCost: '50', lotNumber: uniq('L') }
  ] }, U.admin);
  // Each line takes 50 of the discount; only the taxed line pays VAT: (500 - 50) × 14% = 63.
  assert.equal(p.vatAmount, 63);
  assert.equal(p.total, 963);
  const { rows } = await pool.query('SELECT line_vat::numeric AS v FROM pharmacy_purchase_items WHERE purchase_id = $1 ORDER BY id', [p.id]);
  assert.deepEqual(rows.map((r) => Number(r.v)), [63, 0]);
});

test('an invoice on a pharmacy receipt clears 2150 and does not add the goods again', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(0);
  const lot = uniq('L');
  await pharmacy.receiveStock({ sku: drug.sku, quantity: 20, lotNumber: lot, unitCost: '10' }, U.admin);
  const before = await snap(['1400', '2150', '2100']);
  // Without saying which it is, the invoice for a lot with an open receipt is refused.
  await rejects(() => pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 20, unitCost: '10', lotNumber: lot }] }, U.admin), 409, /اتورّد قبل كده/);
  // It must cover the whole receipt.
  await rejects(() => pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 5, unitCost: '10', lotNumber: lot, againstReceipt: true }] }, U.admin), 400);
  const p = await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 20, unitCost: '10', lotNumber: lot.toLowerCase(), againstReceipt: true }] }, U.admin);
  assert.equal(p.matchNote, null);
  assert.deepEqual(delta(await snap(['1400', '2150', '2100']), before), { 1400: 0, 2150: 200, 2100: -200 });
  assert.deepEqual(await itemState(drug.id), { item: 20, lots: 20 });
  // The receipt is invoiced once.
  await rejects(() => pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 20, unitCost: '10', lotNumber: lot, againstReceipt: true }] }, U.admin), 400, /مفيش توريد مفتوح/);
  // A later delivery of the same lot with its own invoice is new stock.
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 5, unitCost: '10', lotNumber: lot }] }, U.admin);
  assert.deepEqual(await itemState(drug.id), { item: 25, lots: 25 });
});

test('an invoice on a receipt can carry more of the lot, a new delivery, or another price', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(0);
  const lot = uniq('L');
  await pharmacy.receiveStock({ sku: drug.sku, quantity: 10, lotNumber: lot, unitCost: '10' }, U.admin);
  let before = await snap(['1400', '2150', '2100']);
  // 10 already received + 5 more on the same invoice, at 11 instead of 10.
  const p = await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 15, unitCost: '11', lotNumber: lot, againstReceipt: true }] }, U.admin);
  assert.match(p.matchNote, /100/);
  assert.deepEqual(delta(await snap(['1400', '2150', '2100']), before), { 1400: 55, 2150: 110, 2100: -165 });
  assert.deepEqual(await itemState(drug.id), { item: 15, lots: 15 });
  // A separate delivery while a receipt is open is allowed when said so.
  const lot2 = uniq('L');
  await pharmacy.receiveStock({ sku: drug.sku, quantity: 4, lotNumber: lot2, unitCost: '10' }, U.admin);
  before = await snap(['1400', '2150']);
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 6, unitCost: '10', lotNumber: lot2, newStock: true }] }, U.admin);
  assert.deepEqual(delta(await snap(['1400', '2150']), before), { 1400: 60, 2150: 0 });
  assert.deepEqual(await itemState(drug.id), { item: 25, lots: 25 });
  const { rows: [a] } = await pool.query(
    "SELECT after_data FROM audit_log WHERE action = 'pharmacy.purchase' ORDER BY id DESC LIMIT 1");
  assert.equal(JSON.stringify(a.after_data).includes(lot2), true);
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

test('purchase orders follow their states and are not approved by whoever raised them', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(0);
  const { orderId } = await mkOrder({ status: 'pending_approval', itemId: drug.id });
  await rejects(() => suppliers.updateOrderStatus(orderId, 'approved', U.buyer), 403);
  await rejects(() => suppliers.updateOrderStatus(orderId, 'closed', U.finance), 409);
  await suppliers.updateOrderStatus(orderId, 'approved', U.finance);
  await suppliers.updateOrderStatus(orderId, 'cancelled', U.finance);
  await rejects(() => suppliers.updateOrderStatus(orderId, 'approved', U.finance), 409);
});

test('goods are received only on an approved order, for its lines, within what is open', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(0);
  const other = await mkDrug(0);
  const cancelled = await mkOrder({ status: 'cancelled', qty: 5, itemId: drug.id });
  await rejects(() => suppliers.receiveOrder({ orderId: cancelled.orderId, items: [{ orderItemId: cancelled.lineId, quantity: 1, lotNumber: 'X' }] }, U.buyer), 409);
  const o = await mkOrder({ qty: 10, cost: 20, itemId: drug.id });
  const foreign = await mkOrder({ qty: 10, itemId: drug.id });
  await rejects(() => suppliers.receiveOrder({ orderId: o.orderId, items: [{ orderItemId: foreign.lineId, quantity: 1, lotNumber: 'X' }] }, U.buyer), 400);
  await rejects(() => suppliers.receiveOrder({ orderId: o.orderId, items: [{ orderItemId: o.lineId, itemId: other.id, quantity: 1, lotNumber: 'X' }] }, U.buyer), 400);
  await rejects(() => suppliers.receiveOrder({ orderId: o.orderId, items: [{ orderItemId: o.lineId, quantity: 11, lotNumber: 'X' }] }, U.buyer), 409);
  // The order price is used, whatever cost the client sends.
  const before = await snap(['1400', '2150']);
  const r = await suppliers.receiveOrder({ orderId: o.orderId, items: [{ orderItemId: o.lineId, quantity: 6, unitCost: 1, lotNumber: uniq('L') }] }, U.buyer);
  assert.equal(r.value, 120);
  assert.deepEqual(delta(await snap(['1400', '2150']), before), { 1400: 120, 2150: -120 });
  await rejects(() => suppliers.receiveOrder({ orderId: o.orderId, items: [{ orderItemId: o.lineId, quantity: 5, lotNumber: 'X' }] }, U.buyer), 409);
  const { rows: [st] } = await pool.query('SELECT status FROM purchase_orders WHERE id = $1', [o.orderId]);
  assert.equal(st.status, 'partially_received');
  // The order detail the receiving screen reads: what is still open per line, and the receipt with its value.
  const detail = await suppliers.getOrder(o.orderId, U.buyer);
  assert.equal(detail.status, 'partially_received');
  assert.deepEqual(detail.items.map((x) => [x.id, x.quantity, x.receivedQuantity, x.open]), [[Number(o.lineId), 10, 6, 4]]);
  assert.deepEqual(detail.receipts.map((x) => [x.receiptNumber, x.value, x.invoiceNumber]), [[r.receiptNumber, 120, null]]);
  await rejects(() => suppliers.getOrder(foreign.orderId, { ...U.buyer, branchId: 2 }), 404);
});

test('a supplier invoice is posted with server totals and matched to its receipt', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(0);
  const o = await mkOrder({ qty: 10, cost: 20, itemId: drug.id });
  const r = await suppliers.receiveOrder({ orderId: o.orderId, items: [{ orderItemId: o.lineId, quantity: 10, lotNumber: uniq('L') }] }, U.buyer);
  const before = await snap(['2150', '2100', '2200']);
  const inv = await suppliers.createInvoice({ supplierId: o.supplierId, orderId: o.orderId, receiptId: r.id, invoiceNumber: uniq('SI'), subtotal: 200, vatAmount: 28, total: 1 }, U.accountant);
  assert.equal(inv.total, 228);
  assert.equal(inv.status, 'matched');
  assert.deepEqual(delta(await snap(['2150', '2100', '2200']), before), { 2150: 200, 2100: -228, 2200: 28 });
  // The receipt cannot be billed twice, and an invoice that disagrees with its receipt is flagged.
  await rejects(() => suppliers.createInvoice({ supplierId: o.supplierId, receiptId: r.id, invoiceNumber: uniq('SI'), subtotal: 200 }, U.accountant), 409);
  const o2 = await mkOrder({ qty: 10, cost: 20, itemId: drug.id });
  const r2 = await suppliers.receiveOrder({ orderId: o2.orderId, items: [{ orderItemId: o2.lineId, quantity: 10, lotNumber: uniq('L') }] }, U.buyer);
  const ex = await suppliers.createInvoice({ supplierId: o2.supplierId, receiptId: r2.id, invoiceNumber: uniq('SI'), subtotal: 250 }, U.accountant);
  assert.equal(ex.status, 'exception');
  assert.match(ex.matchNote, /200\.00/);
  await rejects(() => suppliers.createInvoice({ supplierId: o.supplierId, receiptId: r2.id, invoiceNumber: uniq('SI'), subtotal: 200 }, U.accountant), 400);
  await rejects(() => suppliers.createInvoice({ supplierId: o.supplierId, invoiceNumber: uniq('SI'), subtotal: 100, discount: 150 }, U.accountant), 400);
});

test('two invoices entered at the same time for one receipt: only one bills it', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await mkDrug(0);
  const o = await mkOrder({ qty: 10, cost: 20, itemId: drug.id });
  const r = await suppliers.receiveOrder({ orderId: o.orderId, items: [{ orderItemId: o.lineId, quantity: 10, lotNumber: uniq('L') }] }, U.buyer);
  const results = await Promise.allSettled([1, 2, 3].map(() =>
    suppliers.createInvoice({ supplierId: o.supplierId, receiptId: r.id, invoiceNumber: uniq('SI'), subtotal: 200 }, U.accountant)));
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1);
  for (const x of results.filter((y) => y.status === 'rejected')) assert.equal(x.reason.statusCode, 409, x.reason.message);
  const { rows: [c] } = await pool.query("SELECT COUNT(*)::int AS n FROM supplier_invoices WHERE receipt_id = $1 AND status <> 'voided'", [r.id]);
  assert.equal(c.n, 1);
});

test('a supplier is paid only after someone else approves, never above what is owed', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const supplierId = await mkSupplier();
  const inv = await suppliers.createInvoice({ supplierId, invoiceNumber: uniq('SI'), subtotal: 1000, vatAmount: 140 }, U.accountant);
  await rejects(() => suppliers.requestPayment({ supplierId, invoiceId: inv.id, amount: '1200' }, U.accountant), 409);
  const first = await suppliers.requestPayment({ supplierId, invoiceId: inv.id, amount: '700', paymentMethod: 'transfer' }, U.accountant);
  // An open request counts against what may still be requested.
  await rejects(() => suppliers.requestPayment({ supplierId, invoiceId: inv.id, amount: '500' }, U.accountant), 409);
  await rejects(() => suppliers.payPayment(first.id, {}, U.finance), 409);
  await rejects(() => suppliers.approvePayment(first.id, U.accountant), 403);
  await suppliers.approvePayment(first.id, U.finance);
  await fund('1200', 700);
  await fund('1110', 440);
  let before = await snap(['2100', '1200', '1110']);
  const paid = await suppliers.payPayment(first.id, { reference: 'TRX-1' }, U.finance);
  assert.equal(paid.documentRemaining, 440);
  assert.deepEqual(delta(await snap(['2100', '1200', '1110']), before), { 2100: 700, 1200: -700, 1110: 0 });
  await rejects(() => suppliers.payPayment(first.id, {}, U.finance), 409);
  // The rest, in cash from the main safe.
  const second = await suppliers.requestPayment({ supplierId, invoiceId: inv.id, amount: '440', paymentMethod: 'cash' }, U.accountant);
  await suppliers.approvePayment(second.id, U.finance);
  before = await snap(['2100', '1110']);
  await suppliers.payPayment(second.id, {}, U.finance);
  assert.deepEqual(delta(await snap(['2100', '1110']), before), { 2100: 440, 1110: -440 });
  const { rows: [s] } = await pool.query('SELECT status, paid_amount::text AS paid FROM supplier_invoices WHERE id = $1', [inv.id]);
  assert.deepEqual(s, { status: 'paid', paid: '1140.00' });
  // An invoice from before invoices were posted cannot be paid: it was never in 2100.
  const { rows: [legacy] } = await pool.query(
    "INSERT INTO supplier_invoices (invoice_number, supplier_id, branch_id, status, subtotal, total) VALUES ($1, $2, 1, 'pending_match', 50, 50) RETURNING id", [uniq('OLD'), supplierId]);
  await rejects(() => suppliers.requestPayment({ supplierId, invoiceId: legacy.id, amount: '50' }, U.accountant), 409, /أعد إدخالها/);
});

test('the books still agree with the stock after every movement in this file', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const gap = (await gl('1400')) - (await lotsValue());
  assert.equal(Math.round(gap * 100), Math.round(start.gap * 100), 'inventory account and lots at cost drifted apart');
});

test('a supplier is activated through its status and can then take a purchase order', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  // The status update compared a varchar column with a text parameter and failed for every status, so no
  // supplier created through the service could become active or receive an order.
  const drug = await mkDrug(0);
  const s = await suppliers.createSupplier({ code: uniq('SUPA'), tradeName: uniq('مورد نشط ') }, U.buyer);
  await rejects(() => suppliers.createOrder({ supplierId: s.id, items: [{ itemId: drug.id, quantity: 1, unitCost: 5 }] }, U.buyer), 404);
  await rejects(() => suppliers.changeStatus(s.id, 'suspended', '', U.finance), 400);
  const active = await suppliers.changeStatus(s.id, 'active', null, U.finance);
  assert.equal(active.status, 'active');
  assert.ok(active.approvedAt);
  const o = await suppliers.createOrder({ supplierId: s.id, items: [{ itemId: drug.id, quantity: 2, unitCost: 5, vatRate: 14 }] }, U.buyer);
  assert.equal(o.status, 'pending_approval');
  assert.equal(o.total, 11.4);
  const suspended = await suppliers.changeStatus(s.id, 'suspended', 'تأخر التوريد', U.finance);
  assert.equal(suspended.status, 'suspended');
  const { rows: [row] } = await pool.query('SELECT suspension_reason FROM suppliers WHERE id = $1', [s.id]);
  assert.equal(row.suspension_reason, 'تأخر التوريد');
});
