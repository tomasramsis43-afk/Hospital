/**
 * Controlled / scheduled drugs (جدول) are sold only to a patient against an open prescription line
 * for that drug, never above what the prescription leaves, and every such sale is written to the
 * controlled-drugs register. A voided sale frees the prescription line and stays in the register
 * marked voided. Ordinary drugs sell as before. Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const pharmacy = require('../src/modules/pharmacy/pharmacy.service');
const prescriptions = require('../src/modules/prescriptions/prescriptions.service');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`.toUpperCase();
const U = {};
let pool;

async function mkUser(key, roles) {
  const u = await auth.createUser({ username: uniq(`cd_${key}_`).toLowerCase(), password: 'Controlled-drugs-2026!', fullName: `CD ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `CD ${key}` };
}
async function mkPatient() {
  const { rows: [p] } = await pool.query(
    'INSERT INTO patients (mrn, full_name, branch_id) VALUES ($1, $2, 1) RETURNING id', [uniq('CD-'), uniq('مريض ')]);
  return p.id;
}
async function stockedDrug(extra = {}) {
  const drug = await pharmacy.upsertDrug({ sku: uniq('CDD'), name: uniq('دواء '), unitCost: 2, sellPrice: 10, vatRate: 0, ...extra }, U.admin);
  await pharmacy.createPurchase({ supplierInvoiceNo: uniq('SI'), items: [{ itemId: drug.id, quantity: 50, unitCost: '2', lotNumber: uniq('L'), vatRate: 0 }] }, U.admin);
  return drug;
}
async function rejects(fn, status) {
  await assert.rejects(fn, (e) => { assert.equal(e.statusCode, status, `${e.statusCode} ${e.message}`); return true; });
}
async function register(saleId) {
  const { rows } = await pool.query('SELECT * FROM pharmacy_controlled_register WHERE sale_id = $1 ORDER BY id', [saleId]);
  return rows;
}

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('admin', ['super_admin']);
  await mkUser('doctor', ['doctor']);
  await mkUser('seller', ['pharmacist']);
  await mkUser('voider', ['pharmacist']);
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('a scheduled drug is not sold without a patient or without an open prescription for it', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await stockedDrug({ scheduleClass: 'table1' });
  const patientId = await mkPatient();
  // No patient at all.
  await rejects(() => pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 1 }], paymentMethod: 'card' }, U.seller), 400);
  // A patient, but no prescription for this drug.
  await rejects(() => pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 1 }], patientId, paymentMethod: 'card' }, U.seller), 409);
  // A prescription for another drug does not cover it.
  const other = await stockedDrug();
  await prescriptions.createPrescription({ patientId, items: [{ itemId: other.id, drugName: other.name, quantity: 5 }] }, U.doctor);
  await rejects(() => pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 1 }], patientId, paymentMethod: 'card' }, U.seller), 409);
  // The flag alone (no schedule class) is enough to make an item controlled.
  const flagged = await stockedDrug({ isControlled: true });
  await rejects(() => pharmacy.createSale({ items: [{ itemId: flagged.id, quantity: 1 }], paymentMethod: 'card' }, U.seller), 400);
  // Nothing was taken from stock.
  const { rows: [item] } = await pool.query('SELECT quantity FROM inventory_items WHERE id = $1', [drug.id]);
  assert.equal(Number(item.quantity), 50);
});

test('a scheduled drug is sold against the prescription, written to the register, and capped at what it leaves', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await stockedDrug({ scheduleClass: 'narcotic' });
  const patientId = await mkPatient();
  const rx = await prescriptions.createPrescription({ patientId, items: [{ itemId: drug.id, drugName: drug.name, quantity: 5 }] }, U.doctor);
  const rxItemId = Number(rx.items[0].id);

  // More than the prescription allows is refused.
  await rejects(() => pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 6 }], patientId, paymentMethod: 'card' }, U.seller), 409);
  // Another patient cannot use this prescription.
  const stranger = await mkPatient();
  await rejects(() => pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 1, prescriptionItemId: rxItemId }], patientId: stranger, paymentMethod: 'card' }, U.seller), 409);

  const first = await pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 3, prescriptionItemId: rxItemId }], patientId, paymentMethod: 'card' }, U.seller);
  const reg = await register(first.id);
  assert.equal(reg.length, 1);
  assert.equal(Number(reg[0].quantity), 3);
  assert.equal(Number(reg[0].prescription_item_id), rxItemId);
  assert.equal(Number(reg[0].prescription_id), Number(rx.id));
  assert.equal(Number(reg[0].patient_id), Number(patientId));
  assert.equal(Number(reg[0].prescriber_id), Number(U.doctor.id));
  assert.equal(Number(reg[0].dispensed_by), Number(U.seller.id));
  assert.equal(reg[0].schedule_class, 'narcotic');
  assert.equal(Number(reg[0].balance_after), 47);

  // Two more are left; three are not (even before the pharmacist records the dispense on the prescription).
  await rejects(() => pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 3 }], patientId, paymentMethod: 'card' }, U.seller), 409);
  // Two lines of the same sale count together.
  await rejects(() => pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 1 }, { itemId: drug.id, quantity: 2 }], patientId, paymentMethod: 'card' }, U.seller), 409);

  // Recording the dispense of the first sale does not count it twice.
  await prescriptions.dispense(rx.id, { items: [{ prescriptionItemId: rxItemId, quantity: 3 }], saleId: first.id }, U.seller);
  const second = await pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 2 }], patientId, paymentMethod: 'card' }, U.seller);
  assert.equal((await register(second.id)).length, 1);
  await rejects(() => pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 1 }], patientId, paymentMethod: 'card' }, U.seller), 409);

  const listed = await pharmacy.listControlledRegister({ itemId: drug.id }, U.seller);
  assert.equal(listed.length, 2);
  assert.ok(listed.every((r) => r.rxNumber === rx.rxNumber && r.patientId === Number(patientId)));
});

test('voiding a controlled sale frees the prescription line and keeps the register row marked voided', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await stockedDrug({ scheduleClass: 'table2' });
  const patientId = await mkPatient();
  await prescriptions.createPrescription({ patientId, items: [{ itemId: drug.id, drugName: drug.name, quantity: 2 }] }, U.doctor);
  const sale = await pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 2 }], patientId, paymentMethod: 'card' }, U.seller);
  await rejects(() => pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 1 }], patientId, paymentMethod: 'card' }, U.seller), 409);
  await pharmacy.voidSale(sale.id, 'خطأ في الصرف', U.voider);
  const reg = await register(sale.id);
  assert.equal(reg.length, 1);
  assert.ok(reg[0].voided_at);
  assert.equal(Number(reg[0].voided_by), Number(U.voider.id));
  const again = await pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 2 }], patientId, paymentMethod: 'card' }, U.seller);
  assert.equal((await register(again.id)).length, 1);
});

test('an ordinary drug still sells with no patient and leaves no register row', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const drug = await stockedDrug();
  const sale = await pharmacy.createSale({ items: [{ itemId: drug.id, quantity: 1 }], paymentMethod: 'card' }, U.seller);
  assert.equal(sale.status, 'completed');
  assert.equal((await register(sale.id)).length, 0);
});
