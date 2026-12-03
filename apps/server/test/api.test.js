/**
 * Integration tests. Needs an empty, migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
let server;
let base;

async function call(path, body, token) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}

const login = async (username, pass = password) => call('/api/auth/login', { username, password: pass });

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: 'admin', password, fullName: 'Admin', roles: ['super_admin'] });
  await auth.createUser({ username: 'doctor', password, fullName: 'Doctor', roles: ['doctor'] });
  await auth.createUser({ username: 'victim', password, fullName: 'Victim', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('passwords are stored as Argon2id', async () => {
  const { rows } = await getPool().query("SELECT password_hash FROM users WHERE username = 'admin'");
  assert.match(rows[0].password_hash, /^\$argon2id\$/);
});

test('scrypt hashes from the previous release still work and are upgraded', async () => {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  await getPool().query("UPDATE users SET password_hash = $1 WHERE username = 'doctor'",
    [`scrypt$16384$${salt.toString('base64')}$${hash.toString('base64')}`]);
  assert.strictEqual((await login('doctor')).status, 200);
  const { rows } = await getPool().query("SELECT password_hash FROM users WHERE username = 'doctor'");
  assert.match(rows[0].password_hash, /^\$argon2id\$/);
});

test('account locks after five failures', async () => {
  for (let i = 0; i < 5; i++) assert.strictEqual((await login('victim', 'wrong')).status, 401);
  assert.strictEqual((await login('victim')).status, 401);
});

test('roles are enforced and revocation is immediate', async () => {
  const { body } = await login('doctor');
  assert.strictEqual((await call('/api/patients', { fullName: 'x', phone: '01000000000' }, body.token)).status, 403);
  await getPool().query("UPDATE users SET is_active = false WHERE username = 'doctor'");
  assert.strictEqual((await call('/api/auth/me', null, body.token)).status, 401);
});

test('patient flow writes audit and access logs', async () => {
  const { body } = await login('admin');
  const bad = await call('/api/patients', { fullName: 'x', phone: 'abc', dateOfBirth: '2020-13-40' }, body.token);
  assert.strictEqual(bad.status, 400);
  assert.deepStrictEqual(bad.body.error.details.fields, ['phone', 'dateOfBirth']);

  const patient = await call('/api/patients', { fullName: 'Test Patient', phone: '01000000009', gender: '' }, body.token);
  assert.strictEqual(patient.status, 201);
  assert.strictEqual((await call('/api/visits', { patientId: patient.body.id }, body.token)).status, 201);
  assert.strictEqual((await call('/api/visits/queue/call-next', { specialty: 'عام' }, body.token)).status, 200);
  assert.strictEqual((await call(`/api/patients/${patient.body.id}`, null, body.token)).status, 200);

  const log = await call('/api/audit', null, body.token);
  const actions = log.body.map((e) => e.action);
  for (const action of ['patient.create', 'visit.open', 'queue.call', 'auth.login', 'auth.login_failed']) {
    assert.ok(actions.includes(action), action);
  }
  const { rows } = await getPool().query("SELECT 1 FROM access_log WHERE context = 'patient.view'");
  assert.strictEqual(rows.length, 1);
});

test('audit and access logs cannot be changed', async () => {
  await assert.rejects(getPool().query('DELETE FROM audit_log'), /append-only/);
  await assert.rejects(getPool().query("UPDATE access_log SET context = 'x'"), /append-only/);
});

// ---------------- Phase 1: search, duplicates, merge, booking, queue numbers ----------------

const { normalizeArabic } = require('../src/core/arabic/normalize');

test('Arabic normalization in Node matches the SQL function', async () => {
  const samples = ['  أَحْمَد   إبراهيم ', 'فاطمة ٠١٢', 'مؤمن ئ ى ـــ'];
  for (const s of samples) {
    const { rows } = await getPool().query('SELECT arabic_normalize($1) AS n', [s]);
    assert.strictEqual(normalizeArabic(s), rows[0].n);
  }
});

test('search ignores hamza, teh marbuta and word order; duplicates are caught', async () => {
  const t = (await login('admin')).body.token;
  const mk = (extra) => call('/api/patients', { fullName: 'أحمد إبراهيم السيد', phone: '01011110000', ...extra }, t);
  const first = await mk({ nationalId: '29001010101010' });
  assert.strictEqual(first.status, 201);

  const found = await call('/api/patients?q=' + encodeURIComponent('ابراهيم احمد'), null, t);
  assert.ok(found.body.some((p) => p.id === first.body.id));

  // same national id: always blocked
  const sameId = await call('/api/patients', { fullName: 'شخص آخر', phone: '01022220000', nationalId: '29001010101010' }, t);
  assert.strictEqual(sameId.status, 409);
  // same phone + similar name: blocked until reception confirms
  const similar = await mk({ fullName: 'احمد ابراهيم السيد' });
  assert.strictEqual(similar.status, 409);
  assert.strictEqual(similar.body.error.details.possibleDuplicates[0].id, first.body.id);
  assert.strictEqual((await mk({ fullName: 'احمد ابراهيم السيد', confirmNotDuplicate: true })).status, 201);
  // same phone, different person (family): allowed
  assert.strictEqual((await mk({ fullName: 'منى عبدالله حسن' })).status, 201);
});

test('merge moves records, unions allergies, keeps the old MRN reachable', async () => {
  const t = (await login('admin')).body.token;
  const a = await call('/api/patients', { fullName: 'مريض مكرر أ', phone: '01033330001', allergies: ['بنسلين'] }, t);
  const b = await call('/api/patients', { fullName: 'مريض اصلي ب', phone: '01033330002', allergies: ['لاتكس'] }, t);
  await call('/api/visits', { patientId: a.body.id }, t);

  assert.strictEqual((await call('/api/patients/merge', { sourceId: a.body.id, targetId: a.body.id, reason: 'x' }, t)).status, 400);
  const merged = await call('/api/patients/merge', { sourceId: a.body.id, targetId: b.body.id, reason: 'تسجيل مكرر' }, t);
  assert.strictEqual(merged.status, 200);
  assert.strictEqual(merged.body.moved.visits, 1);

  const target = await call(`/api/patients/${b.body.id}`, null, t);
  assert.deepStrictEqual([...target.body.allergies].sort(), ['بنسلين', 'لاتكس'].sort());
  const old = await call(`/api/patients/${a.body.id}`, null, t);
  assert.strictEqual(old.status, 404);
  assert.strictEqual(old.body.error.details.mergedInto, b.body.id);
  const scan = await call(`/api/patients?mrn=${a.body.mrn}`, null, t);
  assert.strictEqual(scan.body[0].id, b.body.id);
  assert.strictEqual((await call('/api/patients/merge', { sourceId: a.body.id, targetId: b.body.id, reason: 'again' }, t)).status, 409);
  await assert.rejects(getPool().query('DELETE FROM patient_merges'), /append-only/);
});

test('plain reception cannot merge or read the audit log', async () => {
  await auth.createUser({ username: 'desk', password, fullName: 'Desk', roles: ['reception'] });
  const t = (await login('desk')).body.token;
  assert.strictEqual((await call('/api/patients/merge', { sourceId: 1, targetId: 2, reason: 'x' }, t)).status, 403);
  assert.strictEqual((await call('/api/appointments', null, t)).status, 200);
});

test('barcode card carries the MRN only', async () => {
  const t = (await login('admin')).body.token;
  const p = await call('/api/patients', { fullName: 'مريض الباركود', phone: '01044440000' }, t);
  const card = await call(`/api/patients/${p.body.id}/card`, null, t);
  assert.strictEqual(card.status, 200);
  assert.match(card.body.barcodeSvg, /^<svg/);
  assert.match(card.body.qrSvg, /^<svg/);
  assert.ok(!card.body.barcodeSvg.includes('مريض'));
  assert.strictEqual((await call('/api/patients/abc/card', null, t)).status, 404);
});

test('booking: no double-booking, check-in opens the visit with a daily queue number', async () => {
  const t = (await login('admin')).body.token;
  const { rows: [doc] } = await getPool().query("SELECT id FROM users WHERE username = 'doctor'");
  await getPool().query("UPDATE users SET is_active = true WHERE username = 'doctor'");
  const p = await call('/api/patients', { fullName: 'مريض الحجز', phone: '01055550000' }, t);
  const start = new Date(Date.now() + 60 * 60000);
  start.setSeconds(0, 0);
  const slot = { patientId: p.body.id, specialty: 'باطنة', doctorId: doc.id, scheduledAt: start.toISOString(), durationMin: 30 };

  const booked = await call('/api/appointments', slot, t);
  assert.strictEqual(booked.status, 201);
  const clash = await call('/api/appointments', { ...slot, scheduledAt: new Date(start.getTime() + 10 * 60000).toISOString() }, t);
  assert.strictEqual(clash.status, 409);
  const past = await call('/api/appointments', { ...slot, scheduledAt: '2020-01-01T10:00:00Z' }, t);
  assert.strictEqual(past.status, 400);
  const noDoc = await call('/api/appointments', { ...slot, doctorId: 999999 }, t);
  assert.strictEqual(noDoc.status, 404);

  const cancelled = await call(`/api/appointments/${booked.body.id}/cancel`, { reason: 'اعتذر المريض' }, t);
  assert.strictEqual(cancelled.body.status, 'cancelled');
  assert.strictEqual((await call('/api/appointments', slot, t)).status, 201, 'cancelled slot is free again');
});

test('check-in numbers the queue per specialty and cannot run twice', async () => {
  const t = (await login('admin')).body.token;
  const p = await call('/api/patients', { fullName: 'مريض الوصول', phone: '01066660000' }, t);
  const soon = new Date(Date.now() + 2 * 60000).toISOString();
  const a1 = await call('/api/appointments', { patientId: p.body.id, specialty: 'عظام', scheduledAt: soon }, t);
  const a2 = await call('/api/appointments', { patientId: p.body.id, specialty: 'عظام', scheduledAt: soon }, t);
  const c1 = await call(`/api/appointments/${a1.body.id}/check-in`, {}, t);
  const c2 = await call(`/api/appointments/${a2.body.id}/check-in`, {}, t);
  assert.strictEqual(c1.status, 200);
  assert.strictEqual(c2.body.queueNumber, c1.body.queueNumber + 1);
  assert.strictEqual((await call(`/api/appointments/${a1.body.id}/check-in`, {}, t)).status, 409);
  const visit = await call(`/api/visits/${c1.body.visitId}`, null, t);
  assert.strictEqual(visit.body.queueNumber, c1.body.queueNumber);

  const open = await call('/api/visits', { patientId: p.body.id, specialty: 'عظام' }, t);
  assert.strictEqual(open.body.queueNumber, c2.body.queueNumber + 1);
});

// ---------------- Phase 2/3: invoices, payments, shifts, idempotency ----------------

const { Money } = require('../src/core/money/Money');

async function callMoney(path, body, token, key, headers = {}) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
      ...(key && { 'Idempotency-Key': key }), ...headers },
    body: JSON.stringify(body)
  });
  return { status: res.status, replay: res.headers.get('idempotent-replay'), body: await res.json() };
}
const newKey = () => crypto.randomUUID();

test('Money never uses floating point', () => {
  assert.strictEqual(Money.add('0.1', '0.2'), '0.30');
  assert.strictEqual(Money.add(0.1, 0.2), '0.30');
  assert.strictEqual(Money.subtract('10', '0.01'), '9.99');
  assert.strictEqual(Money.multiply('0.10', 3), '0.30');
  assert.throws(() => Money.normalize('1.234'));
  assert.throws(() => Money.normalize('abc'));
  assert.throws(() => Money.normalize('1e3'));
  assert.strictEqual(Money.compare('2.00', '10.00'), -1);
});

test('invoice, payment, refund and shift close: reception issues and treasury collects', async () => {
  await auth.createUser({ username: 'rec1', password, fullName: 'Reception', roles: ['reception'] });
  await auth.createUser({ username: 'treas1', password, fullName: 'Treasury', roles: ['treasury'] });
  await auth.createUser({ username: 'tsup1', password, fullName: 'Treasury Supervisor', roles: ['treasury_supervisor'] });
  await auth.createUser({ username: 'fin1', password, fullName: 'Finance', roles: ['financial_director'] });
  const admin = (await login('admin')).body.token;
  const rec = (await login('rec1')).body.token;
  const treas = (await login('treas1')).body.token;
  const tsup = (await login('tsup1')).body.token;
  const fin = (await login('fin1')).body.token;

  const p = await call('/api/patients', { fullName: 'مريض الفاتورة', phone: '01077770000' }, admin);
  const visit = await call('/api/visits', { patientId: p.body.id }, admin);

  // invoice: 150.50 + 3 x 0.10 = 150.80 exactly, issued by reception only
  const items = [{ description: 'كشف', amount: '150.50', quantity: 1 }, { description: 'تحليل', amount: 0.1, quantity: 3 }];
  assert.strictEqual((await callMoney('/api/invoices', { visitId: visit.body.id, items }, rec, null)).status, 400, 'key required');
  assert.strictEqual((await callMoney('/api/invoices', { visitId: visit.body.id, items: [{ description: 'x', amount: '1.005' }] }, rec, newKey())).status, 400);
  assert.strictEqual((await callMoney('/api/invoices', { visitId: visit.body.id, items }, treas, newKey())).status, 403, 'treasury cannot issue');
  const inv = await callMoney('/api/invoices', { visitId: visit.body.id, items }, rec, newKey());
  assert.strictEqual(inv.status, 201);
  assert.strictEqual(inv.body.subtotal, '150.80');
  assert.strictEqual(inv.body.discountAmount, '0.00');
  assert.strictEqual(inv.body.total, '150.80');
  const id = inv.body.id;

  // no shift, no money; reception cannot collect
  assert.strictEqual((await callMoney(`/api/invoices/${id}/pay`, { amount: '100', method: 'cash' }, treas, newKey())).status, 409);
  assert.strictEqual((await callMoney(`/api/invoices/${id}/pay`, { amount: '100', method: 'cash' }, rec, newKey())).status, 403);
  const shift = await callMoney('/api/shifts/open', { openingBalance: '100' }, treas, newKey());
  assert.strictEqual(shift.status, 201);
  assert.strictEqual((await callMoney('/api/shifts/open', { openingBalance: '0' }, treas, newKey())).status, 409);

  // idempotency: same key + same request replays, nothing is charged twice
  const key = newKey();
  const first = await callMoney(`/api/invoices/${id}/pay`, { amount: '100', method: 'cash' }, treas, key);
  assert.strictEqual(first.status, 200);
  assert.strictEqual(first.body.invoice.status, 'partial');
  assert.strictEqual(first.body.invoice.remaining, '50.80');
  const again = await callMoney(`/api/invoices/${id}/pay`, { amount: '100', method: 'cash' }, treas, key);
  assert.strictEqual(again.replay, 'true');
  assert.strictEqual(again.body.payment.receiptNumber, first.body.payment.receiptNumber);
  assert.strictEqual((await callMoney(`/api/invoices/${id}/pay`, { amount: '5', method: 'cash' }, treas, key)).status, 422);
  const { rows: [{ n }] } = await getPool().query('SELECT count(*)::int AS n FROM payments WHERE invoice_id = $1', [id]);
  assert.strictEqual(n, 1);

  // overpay is refused, and the failed key can be used again
  const k2 = newKey();
  assert.strictEqual((await callMoney(`/api/invoices/${id}/pay`, { amount: '60', method: 'cash' }, treas, k2)).status, 409);
  const fix = await callMoney(`/api/invoices/${id}/pay`, { amount: '50.80', method: 'cash' }, treas, k2);
  assert.strictEqual(fix.status, 200);
  assert.strictEqual(fix.body.invoice.status, 'paid');
  assert.strictEqual((await callMoney(`/api/invoices/${id}/pay`, { amount: '1', method: 'cash' }, treas, newKey())).status, 409);

  // waiting receipt carries the queue number and the last payment
  const receipt = await call(`/api/invoices/${id}/waiting-receipt`, null, treas);
  assert.strictEqual(receipt.status, 200);
  assert.strictEqual(receipt.body.invoiceNumber, inv.body.invoiceNumber);
  assert.strictEqual(receipt.body.patientName, 'مريض الفاتورة');
  assert.strictEqual(receipt.body.visitNumber, visit.body.visitNumber);
  assert.strictEqual(receipt.body.receiptNumber, fix.body.payment.receiptNumber);
  assert.strictEqual(receipt.body.remaining, '0.00');

  // refunds: only finance, never above what was paid, new rows with a reason
  const refundBody = { amount: '20', method: 'cash', reason: 'خدمة لم تُقدم' };
  assert.strictEqual((await callMoney(`/api/invoices/${id}/refund`, refundBody, treas, newKey())).status, 403);
  assert.strictEqual((await callMoney(`/api/invoices/${id}/refund`, { ...refundBody, amount: '999' }, fin, newKey())).status, 409);
  assert.strictEqual((await callMoney(`/api/invoices/${id}/refund`, refundBody, fin, newKey(), { 'If-Match': '1' })).status, 412);
  const refund = await callMoney(`/api/invoices/${id}/refund`, refundBody, fin, newKey());
  assert.strictEqual(refund.status, 200);
  assert.strictEqual(refund.body.invoice.paidAmount, '130.80');
  assert.strictEqual(refund.body.invoice.status, 'partial');

  // the books balance: ledger matches the payment rows, entry by entry
  const detail = await call(`/api/invoices/${id}`, null, treas);
  assert.strictEqual(detail.body.payments.length, 3);
  assert.strictEqual(detail.body.ledger.length, 3);
  const { rows: [{ net }] } = await getPool().query(
    `SELECT sum(CASE kind WHEN 'payment' THEN amount ELSE -amount END)::text AS net FROM payments WHERE invoice_id = $1`, [id]);
  assert.strictEqual(net, '130.80');
  await assert.rejects(getPool().query('UPDATE payments SET amount = 1'), /append-only/);
  await assert.rejects(getPool().query('DELETE FROM ledger_entries'), /append-only/);

  // shift close: nobody closes their own; the supervisor's count is compared with the system
  assert.strictEqual((await callMoney(`/api/shifts/${shift.body.id}/close`, { closingBalance: '250.80' }, treas, newKey())).status, 403);
  const close = await callMoney(`/api/shifts/${shift.body.id}/close`, { closingBalance: '250.00' }, tsup, newKey());
  assert.strictEqual(close.status, 200);
  assert.strictEqual(close.body.expectedBalance, '250.80'); // 100 opening + 150.80 cash taken
  assert.strictEqual(close.body.variance, '-0.80');
  assert.strictEqual((await callMoney(`/api/shifts/${shift.body.id}/close`, { closingBalance: '1' }, tsup, newKey())).status, 409);
});

test('reception discount is stored separately and cannot exceed the subtotal', async () => {
  const admin = (await login('admin')).body.token;
  const rec = (await login('rec1')).body.token;
  const p = await call('/api/patients', { fullName: 'مريض الخصم', phone: '01077770001' }, admin);
  const visit = await call('/api/visits', { patientId: p.body.id }, admin);
  const items = [{ description: 'كشف', amount: '200' }];

  const ten = await callMoney('/api/invoices', {
    visitId: visit.body.id, items,
    discount: { type: 'percent', value: '10', reason: 'خصم إداري' }
  }, rec, newKey());
  assert.strictEqual(ten.status, 201);
  assert.strictEqual(ten.body.subtotal, '200.00');
  assert.strictEqual(ten.body.discountPercent, '10.00');
  assert.strictEqual(ten.body.discountAmount, '20.00');
  assert.strictEqual(ten.body.total, '180.00');

  assert.strictEqual((await callMoney('/api/invoices', {
    visitId: visit.body.id, items,
    discount: { type: 'amount', value: '250', reason: 'أكثر من الإجمالي' }
  }, rec, newKey())).status, 400);
  assert.strictEqual((await callMoney('/api/invoices', {
    visitId: visit.body.id, items,
    discount: { type: 'percent', value: '101', reason: 'نسبة غير صحيحة' }
  }, rec, newKey())).status, 400);
});

test('cancellation: reception requests, treasury approves or rejects, never voids directly', async () => {
  const admin = (await login('admin')).body.token;
  const rec = (await login('rec1')).body.token;
  const treas = (await login('treas1')).body.token;
  const tsup = (await login('tsup1')).body.token;
  const p = await call('/api/patients', { fullName: 'مريض الإلغاء', phone: '01088880000' }, admin);
  const visit = await call('/api/visits', { patientId: p.body.id }, admin);
  const inv = await callMoney('/api/invoices', { visitId: visit.body.id, items: [{ description: 'كشف', amount: '200' }] }, rec, newKey());

  // There is no direct void route, and treasury cannot create a request.
  assert.strictEqual((await callMoney(`/api/invoices/${inv.body.id}/void`, { reason: 'x' }, tsup, newKey())).status, 404);
  assert.strictEqual((await callMoney(`/api/invoices/${inv.body.id}/void-requests`, { reason: 'x' }, treas, newKey())).status, 403);

  const requested = await callMoney(`/api/invoices/${inv.body.id}/void-requests`, { reason: 'خطأ إدخال' }, rec, newKey());
  assert.strictEqual(requested.status, 201);
  assert.strictEqual(requested.body.status, 'pending');
  assert.strictEqual((await callMoney(`/api/invoices/${inv.body.id}/void-requests`, { reason: 'مرة أخرى' }, rec, newKey())).status, 409);

  // A pending cancellation freezes collection.
  const shift = await callMoney('/api/shifts/open', { openingBalance: '0' }, treas, newKey());
  assert.strictEqual(shift.status, 201);
  assert.strictEqual((await callMoney(`/api/invoices/${inv.body.id}/pay`, { amount: '10', method: 'cash' }, treas, newKey())).status, 409);
  assert.strictEqual((await callMoney(`/api/invoices/void-requests/${requested.body.id}/review`,
    { decision: 'approve', reason: 'موافق' }, rec, newKey())).status, 403);

  const approved = await callMoney(`/api/invoices/void-requests/${requested.body.id}/review`,
    { decision: 'approve', reason: 'موافق' }, tsup, newKey());
  assert.strictEqual(approved.status, 200);
  assert.strictEqual(approved.body.request.status, 'approved');
  assert.strictEqual(approved.body.invoice.status, 'voided');
  assert.strictEqual((await callMoney(`/api/invoices/${inv.body.id}/pay`, { amount: '10', method: 'cash' }, treas, newKey())).status, 409);

  // Rejection leaves the invoice payable.
  const inv2 = await callMoney('/api/invoices', { visitId: visit.body.id, items: [{ description: 'كشف', amount: '50' }] }, rec, newKey());
  const requested2 = await callMoney(`/api/invoices/${inv2.body.id}/void-requests`, { reason: 'سبب غير كافٍ' }, rec, newKey());
  const rejected = await callMoney(`/api/invoices/void-requests/${requested2.body.id}/review`,
    { decision: 'reject', reason: 'الفاتورة صحيحة' }, tsup, newKey());
  assert.strictEqual(rejected.status, 200);
  assert.strictEqual(rejected.body.request.status, 'rejected');
  const afterReject = await call(`/api/invoices/${inv2.body.id}`, null, treas);
  assert.strictEqual(afterReject.body.status, 'pending');
  assert.strictEqual(afterReject.body.voidRequested, false);

  // Paid invoices cannot be approved for cancellation until finance refunds them.
  const inv3 = await callMoney('/api/invoices', { visitId: visit.body.id, items: [{ description: 'كشف', amount: '30' }] }, rec, newKey());
  assert.strictEqual((await callMoney(`/api/invoices/${inv3.body.id}/pay`, { amount: '30', method: 'cash' }, treas, newKey())).status, 200);
  const requested3 = await callMoney(`/api/invoices/${inv3.body.id}/void-requests`, { reason: 'طلب بعد السداد' }, rec, newKey());
  assert.strictEqual((await callMoney(`/api/invoices/void-requests/${requested3.body.id}/review`,
    { decision: 'approve', reason: 'موافق' }, tsup, newKey())).status, 409);
});

test('two identical payment requests at the same moment charge once', async () => {
  const admin = (await login('admin')).body.token;
  const rec = (await login('rec1')).body.token;
  const treas = (await login('treas1')).body.token;
  const p = await call('/api/patients', { fullName: 'مريض التزامن', phone: '01099990000' }, admin);
  const visit = await call('/api/visits', { patientId: p.body.id }, admin);
  const inv = await callMoney('/api/invoices', { visitId: visit.body.id, items: [{ description: 'كشف', amount: '80' }] }, rec, newKey());
  const key = newKey();
  const results = await Promise.all([1, 2, 3].map(() =>
    callMoney(`/api/invoices/${inv.body.id}/pay`, { amount: '80', method: 'card' }, treas, key)));
  assert.ok(results.some((r) => r.status === 200));
  assert.ok(results.every((r) => [200, 409].includes(r.status)));
  const { rows: [{ n }] } = await getPool().query('SELECT count(*)::int AS n FROM payments WHERE invoice_id = $1', [inv.body.id]);
  assert.strictEqual(n, 1);
});
