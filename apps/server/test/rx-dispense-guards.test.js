/**
 * Dispensing: the same line twice in one request cannot pass the prescribed quantity; a dispense recorded
 * against a pharmacy sale must match that sale; voiding the sale gives the dispensed quantity back.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const patients = require('../src/modules/patients/patients.service');
const rxs = require('../src/modules/prescriptions/prescriptions.service');
const pharmacy = require('../src/modules/pharmacy/pharmacy.service');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`;
const U = {};
let pool;

async function mkUser(key, roles) {
  const u = await auth.createUser({ username: uniq(`rg_${key}_`), password: `Rg-${crypto.randomBytes(9).toString('hex')}`, fullName: `RG ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `RG ${key}` };
}
const patient = async () => {
  const p = await patients.registerPatient({ fullName: `مريض صرف ${uniq('')}`, phone: `016${String(Date.now()).slice(-8)}` }, U.reception);
  return p.id || p.patient?.id;
};

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('reception', ['reception']);
  await mkUser('doctor', ['doctor']);
  await mkUser('pharmacist', ['pharmacist']);
  await mkUser('pharmacist2', ['pharmacist']);
  await mkUser('admin', ['super_admin']);
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('the same line twice in one request cannot pass the prescribed quantity', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const pid = await patient();
  await pool.query('UPDATE visits SET doctor_id = $2 WHERE patient_id = $1', [pid, U.doctor.id]);
  const rx = await rxs.createPrescription({ patientId: pid, items: [{ drugName: 'Omeprazole 20', genericName: 'omeprazole', strengthMg: 20, timesPerDay: 1, durationDays: 28, quantity: 28 }] }, U.doctor);
  const line = rx.items[0].id;
  await assert.rejects(rxs.dispense(rx.id, { items: [{ prescriptionItemId: line, quantity: 14 }, { prescriptionItemId: line, quantity: 20 }] }, U.pharmacist),
    (e) => e.statusCode === 409);
  const { rows: [it] } = await pool.query('SELECT dispensed_quantity FROM prescription_items WHERE id = $1', [line]);
  assert.equal(Number(it.dispensed_quantity), 0, 'nothing was recorded');
});

test('a dispense must match its sale, and voiding the sale gives the quantity back', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const sku = uniq('RG-SKU-');
  await pharmacy.upsertDrug({ sku, name: `Paracetamol ${sfx}`, genericName: 'paracetamol', unitCost: 2, sellPrice: 5, vatRate: 0 }, U.admin);
  await pharmacy.receiveStock({ sku, quantity: 100, lotNumber: uniq('L'), expiryDate: '2031-01-01', unitCost: 2 }, U.admin);
  const { rows: [drug] } = await pool.query('SELECT id FROM inventory_items WHERE sku = $1', [sku]);
  const pid = await patient();
  const other = await patient();
  const rx = await rxs.createPrescription({ patientId: pid, items: [{ itemId: drug.id, drugName: `Paracetamol ${sfx}`, genericName: 'paracetamol', strengthMg: 500, timesPerDay: 2, durationDays: 5, quantity: 10 }] }, U.doctor);
  const line = rx.items[0].id;

  const otherSale = await pharmacy.createSale({ patientId: other, items: [{ itemId: drug.id, quantity: 10 }], paymentMethod: 'card' }, U.pharmacist);
  await assert.rejects(rxs.dispense(rx.id, { saleId: otherSale.id, items: [{ prescriptionItemId: line, quantity: 10 }] }, U.pharmacist),
    (e) => e.statusCode === 409, 'a sale for another patient');
  const small = await pharmacy.createSale({ patientId: pid, items: [{ itemId: drug.id, quantity: 4 }], paymentMethod: 'card' }, U.pharmacist);
  await assert.rejects(rxs.dispense(rx.id, { saleId: small.id, items: [{ prescriptionItemId: line, quantity: 10 }] }, U.pharmacist),
    (e) => e.statusCode === 409, 'more than the sale holds');

  const sale = await pharmacy.createSale({ patientId: pid, items: [{ itemId: drug.id, quantity: 10 }], paymentMethod: 'card' }, U.pharmacist);
  const done = await rxs.dispense(rx.id, { saleId: sale.id, items: [{ prescriptionItemId: line, quantity: 10 }] }, U.pharmacist);
  assert.equal(done.status, 'dispensed');
  await pharmacy.voidSale(sale.id, 'إرجاع', U.pharmacist2);
  const back = await rxs.getPrescription(rx.id, U.pharmacist);
  assert.equal(back.status, 'active');
  assert.equal(back.items[0].dispensedQuantity, 0);
});
