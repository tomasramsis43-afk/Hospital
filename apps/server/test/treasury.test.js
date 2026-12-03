/** Integration coverage for the owner-approved reception -> treasury workflow.
 * Requires a migrated PostgreSQL database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
const password = 'Treasury-test-password-123';
let server;
let base;
let tokens = {};
let ids = {};

async function call(path, body, token, key) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'Idempotency-Key': key } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() };
}
const login = async (username) => {
  const result = await call('/api/auth/login', { username, password });
  assert.equal(result.status, 200);
  return result.body.token;
};
const key = () => crypto.randomUUID();

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'treasury integration tests require PostgreSQL');
  await auth.createUser({ username: `admin_${suffix}`, password, fullName: 'Test Admin', roles: ['super_admin'] });
  await auth.createUser({ username: `reception_${suffix}`, password, fullName: 'Test Reception', roles: ['reception'] });
  await auth.createUser({ username: `treasury_${suffix}`, password, fullName: 'Test Treasury', roles: ['treasury'] });
  await auth.createUser({ username: `supervisor_${suffix}`, password, fullName: 'Test Treasury Supervisor', roles: ['treasury_supervisor'] });
  await auth.createUser({ username: `doctor_${suffix}`, password, fullName: 'Test Doctor', roles: ['doctor'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login(`admin_${suffix}`);
  tokens.reception = await login(`reception_${suffix}`);
  tokens.treasury = await login(`treasury_${suffix}`);
  tokens.supervisor = await login(`supervisor_${suffix}`);
  const doctor = await getPool().query('SELECT id FROM users WHERE username=$1', [`doctor_${suffix}`]);
  ids.doctor = doctor.rows[0].id;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (!isDatabaseMock()) await getPool().end();
});

test('management owns service prices and reception cannot submit client prices', async () => {
  const service = await call('/api/services', {
    code: `CONSULT_${suffix}`, nameAr: 'كشف تجريبي', nameEn: 'Test consultation',
    department: 'باطنة', price: '250.00'
  }, tokens.admin);
  assert.equal(service.status, 201);
  ids.service = service.body.id;

  const policy = await call('/api/discount-policies', {
    code: `DISC_${suffix}`, nameAr: 'خصم تجريبي', discountType: 'percent',
    discountValue: '10.00', maxDiscountAmount: '30.00'
  }, tokens.admin);
  assert.equal(policy.status, 201);
  ids.policy = policy.body.id;

  const patient = await call('/api/patients', {
    fullName: 'مريض اختبار الخزينة', phone: `+9665${crypto.randomInt(10000000, 99999999)}`
  }, tokens.admin);
  assert.equal(patient.status, 201);
  ids.patient = patient.body.id;

  const intake = await call('/api/intake', {
    patientId: ids.patient, specialty: 'باطنة', doctorId: ids.doctor,
    serviceId: ids.service, quantity: 1, discountPolicyId: ids.policy
  }, tokens.reception, key());
  assert.equal(intake.status, 201);
  ids.invoice = intake.body.invoice.id;
  ids.visit = intake.body.visit.id;
  assert.equal(intake.body.invoice.subtotal, '250.00');
  assert.equal(intake.body.invoice.discountTotal, '25.00');
  assert.equal(intake.body.invoice.total, '225.00');
  assert.equal(intake.body.visit.queueStatus, 'awaiting_payment');

  const queue = await call('/api/visits/open', undefined, tokens.reception);
  assert.ok(!queue.body.some(v => v.id === intake.body.visit.id), 'unpaid visit must not enter clinical queue');

  const forged = await call('/api/invoices', {
    visitId: intake.body.visit.id, items: [{ description: 'Forged', amount: '0.01', quantity: 1 }]
  }, tokens.reception, key());
  assert.equal(forged.status, 400, 'client-supplied prices must be rejected');
});

test('only Treasury collects; receipt cancellation requires reception request and supervisor approval', async () => {
  const forbidden = await call(`/api/invoices/${ids.invoice}/pay`, {
    amount: '225.00', method: 'cash'
  }, tokens.admin, key());
  assert.equal(forbidden.status, 403, 'super-admin is not a treasury collector');

  const open = await call('/api/shifts/open', { openingBalance: '100.00' }, tokens.treasury, key());
  assert.equal(open.status, 201);

  const paid = await call(`/api/invoices/${ids.invoice}/pay`, {
    amount: '225.00', method: 'cash'
  }, tokens.treasury, key());
  assert.equal(paid.status, 200);
  ids.payment = paid.body.payment.id;
  assert.ok(paid.body.payment.receiptNumber);

  const queue = await call('/api/visits/open', undefined, tokens.reception);
  assert.ok(queue.body.some(v => v.id === ids.visit), 'paid visit is released to the queue');

  const request = await call(`/api/receipts/${ids.payment}/cancellation-request`,
    { reason: 'طلب إلغاء تجريبي من الاستقبال' }, tokens.reception, key());
  assert.equal(request.status, 201);
  ids.request = request.body.id;

  const treasuryDecision = await call(`/api/receipt-cancellation-requests/${ids.request}/decision`,
    { decision: 'approve', reason: 'محاولة اعتماد من موظف خزينة عادي' }, tokens.treasury, key());
  assert.equal(treasuryDecision.status, 403, 'ordinary treasury user cannot approve cancellations');

  await call('/api/shifts/open', { openingBalance: '0' }, tokens.supervisor, key()).then(r => assert.equal(r.status, 201));
  const approved = await call(`/api/receipt-cancellation-requests/${ids.request}/decision`,
    { decision: 'approve', reason: 'تمت المراجعة واعتماد الإلغاء' }, tokens.supervisor, key());
  assert.equal(approved.status, 200);
  assert.equal(approved.body.status, 'approved');
  assert.ok(approved.body.refundPaymentId);

  const invoice = await call(`/api/invoices/${ids.invoice}`, undefined, tokens.reception);
  assert.equal(invoice.status, 200);
  assert.equal(invoice.body.paidAmount, '0.00');
  assert.equal(invoice.body.payments.filter(p => p.kind === 'payment').length, 1,
    'original receipt remains immutable');
  assert.equal(invoice.body.payments.filter(p => p.kind === 'refund').length, 1,
    'approval creates a separate refund movement');
});

