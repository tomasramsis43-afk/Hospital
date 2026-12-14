/** Saving an existing drug keeps every field the request leaves out (price, cost, VAT rate, schedule). */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const pharmacy = require('../src/modules/pharmacy/pharmacy.service');

const admin = { id: null, roles: ['super_admin'], branchId: 1, fullName: 'DK admin' };
let pool;
test.before(async () => { await initDb({}); pool = getPool(); });
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('re-saving a drug with only its name keeps price, cost, VAT and the controlled schedule', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const sku = `DK-${crypto.randomBytes(3).toString('hex')}`;
  await pharmacy.upsertDrug({ sku, name: 'Tramadol 50', unitCost: '12.50', sellPrice: '30', vatRate: 0, scheduleClass: 'table2' }, admin);
  const again = await pharmacy.upsertDrug({ sku, name: 'Tramadol 50mg' }, admin);
  const { rows: [r] } = await pool.query(
    'SELECT name, unit_cost, sell_price, vat_rate, schedule_class, is_controlled FROM inventory_items WHERE id = $1', [again.id]);
  assert.equal(r.name, 'Tramadol 50mg');
  assert.equal(Number(r.unit_cost), 12.5);
  assert.equal(Number(r.sell_price), 30);
  assert.equal(Number(r.vat_rate), 0);
  assert.equal(r.schedule_class, 'table2');
  assert.equal(r.is_controlled, true);
  // what is sent still changes
  await pharmacy.upsertDrug({ sku, name: 'Tramadol 50mg', sellPrice: '35' }, admin);
  const { rows: [r2] } = await pool.query('SELECT sell_price FROM inventory_items WHERE id = $1', [again.id]);
  assert.equal(Number(r2.sell_price), 35);
});

test('a new drug still takes the defaults', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const d = await pharmacy.upsertDrug({ sku: `DK-${crypto.randomBytes(3).toString('hex')}`, name: 'New drug' }, admin);
  const { rows: [r] } = await pool.query('SELECT unit, min_stock, vat_rate, schedule_class FROM inventory_items WHERE id = $1', [d.id]);
  assert.deepEqual([r.unit, Number(r.min_stock), Number(r.vat_rate), r.schedule_class], ['علبة', 10, 14, 'none']);
});
