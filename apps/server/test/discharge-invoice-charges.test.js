/**
 * The payment request of an admission (discharge) or an ER batch bills exactly the charges it read:
 * - a charge recorded while the invoice is being built is never marked invoiced without being on it;
 * - the invoice and the link to its charges commit together, so a failure part way leaves no orphan
 *   invoice that a retry would bill a second time.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const billing = require('../src/modules/billing/billing.service');
const audit = require('../src/core/audit/audit');
const charges = require('../src/modules/charges/charges.service');

const sfx = crypto.randomBytes(3).toString('hex').toUpperCase();
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`;
let pool;
let admin;
let svc;

const patient = async () => (await pool.query(
  'INSERT INTO patients (mrn, full_name, branch_id) VALUES ($1, $2, 1) RETURNING id', [uniq('DI-'), `مريض ${uniq('')}`])).rows[0].id;
async function admission() {
  const pid = await patient();
  return (await pool.query(
    "INSERT INTO admissions (patient_id, branch_id, status) VALUES ($1, 1, 'active') RETURNING id", [pid])).rows[0].id;
}
async function erTicket() {
  const pid = await patient();
  return (await pool.query(
    "INSERT INTO er_tickets (ticket_number, patient_id, complaint, branch_id) VALUES ($1, $2, 'ألم', 1) RETURNING id",
    [uniq('ER').slice(0, 20), pid])).rows[0].id;
}
const rawCharge = async (scope, quantity = 1) => (await pool.query(
  `INSERT INTO encounter_charges (branch_id, patient_id, admission_id, er_ticket_id, service_id, quantity)
   SELECT 1, patient_id, $1, $2, $3, $4 FROM ${scope.admissionId ? 'admissions' : 'er_tickets'} WHERE id = $5 RETURNING id`,
  [scope.admissionId || null, scope.erTicketId || null, svc, quantity, scope.admissionId || scope.erTicketId])).rows[0].id;
const chargeRows = async (scope) => (await pool.query(
  `SELECT id, invoice_id, quantity FROM encounter_charges WHERE ${scope.admissionId ? 'admission_id' : 'er_ticket_id'} = $1 ORDER BY id`,
  [scope.admissionId || scope.erTicketId])).rows;
const invoiceQty = async (invoiceId) => Number((await pool.query(
  'SELECT COALESCE(SUM(quantity), 0) AS q FROM invoice_items WHERE invoice_id = $1', [invoiceId])).rows[0].q);
const invoicesOf = async (scope) => (await pool.query(
  `SELECT i.id FROM invoices i
    WHERE i.patient_id = (SELECT patient_id FROM ${scope.admissionId ? 'admissions' : 'er_tickets'} WHERE id = $1)
      AND i.status <> 'voided'`, [scope.admissionId || scope.erTicketId])).rows;

/** Run fn while billing.createInvoice is replaced by a wrapper that calls `during` first. */
async function withCreateInvoiceHook(during, fn) {
  const original = billing.createInvoice;
  billing.createInvoice = async (...args) => { await during(); return original(...args); };
  try { return await fn(); } finally { billing.createInvoice = original; }
}

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  const u = await auth.createUser({ username: uniq('di_admin_'), password: 'Discharge-inv-1!', fullName: 'DI Admin', roles: ['super_admin'] });
  admin = { id: u.id, roles: ['super_admin'], branchId: 1, fullName: 'DI Admin' };
  svc = (await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate)
     VALUES ($1, 'خدمة إقامة', 'clinic', 100, 1, true, 0) RETURNING id`, [uniq('DIS')])).rows[0].id;
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

for (const kind of ['admission', 'ER batch']) {
  test(`${kind}: a charge recorded while the invoice is built stays uninvoiced, never lost`, async (t) => {
    if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
    const scope = kind === 'admission' ? { admissionId: await admission() } : { erTicketId: await erTicket() };
    await rawCharge(scope, 2);
    let late;
    const invoice = await withCreateInvoiceHook(async () => { late = await rawCharge(scope, 5); },
      () => charges.requestPayment(scope, admin));

    const rows = await chargeRows(scope);
    const lateRow = rows.find((r) => r.id === late);
    assert.equal(lateRow.invoice_id, null, 'the late charge is not marked invoiced');
    const linked = rows.filter((r) => r.invoice_id === invoice.id);
    assert.equal(linked.length, 1);
    // everything marked as on the invoice really is on it
    assert.equal(await invoiceQty(invoice.id), linked.reduce((s, r) => s + r.quantity, 0));
  });

  test(`${kind}: a failure after the invoice is created leaves no orphan invoice to bill twice`, async (t) => {
    if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
    const scope = kind === 'admission' ? { admissionId: await admission() } : { erTicketId: await erTicket() };
    await rawCharge(scope, 3);
    const original = audit.record;
    audit.record = async (client, entry) => {
      if (entry.action === 'charge.payment_request') throw new Error('crash between invoice and link');
      return original(client, entry);
    };
    try {
      await assert.rejects(charges.requestPayment(scope, admin), /crash between invoice and link/);
    } finally { audit.record = original; }
    assert.equal((await invoicesOf(scope)).length, 0, 'nothing was left behind');
    assert.ok((await chargeRows(scope)).every((r) => r.invoice_id === null));

    // the retry bills the charges once
    const invoice = await charges.requestPayment(scope, admin);
    assert.deepEqual((await invoicesOf(scope)).map((r) => r.id), [invoice.id]);
    assert.equal(await invoiceQty(invoice.id), 3);
    assert.ok((await chargeRows(scope)).every((r) => r.invoice_id === invoice.id));
  });
}

test('admission: a charge added through the ward while the invoice is built waits, then is refused', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const scope = { admissionId: await admission() };
  await rawCharge(scope, 1);
  let adding;
  let settled = false;
  let settledDuringBuild;
  const invoice = await withCreateInvoiceHook(async () => {
    adding = charges.addCharge(scope, { serviceId: svc, quantity: 4 }, admin).finally(() => { settled = true; });
    adding.catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    settledDuringBuild = settled;
  }, () => charges.requestPayment(scope, admin));
  assert.equal(settledDuringBuild, false, 'the ward waits for the payment request to finish');
  await assert.rejects(adding, (e) => e.statusCode === 409);
  const rows = await chargeRows(scope);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].invoice_id, invoice.id);
});
