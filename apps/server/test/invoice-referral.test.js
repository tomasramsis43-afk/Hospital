/**
 * A patient referred by a doctor or an employee ("من طرف"): the treasury's approval charges the whole invoice
 * to the referrer; the patient pays nothing. Needs a migrated database.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const patients = require('../src/modules/patients/patients.service');
const billing = require('../src/modules/billing/billing.service');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`;
const password = `Rf-${crypto.randomBytes(9).toString('hex')}`;
const U = {};
let pool;
let svc;
const E = {};

async function mkUser(key, roles) {
  const u = await auth.createUser({ username: uniq(`rf_${key}_`), password, fullName: `RF ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `RF ${key}` };
}
const emp = async (name, isDoctor) => (await pool.query(
  `INSERT INTO employees (employee_code, full_name, department, job_title, is_doctor, branch_id, doctor_default_share_percent)
   VALUES ($1,$2,'x','x',$3,1,$4) RETURNING id`, [uniq('RFE'), `${name} ${uniq('')}`, isDoctor, isDoctor ? 40 : null])).rows[0].id;
const patient = async () => {
  const p = await patients.registerPatient({ fullName: `مريض ${uniq('')}`, phone: `012${String(Date.now()).slice(-8)}` }, U.reception);
  return p.id || p.patient?.id;
};
const balance = async (id) => Number((await pool.query(
  'SELECT COALESCE(SUM(credit - debit), 0) AS b FROM doctor_account_entries WHERE employee_id = $1', [id])).rows[0].b);
const invoiceFor = async (referral, treatedBy) => {
  const created = await billing.createInvoice({
    patientId: await patient(), specialty: 'باطنة', referral,
    items: [{ serviceId: svc, quantity: 1, doctorEmployeeId: treatedBy }] }, U.reception);
  return billing.approve(created.id, U.cashier);
};

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('reception', ['reception']);
  await mkUser('cashier', ['cashier']);
  E.referrer = await emp('طبيب محوِّل', true);
  E.other = await emp('طبيب معالج', true);
  E.staff = await emp('موظف', false);
  svc = (await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate)
     VALUES ($1, $2, 'clinic', 1000, 1, true, 0) RETURNING id`, [uniq('RF'), `كشف ${uniq('')}`])).rows[0].id;
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('an invoice referred by an employee is charged to him and recovered by payroll', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const inv = await invoiceFor({ kind: 'employee', employeeId: E.staff }, E.other);
  assert.equal(inv.status, 'paid');
  assert.equal(Number(inv.referralAmount), 1000);
  const { rows: [loan] } = await pool.query('SELECT * FROM employee_loans WHERE invoice_id = $1', [inv.id]);
  assert.equal(loan.employee_id, E.staff);
  assert.equal(Number(loan.principal), 1000);
  assert.equal(loan.status, 'disbursed');
  assert.equal(loan.installments, 1);
  const { rows: pays } = await pool.query('SELECT id FROM payments WHERE invoice_id = $1', [inv.id]);
  assert.equal(pays.length, 0, 'no cash moved');
  const { rows: [je] } = await pool.query(
    "SELECT debit_account, credit_account, amount FROM ledger_entries WHERE reference_type = 'invoice_referral' AND reference_id = $1", [inv.id]);
  assert.deepEqual([je.debit_account, je.credit_account, Number(je.amount)], ['1500', '1300', 1000]);
  assert.equal(await balance(E.other), 400, 'the treating doctor earns his share');
});

test('doctor referral: when the referrer treated the case only the hospital part comes off him', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const inv = await invoiceFor({ kind: 'doctor', employeeId: E.referrer }, E.referrer);
  assert.equal(inv.status, 'paid');
  assert.equal(await balance(E.referrer), 400 - 1000, 'share 400 earned, whole invoice 1000 charged = minus the hospital 600');
});

test('doctor referral: a different treating doctor earns his share and the referrer pays the whole invoice', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const before = { r: await balance(E.referrer), o: await balance(E.other) };
  await invoiceFor({ kind: 'doctor', employeeId: E.referrer }, E.other);
  assert.equal(await balance(E.referrer), before.r - 1000);
  assert.equal(await balance(E.other), before.o + 400);
});

test('a referrer must be an active employee, and a doctor referral needs a doctor', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  await assert.rejects(() => invoiceFor({ kind: 'doctor', employeeId: E.staff }, E.other), /طبيب/);
  await assert.rejects(() => invoiceFor({ kind: 'employee', employeeId: 99999999 }, E.other), /الجهة المحوِّلة/);
});

test('a referral-settled invoice cannot be cancelled or refunded as ordinary money', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const inv = await invoiceFor({ kind: 'employee', employeeId: E.staff }, E.other);
  await assert.rejects(() => billing.requestCancellation(inv.id, 'خطأ', U.reception), /الجهة المحوِّلة/);
});
