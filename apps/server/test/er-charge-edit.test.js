/**
 * An ER charge added by mistake can be corrected or taken back until it is invoiced:
 * - quantity and the doctor/administration split can be changed, with an audit trail;
 * - removing a lab/radiology charge cancels its untouched request, but not one the department started;
 * - once a charge is on an invoice it is locked.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const charges = require('../src/modules/charges/charges.service');

const sfx = crypto.randomBytes(3).toString('hex').toUpperCase();
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`;
let pool;
let admin;
let clinicSvc;
let labSvc;

async function erTicket() {
  const pid = (await pool.query(
    'INSERT INTO patients (mrn, full_name, branch_id) VALUES ($1, $2, 1) RETURNING id', [uniq('EC-'), `مريض ${uniq('')}`])).rows[0].id;
  const visit = (await pool.query(
    `INSERT INTO visits (visit_number, patient_id, specialty, visit_type, queue_status, branch_id, opened_by)
     VALUES ($1, $2, 'er', 'emergency', 'waiting', 1, $3) RETURNING id`, [uniq('V').slice(0, 20), pid, admin.id])).rows[0].id;
  const id = (await pool.query(
    "INSERT INTO er_tickets (ticket_number, patient_id, visit_id, complaint, branch_id) VALUES ($1, $2, $3, 'ألم', 1) RETURNING id",
    [uniq('ER').slice(0, 20), pid, visit])).rows[0].id;
  return { erTicketId: id };
}
const row = async (id) => (await pool.query('SELECT * FROM encounter_charges WHERE id = $1', [id])).rows[0];
const orderOf = async (id) => (await pool.query(
  "SELECT * FROM clinical_orders WHERE items @> $1::jsonb", [JSON.stringify([{ chargeId: id }])])).rows[0];
const ordersOf = async (scope) => (await pool.query(
  "SELECT * FROM clinical_orders WHERE notes = $1 ORDER BY id", [`er ticket:${scope.erTicketId}`])).rows;
const auditCount = async (action) => Number((await pool.query(
  'SELECT count(*) c FROM audit_log WHERE action = $1 AND actor_id = $2', [action, admin.id])).rows[0].c);

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  const u = await auth.createUser({ username: uniq('ec_admin_'), password: 'Charge-edit-1!', fullName: 'EC Admin', roles: ['super_admin'] });
  admin = { id: u.id, roles: ['super_admin'], branchId: 1, fullName: 'EC Admin' };
  clinicSvc = (await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate)
     VALUES ($1, 'خدمة طوارئ', 'clinic', 100, 1, true, 0) RETURNING id`, [uniq('ECS')])).rows[0].id;
  labSvc = (await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate)
     VALUES ($1, 'تحليل طوارئ', 'lab', 50, 1, true, 0) RETURNING id`, [uniq('ECL')])).rows[0].id;
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('a charge can be corrected and then taken back, with an audit trail', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const scope = await erTicket();
  const { id } = await charges.addCharge(scope, { serviceId: clinicSvc, quantity: 1 }, admin);

  const edited = await charges.updateCharge(scope, id, { quantity: 3 }, admin);
  assert.equal((await row(id)).quantity, 3);
  assert.equal(edited.charges.find((c) => c.id === id).quantity, 3);

  await charges.updateCharge(scope, id, { revenueTo: 'hospital' }, admin);
  const r = await row(id);
  assert.equal(r.revenue_to, 'hospital');
  assert.equal(r.doctor_user_id, null);

  // a doctor who is not on the case team is refused
  await assert.rejects(charges.updateCharge(scope, id, { doctorId: admin.id }, admin));
  await assert.rejects(charges.updateCharge(scope, id, {}, admin), /لا يوجد تعديل/);

  const left = await charges.removeCharge(scope, id, admin);
  assert.equal(await row(id), undefined);
  assert.equal(left.charges.length, 0);
  assert.ok(await auditCount('charge.update') >= 2);
  assert.ok(await auditCount('charge.remove') >= 1);
});

test('a charge of another ticket is not found', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const a = await erTicket();
  const b = await erTicket();
  const { id } = await charges.addCharge(a, { serviceId: clinicSvc, quantity: 1 }, admin);
  await assert.rejects(charges.removeCharge(b, id, admin), /غير موجودة/);
  await assert.rejects(charges.updateCharge(b, id, { quantity: 2 }, admin), /غير موجودة/);
  assert.ok(await row(id));
});

test('an invoiced charge is locked', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const scope = await erTicket();
  const { id } = await charges.addCharge(scope, { serviceId: clinicSvc, quantity: 1 }, admin);
  await charges.requestPayment(scope, admin);
  assert.ok((await row(id)).invoice_id);
  await assert.rejects(charges.removeCharge(scope, id, admin), /أُرسلت للخزنة/);
  await assert.rejects(charges.updateCharge(scope, id, { quantity: 2 }, admin), /أُرسلت للخزنة/);
  assert.ok(await row(id));
});

test('removing a lab charge cancels its request, unless the lab already started', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const scope = await erTicket();
  const first = (await charges.addCharge(scope, { serviceId: labSvc, quantity: 1, chargeType: 'lab' }, admin)).id;
  assert.equal((await orderOf(first)).status, 'paid');
  await assert.rejects(charges.updateCharge(scope, first, { quantity: 2 }, admin), /لا تتغير/);
  await charges.removeCharge(scope, first, admin);
  assert.equal((await orderOf(first)).status, 'cancelled');
  assert.equal(await row(first), undefined);

  const second = (await charges.addCharge(scope, { serviceId: labSvc, quantity: 1, chargeType: 'lab' }, admin)).id;
  await pool.query("UPDATE clinical_orders SET status = 'in_progress' WHERE id = $1", [(await orderOf(second)).id]);
  await assert.rejects(charges.removeCharge(scope, second, admin), /بدأ العمل/);
  assert.ok(await row(second));
  assert.equal((await orderOf(second)).status, 'in_progress');
});

test('all the lab tests of one case share one request until the lab starts', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const scope = await erTicket();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await charges.addCharge(scope, { serviceId: labSvc, quantity: 1, chargeType: 'lab' }, admin)).id);
  let orders = await ordersOf(scope);
  assert.equal(orders.length, 1, 'one request, not one per test');
  assert.equal(orders[0].items.length, 3);

  // taking one test back removes only its line
  await charges.removeCharge(scope, ids[1], admin);
  orders = await ordersOf(scope);
  assert.equal(orders.length, 1);
  assert.deepEqual(orders[0].items.map((i) => i.chargeId), [ids[0], ids[2]]);
  assert.equal(orders[0].status, 'paid');

  // once the lab has the sample, a new test opens a second request and the first is locked
  await pool.query("UPDATE clinical_orders SET status = 'in_progress' WHERE id = $1", [orders[0].id]);
  const late = (await charges.addCharge(scope, { serviceId: labSvc, quantity: 1, chargeType: 'lab' }, admin)).id;
  orders = await ordersOf(scope);
  assert.equal(orders.length, 2);
  assert.deepEqual(orders[1].items.map((i) => i.chargeId), [late]);
  await assert.rejects(charges.removeCharge(scope, ids[0], admin), /بدأ العمل/);

  // removing the last test of a request cancels it
  await charges.removeCharge(scope, late, admin);
  assert.equal((await ordersOf(scope))[1].status, 'cancelled');
});
