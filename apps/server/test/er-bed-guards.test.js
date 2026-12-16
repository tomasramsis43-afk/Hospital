/**
 * One open ER case per patient, no ER case closed with charges still unbilled, and a manual bed state
 * change applies only to the state it was read in. Needs a migrated database.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const patients = require('../src/modules/patients/patients.service');
const charges = require('../src/modules/charges/charges.service');
const er = require('../src/modules/emergency/emergency.service');
const inpatient = require('../src/modules/inpatient/inpatient.service');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`;
const U = {};
let pool;

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  const u = await auth.createUser({ username: uniq('eg_rec_'), password: `Eg-${crypto.randomBytes(9).toString('hex')}`, fullName: 'EG rec', roles: ['reception'] });
  U.reception = { id: u.id, roles: ['reception', 'nurse'], branchId: 1, fullName: 'EG rec' };
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

const patient = async () => {
  const p = await patients.registerPatient({ fullName: `مريض حراسة ${uniq('')}`, phone: `015${String(Date.now()).slice(-8)}` }, U.reception);
  return p.id || p.patient?.id;
};

test('a patient has one open ER ticket at a time', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const pid = await patient();
  const first = await er.openTicket({ patientId: pid, complaint: 'ألم' }, U.reception);
  await assert.rejects(er.openTicket({ patientId: pid, complaint: 'ألم تاني' }, U.reception),
    (e) => e.statusCode === 409 && e.message.includes(first.ticketNumber));
  await er.closeTicket(first.id, { status: 'discharged' }, U.reception);
  const again = await er.openTicket({ patientId: pid, complaint: 'زيارة جديدة' }, U.reception);
  assert.ok(again.id && again.id !== first.id);
});

test('an ER ticket is not closed while charges are not sent to the treasury', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const ticket = await er.openTicket({ patientId: await patient(), complaint: 'جرح' }, U.reception);
  const { rows: [svc] } = await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate)
     VALUES ($1, 'كشف طوارئ', 'emergency', 120, 1, true, 0) RETURNING id`, [uniq('EGS')]);
  await charges.addCharge({ erTicketId: ticket.id }, { serviceId: svc.id }, U.reception);
  await assert.rejects(er.closeTicket(ticket.id, { status: 'discharged' }, U.reception), (e) => e.statusCode === 409);
  await charges.requestPayment({ erTicketId: ticket.id }, U.reception);
  const closed = await er.closeTicket(ticket.id, { status: 'discharged' }, U.reception);
  assert.equal(closed.status, 'discharged');
});

test('a bed state change from a stale read is refused', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const { rows: [bed] } = await pool.query(
    "INSERT INTO beds (code, ward, status, branch_id) VALUES ($1, 'اختبار', 'cleaning', 1) RETURNING id", [uniq('EGB-')]);
  // another desk changes the bed between this request's read and its write
  const original = pool.query.bind(pool);
  let raced = false;
  pool.query = async (sql, params) => {
    if (!raced && /^UPDATE beds SET status = \$2/.test(String(sql).trim())) {
      raced = true;
      await original("UPDATE beds SET status = 'maintenance' WHERE id = $1", [bed.id]);
    }
    return original(sql, params);
  };
  try {
    await assert.rejects(inpatient.setBedStatus(bed.id, 'available', U.reception), (e) => e.statusCode === 409);
  } finally { pool.query = original; }
  const { rows: [now] } = await pool.query('SELECT status FROM beds WHERE id = $1', [bed.id]);
  assert.equal(now.status, 'maintenance');
});
