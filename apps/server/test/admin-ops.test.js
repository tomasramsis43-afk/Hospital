/**
 * Administrative operations (/api/admin-ops): registers, actions, area reports and the entries they post.
 * Requires a migrated DATABASE_URL (skips on the mock DB).
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Admin-ops-12345';
const sfx = Date.now().toString(36);
const names = {
  director: ['admin_director'], nurse: ['nurse'], reception: ['reception'], accountant: ['accountant'],
  engineer: ['facility_engineer'], services: ['services_supervisor'], security: ['security_officer'], gm: ['general_manager'], store: ['storekeeper']
};
let server, base, pool;
const tokens = {};
const ids = {};

async function call(path, { token = tokens.director, method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${base}/api/admin-ops${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const ok = async (path, opts, status) => {
  const r = await call(path, opts);
  assert.equal(r.status, status || (opts?.method === 'POST' ? 201 : 200), `${opts?.method || 'GET'} ${path}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const post = (path, body, token, status) => ok(path, { method: 'POST', body, token }, status);
const act = (path, body, token) => ok(path, { method: 'POST', body, token }, 200);
const cairoDay = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + offset * 86400000));
const firstOfMonth = (monthsBack) => {
  const [y, m] = cairoDay().split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 - monthsBack, 1)).toISOString().slice(0, 10);
};
const journalOf = async (id) => (await pool.query(
  'SELECT account_code, debit::text, credit::text FROM journal_lines WHERE entry_id = $1 ORDER BY account_code', [id])).rows;

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  const auth = require('../src/modules/auth/auth.service');
  for (const [k, roles] of Object.entries(names)) {
    await auth.createUser({ username: `ops_${k}_${sfx}`, password, fullName: `Ops ${k}`, roles });
  }
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const k of Object.keys(names)) {
    const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ username: `ops_${k}_${sfx}`, password }) });
    const body = await r.json();
    assert.equal(r.status, 200, JSON.stringify(body));
    tokens[k] = body.token;
  }
  const dept = async (code) => (await pool.query(
    'INSERT INTO departments (branch_id, code, name_ar) VALUES (1, $1, $2) RETURNING id', [`OPS-${code}-${sfx}`, `قسم ${code} ${sfx}`])).rows[0].id;
  ids.deptA = await dept('A'); ids.deptB = await dept('B'); ids.deptC = await dept('C');
  ids.employee = (await pool.query(
    `INSERT INTO employees (employee_code, full_name, department, branch_id) VALUES ($1, $2, 'الإدارة', 1) RETURNING id`,
    [`OPS-E-${sfx}`, `أمين عهدة ${sfx}`])).rows[0].id;
});

test.after(async () => {
  if (server) server.close();
  if (pool) await pool.end().catch(() => {});
});

const skip = (t) => (isDatabaseMock() || !base ? (t.skip('requires real DATABASE_URL'), true) : false);

test('permissions: anyone can report a fault, only maintenance assigns it', async (t) => {
  if (skip(t)) return;
  assert.equal((await call('/work-orders', { token: null })).status, 401);
  const wo = await post('/work-orders', { title: `تسريب مياه ${sfx}`, category: 'plumbing', priority: 'urgent', departmentId: ids.deptA }, tokens.nurse);
  assert.match(wo.number, /^WO\d{6}$/);
  assert.equal(wo.status, 'open');
  assert.equal(wo.departmentIdName, `قسم A ${sfx}`);
  assert.equal((await call(`/work-orders/${wo.id}/assign`, { method: 'POST', body: { assignee: 'فني' }, token: tokens.nurse })).status, 403);
  assert.equal((await call('/pm-plans', { token: tokens.reception })).status, 403);
  assert.equal((await call('/visitors', { token: tokens.nurse })).status, 403);
  // The schema shows the nurse no actions on work orders, and the engineer all of them.
  const nurseSchema = await ok('/schema/work-orders', { token: tokens.nurse });
  assert.equal(nurseSchema.canCreate, true);
  assert.deepEqual(nurseSchema.actions, []);
  const engSchema = await ok('/schema/work-orders', { token: tokens.engineer });
  assert.ok(engSchema.actions.some((a) => a.name === 'assign'));
  // Values are checked against the declaration.
  assert.equal((await call('/work-orders', { method: 'POST', body: { title: 'x', category: 'magic' }, token: tokens.nurse })).status, 400);
  assert.equal((await call('/work-orders', { method: 'POST', body: { category: 'other' }, token: tokens.nurse })).status, 400);
  assert.equal((await call('/work-orders', { method: 'POST', body: { title: 'x', departmentId: 999999999 }, token: tokens.nurse })).status, 400);
  assert.equal((await call('/no-such-register')).status, 404);
});

test('work order lifecycle stamps the times and locks when closed', async (t) => {
  if (skip(t)) return;
  const wo = await post('/work-orders', { title: `عطل تكييف ${sfx}`, category: 'hvac' }, tokens.engineer);
  assert.equal((await call(`/work-orders/${wo.id}/close`, { method: 'POST', token: tokens.engineer })).status, 409);
  await act(`/work-orders/${wo.id}/assign`, { assignee: 'م. أحمد' }, tokens.engineer);
  const started = await act(`/work-orders/${wo.id}/start`, {}, tokens.engineer);
  assert.equal(started.status, 'in_progress');
  assert.ok(started.assignedAt && started.startedAt);
  assert.equal((await call(`/work-orders/${wo.id}/complete`, { method: 'POST', body: {}, token: tokens.engineer })).status, 400);
  const done = await act(`/work-orders/${wo.id}/complete`, { resolution: 'تغيير الكمبروسر', cost: '1500.50' }, tokens.engineer);
  assert.equal(done.status, 'completed');
  assert.equal(done.cost, '1500.50');
  assert.equal(typeof done.responseMinutes, 'number');
  assert.equal(typeof done.repairMinutes, 'number');
  const closed = await act(`/work-orders/${wo.id}/close`, {}, tokens.engineer);
  assert.equal(closed.status, 'closed');
  assert.equal((await call(`/work-orders/${wo.id}`, { method: 'PATCH', body: { title: 'x' }, token: tokens.engineer })).status, 409);
  assert.equal((await call(`/work-orders/${wo.id}/cancel`, { method: 'POST', body: { cancelReason: 'x' }, token: tokens.engineer })).status, 409);
  assert.equal((await call(`/work-orders/${wo.id}`, { method: 'DELETE', token: tokens.engineer })).status, 403);
  // Completing straight from open stamps the missing times too.
  const quick = await post('/work-orders', { title: `لمبة ${sfx}`, category: 'electrical' }, tokens.engineer);
  const q = await act(`/work-orders/${quick.id}/complete`, { resolution: 'تغيير' }, tokens.engineer);
  assert.ok(q.assignedAt && q.startedAt && q.completedAt);
});

test('preventive maintenance: late execution counts against compliance and moves the next date', async (t) => {
  if (skip(t)) return;
  const late = await post('/pm-plans', { title: `مولد ${sfx}`, category: 'electrical', frequencyDays: 30, nextDue: cairoDay(-3) }, tokens.engineer);
  const onTime = await post('/pm-plans', { title: `مصعد ${sfx}`, category: 'elevator', frequencyDays: 7, nextDue: cairoDay(2) }, tokens.engineer);
  const r1 = await act(`/pm-plans/${late.id}/execute`, { doneOn: cairoDay(), performedBy: 'فني' }, tokens.engineer);
  assert.equal(r1.nextDue, cairoDay(30));
  await act(`/pm-plans/${onTime.id}/execute`, {}, tokens.engineer);
  assert.equal((await call(`/pm-plans/${late.id}/execute`, { method: 'POST', body: { doneOn: cairoDay(5) }, token: tokens.engineer })).status, 400);
  const ex = await ok(`/pm-executions?planId=${late.id}`, { token: tokens.engineer });
  assert.equal(ex.length, 1);
  assert.equal(ex[0].onTime, false);
  assert.equal(ex[0].dueDate, cairoDay(-3));
  const rep = await ok(`/reports/maintenance?from=${cairoDay(-5)}&to=${cairoDay(5)}`, { token: tokens.engineer });
  assert.ok(rep.pm.done >= 2);
  assert.ok(rep.pm.onTime >= 1);
  assert.ok(rep.pm.compliancePct < 100);
  assert.equal(typeof rep.workOrders.reported, 'number');
});

test('complaints: resolution time and SLA in the report', async (t) => {
  if (skip(t)) return;
  const c = await post('/complaints', { kind: 'complaint', category: 'waiting', description: `انتظار طويل ${sfx}`, departmentId: ids.deptB }, tokens.reception);
  assert.match(c.number, /^CMP/);
  assert.equal((await call(`/complaints/${c.id}/resolve`, { method: 'POST', body: { resolution: 'x' }, token: tokens.reception })).status, 403);
  await act(`/complaints/${c.id}/assign`, { assignedTo: 'مدير الاستقبال' });
  const res = await act(`/complaints/${c.id}/resolve`, { resolution: 'تم الاعتذار وتنظيم الدور' });
  assert.equal(res.status, 'resolved');
  assert.equal(typeof res.resolutionHours, 'number');
  const closed = await act(`/complaints/${c.id}/close`, { satisfaction: 4 });
  assert.equal(closed.satisfaction, 4);
  assert.equal((await call(`/complaints/${c.id}/close`, { method: 'POST', body: { satisfaction: 9 } })).status, 400);
  const rep = await ok('/reports/complaints');
  assert.ok(rep.complaints >= 1 && rep.resolved >= 1);
  assert.ok(rep.byCategory.some((x) => x.category === 'waiting'));
});

test('staff who only record complaints see their own, not everyone\'s', async (t) => {
  if (skip(t)) return;
  const mine = await post('/complaints', { kind: 'complaint', party: 'staff', description: `شكوى من زميل ${sfx}` }, tokens.reception);
  const other = await post('/complaints', { kind: 'complaint', party: 'staff', description: `شكوى تمريض ${sfx}` }, tokens.nurse);
  const seen = await ok('/complaints', { token: tokens.reception });
  assert.ok(seen.some((c) => c.id === mine.id));
  assert.ok(!seen.some((c) => c.id === other.id));
  assert.equal((await call(`/complaints/${other.id}`, { token: tokens.reception })).status, 404);
  assert.equal((await call(`/complaints/${mine.id}`, { token: tokens.reception })).status, 200);
  // Those who handle complaints see them all.
  const all = await ok('/complaints');
  assert.ok(all.some((c) => c.id === mine.id) && all.some((c) => c.id === other.id));
  assert.equal((await call(`/complaints/${other.id}`, { token: tokens.gm })).status, 200);
});

test('security: visitor check-out and incidents', async (t) => {
  if (skip(t)) return;
  const v = await post('/visitors', { visitorName: `زائر ${sfx}`, purpose: 'patient_visit', host: 'غرفة 12' }, tokens.security);
  assert.equal(v.status, 'in');
  const out = await act(`/visitors/${v.id}/checkout`, {}, tokens.security);
  assert.equal(out.status, 'out');
  assert.ok(out.checkOutAt);
  const inc = await post('/security-incidents', { type: 'theft', severity: 'major', description: `سرقة هاتف ${sfx}`, occurredAt: `${cairoDay()}T09:30` }, tokens.security);
  // A datetime-local value is Cairo wall time.
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hour12: false }).format(new Date(inc.occurredAt));
  assert.equal(hour, '09');
  assert.equal((await call(`/security-incidents/${inc.id}/close`, { method: 'POST', body: {}, token: tokens.security })).status, 400);
  await act(`/security-incidents/${inc.id}/close`, { actionTaken: 'تم إبلاغ الشرطة' }, tokens.security);
  const rep = await ok('/reports/security', { token: tokens.security });
  assert.ok(rep.incidents.incidents >= 1);
});

test('compliance: expiring licenses and contracts, renewals move forward only', async (t) => {
  if (skip(t)) return;
  const lic = await post('/licenses', { name: `ترخيص الدفاع المدني ${sfx}`, category: 'civil_defense', authority: 'الدفاع المدني', expiryDate: cairoDay(20) });
  assert.equal(lic.state, 'expiring');
  assert.equal(lic.daysLeft, 20);
  assert.equal((await call(`/licenses/${lic.id}/renew`, { method: 'POST', body: { expiryDate: cairoDay(10) } })).status, 400);
  const con = await post('/service-contracts', { vendor: `شركة نظافة ${sfx}`, service: 'cleaning', startDate: cairoDay(-300), endDate: cairoDay(30) });
  assert.equal((await call('/service-contracts', { method: 'POST', body: { vendor: 'x', startDate: cairoDay(), endDate: cairoDay(-1) } })).status, 400);
  await post('/contract-evaluations', { contractId: con.id, periodMonth: cairoDay(), score: 70, slaBreaches: 2 });
  assert.equal((await call('/contract-evaluations', { method: 'POST', body: { contractId: con.id, periodMonth: cairoDay(), score: 80 } })).status, 409);
  const rep = await ok('/reports/compliance');
  assert.ok(rep.licenses.some((l) => l.id === lic.id));
  assert.ok(rep.contracts.some((c) => c.id === con.id));
  const renewed = await act(`/licenses/${lic.id}/renew`, { expiryDate: cairoDay(400), licenseNo: 'CD-2027' });
  assert.equal(renewed.state, 'valid');
  const ins = await post('/inspections', { type: 'civil_defense', result: 'remarks' });
  const f = await post('/inspection-findings', { inspectionId: ins.id, finding: 'طفايات منتهية', severity: 'major', dueDate: cairoDay(-1) });
  assert.equal(f.overdue, true);
  const closed = await act(`/inspection-findings/${f.id}/close`, { correctiveAction: 'تم تغيير الطفايات' });
  assert.equal(closed.overdue, false);
});

test('hotel services: meals, laundry balance and cleaning', async (t) => {
  if (skip(t)) return;
  await post('/kitchen-meals', { meal: 'lunch', mealsCount: 40, unitCost: '35.00', wastedCount: 4, departmentId: ids.deptA }, tokens.services);
  assert.equal((await call('/kitchen-meals', { method: 'POST', body: { meal: 'lunch', mealsCount: 2, wastedCount: 5 }, token: tokens.services })).status, 400);
  const b = await post('/laundry', { item: 'sheet', sentQty: 50, departmentId: ids.deptA }, tokens.services);
  assert.equal((await call(`/laundry/${b.id}/receive`, { method: 'POST', body: { returnedQty: 45, lostQty: 2 }, token: tokens.services })).status, 400);
  const back = await act(`/laundry/${b.id}/receive`, { returnedQty: 48, damagedQty: 3, lostQty: 2 }, tokens.services);
  assert.equal(back.status, 'returned');
  const round = await post('/cleaning', { area: 'استقبال', scheduledAt: `${cairoDay()}T08:00` }, tokens.services);
  await act(`/cleaning/${round.id}/done`, { score: 5 }, tokens.services);
  await post('/waste', { wasteType: 'infectious', weightKg: 12.5 }, tokens.services);
  const rep = await ok(`/reports/hotel?from=${cairoDay()}&to=${cairoDay()}`, { token: tokens.services });
  assert.ok(rep.meals.meals >= 40);
  assert.ok(rep.laundry.lost >= 2);
  assert.ok(rep.waste.some((w) => w.waste_type === 'infectious'));
});

test('fleet: a vehicle on a trip cannot leave again and its odometer follows', async (t) => {
  if (skip(t)) return;
  const v = await post('/vehicles', { plate: `ق ر ${sfx}`, type: 'ambulance', odometer: 1000 }, tokens.services);
  assert.equal((await call('/vehicles', { method: 'POST', body: { plate: `ق ر ${sfx}` }, token: tokens.services })).status, 409);
  const trip = await post('/trips', { vehicleId: v.id, purpose: 'patient_transfer', startKm: 1000 }, tokens.services);
  assert.equal((await ok(`/vehicles/${v.id}`, { token: tokens.services })).status, 'on_trip');
  assert.equal((await call('/trips', { method: 'POST', body: { vehicleId: v.id }, token: tokens.services })).status, 409);
  assert.equal((await call(`/trips/${trip.id}/finish`, { method: 'POST', body: { endKm: 900 }, token: tokens.services })).status, 400);
  const done = await act(`/trips/${trip.id}/finish`, { endKm: 1042 }, tokens.services);
  assert.equal(done.distanceKm, 42);
  const after = await ok(`/vehicles/${v.id}`, { token: tokens.services });
  assert.equal(after.status, 'available');
  assert.equal(after.odometer, 1042);
  await post('/fuel', { vehicleId: v.id, liters: 30, amount: '450.00' }, tokens.services);
  await post('/violations', { vehicleId: v.id, violatedOn: cairoDay(), violation: 'سرعة', amount: '300.00' }, tokens.services);
  const rep = await ok('/reports/fleet', { token: tokens.services });
  assert.ok(rep.trips.km >= 42);
  assert.ok(rep.violations.unpaid >= 1);
});

test('utilities: one bill per utility, meter and month', async (t) => {
  if (skip(t)) return;
  const meter = `M-${sfx}`;
  await post('/utilities', { utility: 'electricity', meter, periodMonth: firstOfMonth(1), consumption: 1000, amount: '2500.00' }, tokens.engineer);
  const cur = await post('/utilities', { utility: 'electricity', meter, periodMonth: cairoDay(), consumption: 1200, amount: '3000.00' }, tokens.engineer);
  assert.equal(cur.periodMonth, firstOfMonth(0));
  assert.equal(cur.prevConsumption, 1000);
  assert.equal((await call('/utilities', { method: 'POST', body: { utility: 'electricity', meter, periodMonth: firstOfMonth(0), consumption: 5 }, token: tokens.engineer })).status, 409);
  const rep = await ok('/reports/utilities', { token: tokens.engineer });
  assert.ok(rep.summary.some((s) => s.utility === 'electricity'));
});

test('fixed assets: purchase entry, monthly depreciation once, disposal with loss', async (t) => {
  if (skip(t)) return;
  const asset = await post('/fixed-assets', { name: `جهاز أشعة ${sfx}`, category: 'medical_equipment', acquiredOn: firstOfMonth(3),
    cost: '12000.00', salvageValue: '0', usefulLifeMonths: 12, custodianId: ids.employee });
  assert.match(asset.number, /^FA/);
  assert.equal(asset.monthlyDepreciation, '1000.00');
  // Only the finance team posts entries.
  assert.equal((await call(`/fixed-assets/${asset.id}/acquisition`, { method: 'POST', body: { creditAccount: '1200' } })).status, 403);
  const acq = await post(`/fixed-assets/${asset.id}/acquisition`, { creditAccount: '1200' }, tokens.accountant);
  assert.deepEqual(await journalOf(acq.journal.id), [
    { account_code: '1200', debit: '0.00', credit: '12000.00' }, { account_code: '1600', debit: '12000.00', credit: '0.00' }]);
  assert.equal((await call(`/fixed-assets/${asset.id}/acquisition`, { method: 'POST', body: { creditAccount: '1200' }, token: tokens.accountant })).status, 409);

  const month = firstOfMonth(1);
  const dep = await post('/fixed-assets/depreciation', { month }, tokens.accountant);
  assert.ok(dep.assets >= 1);
  const lines = await journalOf(dep.journal.id);
  assert.equal(lines.find((l) => l.account_code === '5400').debit, dep.total);
  const again = await post('/fixed-assets/depreciation', { month }, tokens.accountant);
  assert.equal(again.assets, 0);
  assert.equal((await call('/fixed-assets/depreciation', { method: 'POST', body: { month: firstOfMonth(-2) }, token: tokens.accountant })).status, 400);

  const now = await ok(`/fixed-assets/${asset.id}`);
  assert.equal(now.accumulated, '1000.00');
  assert.equal((await call(`/fixed-assets/${asset.id}`, { method: 'PATCH', body: { cost: '9000' } })).status, 409);

  const moved = await act(`/fixed-assets/${asset.id}/transfer`, { departmentId: ids.deptC, note: 'نقل للأشعة' });
  assert.equal(moved.departmentId, ids.deptC);
  const hist = await ok(`/fixed-assets/${asset.id}/history`);
  assert.equal(hist.custody.length, 1);
  assert.equal(hist.depreciation.length, 1);

  // Book value 11000, sold for 4000: loss 7000.
  assert.equal((await call(`/fixed-assets/${asset.id}/dispose`, { method: 'POST', body: { disposedOn: cairoDay(), method: 'sale', value: '4000' } })).status, 403);
  const disp = await ok(`/fixed-assets/${asset.id}/dispose`, { method: 'POST', token: tokens.gm,
    body: { disposedOn: cairoDay(), method: 'sale', value: '4000.00', cashAccount: '1200' } }, 200);
  assert.deepEqual(await journalOf(disp.journal.id), [
    { account_code: '1200', debit: '4000.00', credit: '0.00' },
    { account_code: '1600', debit: '0.00', credit: '12000.00' },
    { account_code: '1690', debit: '1000.00', credit: '0.00' },
    { account_code: '5410', debit: '7000.00', credit: '0.00' }]);
  assert.equal((await ok(`/fixed-assets/${asset.id}`)).status, 'disposed');
  assert.equal((await call(`/fixed-assets/${asset.id}/dispose`, { method: 'POST', token: tokens.gm, body: { disposedOn: cairoDay(), method: 'scrap' } })).status, 409);
});

test('petty cash: limit, expenses within cash, settlement and return post balanced entries', async (t) => {
  if (skip(t)) return;
  const fund = await post('/petty-cash-funds', { name: `عهدة الإدارة ${sfx}`, custodianId: ids.employee, limitAmount: '1000.00', departmentId: ids.deptA }, tokens.accountant);
  assert.equal((await call('/petty-cash-funds', { method: 'POST', body: { name: 'x', custodianId: ids.employee, limitAmount: '5' } })).status, 403);
  const issue = await post(`/petty-cash-funds/${fund.id}/issue`, { amount: '800.00', cashAccount: '1110' }, tokens.accountant);
  assert.deepEqual(await journalOf(issue.journal.id), [
    { account_code: '1110', debit: '0.00', credit: '800.00' }, { account_code: '1500', debit: '800.00', credit: '0.00' }]);
  assert.equal((await call(`/petty-cash-funds/${fund.id}/issue`, { method: 'POST', body: { amount: '300', cashAccount: '1110' }, token: tokens.accountant })).status, 409);
  assert.equal((await call(`/petty-cash-funds/${fund.id}/issue`, { method: 'POST', body: { amount: '10', cashAccount: '1100' }, token: tokens.accountant })).status, 400);
  await post(`/petty-cash-funds/${fund.id}/expense`, { amount: '120.00', description: 'أدوات مكتبية', receiptNo: 'R1', expenseAccount: '5200' });
  assert.equal((await call(`/petty-cash-funds/${fund.id}/expense`, { method: 'POST', body: { amount: '900', description: 'x', expenseAccount: '5200' } })).status, 409);
  assert.equal((await call(`/petty-cash-funds/${fund.id}/expense`, { method: 'POST', body: { amount: '10', description: 'x', expenseAccount: '1200' } })).status, 400);
  assert.equal((await call(`/petty-cash-funds/${fund.id}/settle`, { method: 'POST' })).status, 403);
  const before = await ok(`/petty-cash-funds/${fund.id}`);
  assert.equal(before.cashOnHand, '680.00');
  assert.equal(before.spentPending, '120.00');
  const s = await ok(`/petty-cash-funds/${fund.id}/settle`, { method: 'POST', token: tokens.accountant }, 200);
  assert.equal(s.total, '120.00');
  assert.deepEqual(await journalOf(s.journal.id), [
    { account_code: '1500', debit: '0.00', credit: '120.00' }, { account_code: '5200', debit: '120.00', credit: '0.00' }]);
  assert.equal((await call(`/petty-cash-funds/${fund.id}/close`, { method: 'POST', token: tokens.accountant })).status, 409);
  await post(`/petty-cash-funds/${fund.id}/return`, { amount: '680.00', cashAccount: '1110' }, tokens.accountant);
  const closed = await act(`/petty-cash-funds/${fund.id}/close`, {}, tokens.accountant);
  assert.equal(closed.status, 'closed');
  const rep = await ok('/reports/purchasing');
  assert.ok(rep.turnaround && Array.isArray(rep.pettyCash));
});

test('stores issue to a department keeps the department and the cost', async (t) => {
  if (skip(t)) return;
  const sku = `OPS-SKU-${sfx}`;
  await pool.query(`INSERT INTO inventory_items (sku, name, category, unit, quantity, unit_cost, branch_id) VALUES ($1, $2, 'supply', 'رزمة', 0, 50, 1)`, [sku, `ورق تصوير ${sfx}`]);
  const inventory = require('../src/modules/inventory/inventory.service');
  await inventory.moveStock({ sku, quantity: 10, type: 'in', unitCost: '50.00', reason: 'رصيد' }, { id: 1, branchId: 1, roles: ['super_admin'] });
  assert.equal((await call('/supply-issues', { method: 'POST', body: { departmentId: ids.deptA, sku, quantity: 2 }, token: tokens.nurse })).status, 403);
  const issued = await post('/supply-issues', { departmentId: ids.deptA, sku, quantity: 3, note: 'للإدارة' }, tokens.store);
  assert.equal(issued.value, '150.00');
  assert.equal((await call('/supply-issues', { method: 'POST', body: { departmentId: ids.deptA, sku, quantity: 50 }, token: tokens.store })).status, 409);
  const rep = await ok(`/reports/purchasing?from=${cairoDay()}&to=${cairoDay()}`);
  assert.ok(rep.consumption.some((c) => c.department === `قسم A ${sfx}` && Number(c.value) >= 150));
});

test('inter-department transactions: forward, complete, and where they wait', async (t) => {
  if (skip(t)) return;
  const tr = await post('/transactions', { subject: `طلب نقل موظف ${sfx}`, type: 'hr', fromDepartmentId: ids.deptA, currentDepartmentId: ids.deptB }, tokens.nurse);
  assert.match(tr.number, /^TR/);
  assert.equal((await call('/transactions', { method: 'POST', body: { subject: 'x', fromDepartmentId: ids.deptA, currentDepartmentId: ids.deptA }, token: tokens.nurse })).status, 400);
  assert.equal((await call(`/transactions/${tr.id}/forward`, { method: 'POST', body: { toDepartmentId: ids.deptB }, token: tokens.nurse })).status, 400);
  const fwd = await act(`/transactions/${tr.id}/forward`, { toDepartmentId: ids.deptC, note: 'للاعتماد' }, tokens.nurse);
  assert.equal(fwd.currentDepartmentId, ids.deptC);
  assert.equal(fwd.moves, 1);
  const rep = await ok('/reports/transactions');
  assert.ok(rep.holding.some((h) => h.department === `قسم C ${sfx}`));
  const done = await act(`/transactions/${tr.id}/complete`, { outcome: 'تم النقل' }, tokens.nurse);
  assert.equal(done.status, 'completed');
  assert.equal((await call(`/transactions/${tr.id}/forward`, { method: 'POST', body: { toDepartmentId: ids.deptA }, token: tokens.nurse })).status, 409);
});

test('area reports: admissions speed and lookups', async (t) => {
  if (skip(t)) return;
  const adm = await ok('/reports/admissions');
  assert.equal(typeof adm.admissions.admissions, 'number');
  assert.equal((await call('/reports/admissions', { token: tokens.nurse })).status, 403);
  assert.equal((await call('/reports/nothing')).status, 404);
  assert.equal((await call('/reports/maintenance?from=2026-02-30')).status, 400);
  const look = await ok('/lookups');
  assert.ok(look.departments.some((d) => d.id === ids.deptA));
  assert.ok(Array.isArray(look.expenseAccounts));
});
