/**
 * Hospital requests of December 2026:
 * - service prices reach reception and the accounts side only (a nurse records services blind);
 * - an ER ticket has several doctors (resident, specialist, consultant), each service names its doctor;
 * - each line's revenue goes to the doctor (his share) or to the administration (no share);
 * - ER lab requests reach the lab before payment, and the paid batch does not open them twice;
 * - the treasury voucher shows the doctor's and the supplier's balance;
 * - a patient's mobile is 11 digits and the national ID 14 digits.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { freeTreasury } = require('./helpers/drawers');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = `Er-${crypto.randomUUID()}`;
const sfx = String(Date.now()).slice(-7);
let server, base, pool;
const tok = {};
const ids = {};

async function call(path, who, body, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok[who]}`, 'Idempotency-Key': crypto.randomUUID() },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const ok = async (...args) => {
  const res = await call(...args);
  assert.ok(res.status < 300, `${args[0]} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const hrDoctor = async (name) => (await pool.query(
  `INSERT INTO employees (employee_code, full_name, is_doctor, is_active, branch_id, doctor_default_share_percent)
   VALUES ($1, $2, true, true, 1, 50) RETURNING id`, [`ER${sfx}${name.length}${crypto.randomUUID().slice(0, 4)}`, `${name} ${sfx}`])).rows[0].id;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  pool = getPool();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [key, role] of [['rec', 'reception'], ['nurse', 'nurse'], ['lab', 'lab_tech'], ['rad', 'radiology_tech'], ['cash', 'cashier'], ['admin', 'super_admin']]) {
    await auth.createUser({ username: `er_${key}_${sfx}`, password, fullName: key, roles: [role] });
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: `er_${key}_${sfx}`, password })
    });
    tok[key] = (await res.json()).token;
  }
  ids.resident = await hrDoctor('د. مقيم');
  ids.consultant = await hrDoctor('د. استشاري');
  ids.outsider = await hrDoctor('د. خارج الحالة');
  const service = async (code, category, price) => (await ok('/api/services', 'admin',
    { code: `${code}-${sfx}`, nameAr: `${code} ${sfx}`, category, price })).id;
  ids.erSvc = await service('ER-SUTURE', 'emergency', '300');
  ids.labSvc = await service('ER-CBC', 'lab', '100');
  await freeTreasury();
  await ok('/api/shifts/open', 'cash', { countedBalance: '0', varianceReason: 'اختبار' });
});
test.after(() => server.close());

test('patient registration: mobile 11 digits, national ID 14 digits', async () => {
  const bad = await call('/api/patients', 'rec', { fullName: `مريض ${sfx}`, phone: '0101234567' });
  assert.strictEqual(bad.status, 400);
  assert.deepStrictEqual(bad.body.error.details.fields, ['phone']);
  const badId = await call('/api/patients', 'rec', { fullName: `مريض ${sfx}`, phone: `011${sfx}1`, nationalId: '2900101' });
  assert.strictEqual(badId.status, 400);
  assert.deepStrictEqual(badId.body.error.details.fields, ['nationalId']);
  const p = await ok('/api/patients', 'rec', { fullName: `مريض طوارئ ${sfx}`, phone: `011${sfx}2`, confirmNotDuplicate: true });
  ids.patient = p.id;
});

test('a nurse sees no service prices', async () => {
  const asNurse = (await ok('/api/services', 'nurse')).find((s) => s.id === ids.erSvc);
  assert.ok(asNurse, 'the service is listed');
  assert.strictEqual(asNurse.price, undefined);
  const asReception = (await ok('/api/services', 'rec')).find((s) => s.id === ids.erSvc);
  assert.strictEqual(Number(asReception.price), 300);
});

test('ER team, per-service doctor and revenue owner, lab before payment, no duplicate order', async () => {
  const ticket = await ok('/api/er/tickets', 'nurse', { patientId: ids.patient, complaint: 'جرح', doctorEmployeeId: ids.resident });
  // The case team: the responsible resident plus a consultant
  const team = await ok(`/api/er/tickets/${ticket.id}/team`, 'nurse', { doctorEmployeeId: ids.consultant, level: 'consultant' });
  assert.deepStrictEqual(team.map((m) => m.level), ['responsible', 'consultant']);
  assert.strictEqual((await call(`/api/er/tickets/${ticket.id}/team`, 'nurse', { doctorEmployeeId: ids.consultant, level: 'specialist' })).status, 409);
  const detail = await ok(`/api/er/tickets/${ticket.id}`, 'nurse');
  assert.strictEqual(detail.team.length, 2);

  // A doctor outside the case cannot be named on a service
  const outsider = await call(`/api/er/tickets/${ticket.id}/charges`, 'nurse', { serviceId: ids.erSvc, doctorEmployeeId: ids.outsider });
  assert.strictEqual(outsider.status, 400);

  await ok(`/api/er/tickets/${ticket.id}/charges`, 'nurse', { serviceId: ids.erSvc, doctorEmployeeId: ids.consultant });
  await ok(`/api/er/tickets/${ticket.id}/charges`, 'nurse', { serviceId: ids.erSvc, revenueTo: 'hospital' });
  const afterLab = await ok(`/api/er/tickets/${ticket.id}/charges`, 'nurse', { serviceId: ids.labSvc, chargeType: 'lab', doctorEmployeeId: ids.resident });
  assert.strictEqual(afterLab.runningTotal, null, 'the nurse sees no total');
  assert.ok(afterLab.charges.every((c) => c.lineTotal === undefined));
  assert.deepStrictEqual(afterLab.charges.map((c) => c.revenueTo), ['doctor', 'hospital', 'doctor']);
  assert.strictEqual(afterLab.charges[0].doctorName, `د. استشاري ${sfx}`);

  // The lab sees the request now, before anything is paid
  const worklist = await ok('/api/orders/worklist/lab', 'lab');
  assert.ok(worklist.some((o) => o.patientId === ids.patient), 'ER lab request is on the lab worklist before payment');

  const inv = await ok(`/api/er/tickets/${ticket.id}/payment-request`, 'rec', {});
  assert.strictEqual(Number(inv.total), 700);
  const { rows: items } = await pool.query(
    'SELECT service_id, doctor_employee_id, revenue_to, amount FROM invoice_items WHERE invoice_id = $1 ORDER BY id', [inv.id]);
  const hospitalLine = items.find((i) => i.revenue_to === 'hospital');
  const consultantLine = items.find((i) => i.doctor_employee_id === ids.consultant);
  assert.ok(hospitalLine && consultantLine, JSON.stringify(items));
  assert.strictEqual(Number(hospitalLine.amount), 300, 'the administration keeps the full price');
  const { rows: shares } = await pool.query(
    'SELECT employee_id, share_amount FROM doctor_share_lines WHERE invoice_id = $1 ORDER BY employee_id', [inv.id]);
  assert.ok(shares.some((s) => s.employee_id === ids.consultant && Number(s.share_amount) === 150), JSON.stringify(shares));
  assert.ok(!shares.some((s) => s.employee_id === ids.resident && Number(s.share_amount) === 150),
    'the hospital line earns no doctor share');
  assert.strictEqual(shares.filter((s) => s.employee_id === ids.consultant).length, 1);

  await ok(`/api/invoices/${inv.id}/approve`, 'cash', {});
  await ok(`/api/invoices/${inv.id}/pay`, 'cash', { amount: Number(inv.total), method: 'cash', bookReceiptNumber: `B${crypto.randomUUID().slice(0, 8)}` });
  const { rows: [{ n }] } = await pool.query(
    "SELECT COUNT(*)::int AS n FROM clinical_orders WHERE visit_id = $1 AND order_type = 'lab' AND status <> 'cancelled'", [ticket.visitId]);
  assert.strictEqual(n, 1, 'paying the ER batch does not open the lab request a second time');
});

test('the treasury voucher lists doctor and supplier balances', async () => {
  const doctors = await ok('/api/cashbox/doctors', 'cash');
  const consultant = doctors.find((d) => d.id === ids.consultant);
  assert.ok(consultant, 'the consultant can be paid');
  assert.strictEqual(Number(consultant.balance), 150, 'his share of the paid line is his balance');
  assert.strictEqual(Number(consultant.pending), 0);
  const providers = await ok('/api/cashbox/providers', 'cash');
  assert.ok(Array.isArray(providers));
  assert.ok(providers.every((p) => 'balance' in p && 'pending' in p));
});

test("a doctor's lab order on an ER patient reaches the lab at once and is billed on the ER account", async () => {
  const docUser = await auth.createUser({ username: `er_doc_${sfx}`, password, fullName: `د. طوارئ ${sfx}`, roles: ['doctor'] });
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: `er_doc_${sfx}`, password })
  });
  tok.doc = (await res.json()).token;
  const p = await ok('/api/patients', 'rec', { fullName: `مريض أمر ${sfx}`, phone: `012${sfx}4`, confirmNotDuplicate: true });
  const ticket = await ok('/api/er/tickets', 'nurse', { patientId: p.id, complaint: 'ألم', doctorId: docUser.id });
  const order = await call('/api/emr/orders', 'doc', {
    visitId: ticket.visitId, orderType: 'lab', items: [{ code: `ER-CBC-${sfx}`, name: 'CBC' }]
  });
  assert.strictEqual(order.status, 201, JSON.stringify(order.body));
  assert.strictEqual(order.body.status, 'paid', 'ready for the lab without payment at reception');
  const { rows } = await pool.query('SELECT service_id, note FROM encounter_charges WHERE er_ticket_id = $1', [ticket.id]);
  assert.deepStrictEqual(rows.map((r) => [r.service_id, r.note]), [[ids.labSvc, `order:${order.body.id}`]]);
  // An item that matches no catalog service keeps the old rule: it waits for payment
  const loose = await ok('/api/emr/orders', 'doc', { visitId: ticket.visitId, orderType: 'lab', items: [{ name: 'تحليل غير مسجل' }] });
  assert.strictEqual(loose.status, 'pending');
});

test("the patient file shows a nurse no invoices, amounts or debt; reception still sees them", async () => {
  const nurse = await ok(`/api/patients/${ids.patient}/timeline`, 'nurse');
  assert.strictEqual(nurse.financial, false);
  assert.strictEqual(nurse.header.outstanding, null);
  assert.strictEqual(nurse.summary.invoices, null);
  assert.deepStrictEqual(nurse.invoices || [], []);
  assert.ok(!(nurse.events || []).some((e) => e.type === 'invoice' || e.amount != null), 'no invoice events or amounts');
  const rec = await ok(`/api/patients/${ids.patient}/timeline`, 'rec');
  assert.strictEqual(rec.financial, true);
  assert.ok(rec.summary.invoices > 0, 'reception sees the invoices');
  assert.strictEqual(typeof rec.header.outstanding, 'number');
});

test('outpatient lab and X-ray: the departments first, the treasury when a department finishes the procedure', async () => {
  const xray = (await ok('/api/services', 'admin', { code: `XR-${sfx}`, nameAr: `أشعة صدر ${sfx}`, category: 'radiology', price: '200' })).id;
  const p = await ok('/api/patients', 'rec', { fullName: `مريض معمل وأشعة ${sfx}`, phone: `012${sfx}3`, confirmNotDuplicate: true });
  const inv = await ok('/api/invoices', 'rec', { patientId: p.id, items: [{ serviceId: ids.labSvc, quantity: 1 }, { serviceId: xray, quantity: 1 }] });
  assert.strictEqual(inv.status, 'draft');
  assert.strictEqual(inv.heldForService, true);
  const sent = async () => (await ok('/api/invoices?status=sent&limit=200', 'cash')).map((i) => i.id);
  assert.ok(!(await sent()).includes(inv.id));

  const radOrder = (await ok('/api/orders/worklist/radiology?status=paid', 'rad')).find((o) => o.patientId === p.id);
  const labOrder = (await ok('/api/orders/worklist/lab?status=paid', 'lab')).find((o) => o.patientId === p.id);
  assert.ok(radOrder && labOrder, 'both departments see the request before payment');

  // Saving a report or a result never sends the invoice by itself
  await ok('/api/radiology/reports', 'rad', { orderId: radOrder.id, modality: 'XRAY', bodyPart: 'صدر', findings: 'سليم', impression: 'سليم', finalize: true });
  await ok('/api/lab/samples', 'lab', { orderId: labOrder.id, sampleType: 'blood' });
  await ok('/api/lab/results', 'lab', { orderId: labOrder.id, tests: [{ name: 'CBC', value: '1' }] });
  assert.ok(!(await sent()).includes(inv.id), 'waits for the finish button');
  const done = await ok(`/api/orders/${radOrder.id}/send-to-cashier`, 'rad', {});
  assert.strictEqual(done.invoiceNumber, inv.invoiceNumber);
  assert.ok((await sent()).includes(inv.id), 'at the treasury once the procedure is finished');

  // A clinic visit is not held: it still goes straight to the treasury
  const clinic = await ok('/api/invoices', 'rec', { patientId: p.id, items: [{ serviceId: ids.erSvc, quantity: 1 }] });
  assert.strictEqual(clinic.status, 'sent');
});

test('the lab sends a request made before payment to the treasury with its own button', async () => {
  const p = await ok('/api/patients', 'rec', { fullName: `مريض زر الخزنة ${sfx}`, phone: `015${sfx}4`, confirmNotDuplicate: true });
  const inv = await ok('/api/invoices', 'rec', { patientId: p.id, items: [{ serviceId: ids.labSvc, quantity: 1 }] });
  assert.strictEqual(inv.status, 'draft');
  const order = (await ok('/api/orders/worklist/lab?status=paid', 'lab')).find((o) => o.patientId === p.id);
  assert.strictEqual(order.heldInvoiceNumber, inv.invoiceNumber);
  assert.strictEqual((await call(`/api/orders/${order.id}/send-to-cashier`, 'nurse', {})).status, 403);
  await ok('/api/lab/samples', 'lab', { orderId: order.id, sampleType: 'blood' });
  const sent = await ok(`/api/orders/${order.id}/send-to-cashier`, 'lab', {});
  assert.strictEqual(sent.invoiceNumber, inv.invoiceNumber);
  assert.ok((await ok('/api/invoices?status=sent&limit=200', 'cash')).some((i) => i.id === inv.id));
  assert.strictEqual((await call(`/api/orders/${order.id}/send-to-cashier`, 'lab', {})).status, 409);
  // Results can still be entered after the invoice went to the treasury (e.g. the next day)
  const again = (await ok('/api/orders/worklist/lab?status=paid,in_progress', 'lab')).find((o) => o.id === order.id);
  assert.strictEqual(again.heldInvoiceNumber, null);
  await ok('/api/lab/results', 'lab', { orderId: order.id, tests: [{ name: 'CBC', value: '2' }] });
});

test('radiology adds X-rays to an order as a new invoice for the treasury', async () => {
  const xray2 = (await ok('/api/services', 'admin', { code: `XR2-${sfx}`, nameAr: `أشعة ركبة ${sfx}`, category: 'radiology', price: '150' })).id;
  const p = await ok('/api/patients', 'rec', { fullName: `مريض أشعة إضافية ${sfx}`, phone: `018${sfx}5`, confirmNotDuplicate: true });
  const inv = await ok('/api/invoices', 'rec', { patientId: p.id, items: [{ serviceId: xray2, quantity: 1 }] });
  const order = (await ok('/api/orders/worklist/radiology?status=paid', 'rad')).find((o) => o.patientId === p.id);
  assert.strictEqual(order.heldInvoiceNumber, inv.invoiceNumber);
  assert.strictEqual((await call(`/api/radiology/orders/${order.id}/add-services`, 'rad', { items: [{ serviceId: ids.labSvc }] })).status, 400, 'radiology services only');
  const added = await ok(`/api/radiology/orders/${order.id}/add-services`, 'rad', { items: [{ serviceId: xray2 }] });
  assert.strictEqual(added.invoice.status, 'sent');
  const sent = (await ok('/api/invoices?status=sent&limit=200', 'cash')).map((i) => i.id);
  assert.ok(sent.includes(added.invoice.id) && !sent.includes(inv.id), 'the added X-ray is at the treasury, the first invoice still waits');
  await ok(`/api/orders/${order.id}/send-to-cashier`, 'rad', {});
  // The report is still written after both invoices went to the treasury
  await ok('/api/radiology/reports', 'rad', { orderId: order.id, modality: 'XRAY', bodyPart: 'ركبة', findings: 'سليم', impression: 'سليم', finalize: true });
});
