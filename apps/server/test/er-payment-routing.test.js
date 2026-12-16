/**
 * Paying an ER batch never sends the patient to a clinic queue or opens procedure orders for work done in
 * the ER, and a late payment does not put a finished clinic visit back in the queue (F-RCP-01).
 * Needs a migrated database.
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
const charges = require('../src/modules/charges/charges.service');
const er = require('../src/modules/emergency/emergency.service');
const visits = require('../src/modules/visits/visits.service');
const { freeTreasury } = require('./helpers/drawers');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`;
const password = `Er-${crypto.randomBytes(9).toString('hex')}`;
const U = {};
let pool;

async function mkUser(key, roles) {
  const u = await auth.createUser({ username: uniq(`erp_${key}_`), password, fullName: `ERP ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `ERP ${key}` };
}
const service = async (category, price) => (await pool.query(
  `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate)
   VALUES ($1, $2, $3, $4, 1, true, 0) RETURNING id`, [uniq('ERP'), `خدمة ${category} ${uniq('')}`, category, price])).rows[0].id;
const patient = async () => {
  const p = await patients.registerPatient({ fullName: `مريض توجيه ${uniq('')}`, phone: `012${String(Date.now()).slice(-8)}` }, U.reception);
  return p.id || p.patient?.id;
};
async function settle(invoiceId) {
  const { rows: [inv] } = await pool.query('SELECT status, total FROM invoices WHERE id = $1', [invoiceId]);
  if (inv.status === 'sent') await billing.approve(invoiceId, U.cashier);
  return billing.pay(invoiceId, { amount: String(inv.total), method: 'cash', bookReceiptNumber: uniq('ERP-') }, U.cashier);
}

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('reception', ['reception']);
  await mkUser('cashier', ['cashier']);
  await mkUser('doctor', ['doctor']);
  await freeTreasury();
  await cashier.openShift('0', U.cashier, { varianceReason: 'اختبار' });
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('a paid ER batch with a consultation and a procedure queues no clinic and opens no procedure order', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const ticket = await er.openTicket({ patientId: await patient(), complaint: 'جرح' }, U.reception);
  await charges.addCharge({ erTicketId: ticket.id }, { serviceId: await service('clinic', 150) }, U.reception);
  await charges.addCharge({ erTicketId: ticket.id }, { serviceId: await service('procedure', 250) }, U.reception);
  const invoice = await charges.requestPayment({ erTicketId: ticket.id }, U.reception);
  const paid = await settle(invoice.id);
  assert.equal(paid.routing?.clinicQueued ?? false, false);
  const { rows: [v] } = await pool.query('SELECT queue_status FROM visits WHERE id = $1', [ticket.visitId]);
  assert.notEqual(v.queue_status, 'waiting', 'the ER patient is not sent to a clinic queue');
  const { rows: orders } = await pool.query(
    "SELECT id FROM clinical_orders WHERE notes ~ ('invoice:' || $1 || '(\\D|$)')", [String(invoice.id)]);
  assert.deepEqual(orders, [], 'no procedure order for work already done in the ER');
});

test('a late payment does not put a finished clinic visit back in the queue', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const pid = await patient();
  const first = await billing.createInvoice({ patientId: pid, specialty: 'باطنة', items: [{ serviceId: await service('clinic', 200), quantity: 1 }] }, U.reception);
  await settle(first.id);
  const { rows: [inv] } = await pool.query('SELECT visit_id FROM invoices WHERE id = $1', [first.id]);
  await pool.query("UPDATE visits SET status = 'completed', queue_status = 'done', closed_at = NOW() WHERE id = $1", [inv.visit_id]);
  // a second service billed on the same visit afterwards and paid late
  const late = await billing.createInvoice({ visitId: inv.visit_id, items: [{ serviceId: await service('clinic', 100), quantity: 1 }] }, U.reception);
  const paid = await settle(late.id);
  assert.equal(paid.routing?.clinicQueued ?? false, false);
  const { rows: [v] } = await pool.query('SELECT status, queue_status FROM visits WHERE id = $1', [inv.visit_id]);
  assert.deepEqual([v.status, v.queue_status], ['completed', 'done']);
});

test('paying an ER batch does not reopen the lab tests already gathered into one request', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const ticket = await er.openTicket({ patientId: await patient(), complaint: 'ألم' }, U.reception);
  const scope = { erTicketId: ticket.id };
  for (let i = 0; i < 3; i++) await charges.addCharge(scope, { serviceId: await service('lab', 60), chargeType: 'lab' }, U.reception);
  const lab = () => pool.query("SELECT id, items FROM clinical_orders WHERE visit_id = $1 AND order_type = 'lab' AND status <> 'cancelled'", [ticket.visitId]);
  assert.equal((await lab()).rows.length, 1, 'the three tests share one request before payment');
  const invoice = await charges.requestPayment(scope, U.reception);
  await settle(invoice.id);
  const after = (await lab()).rows;
  assert.equal(after.length, 1, 'payment opens no second request');
  assert.equal(after[0].items.length, 3);
});
