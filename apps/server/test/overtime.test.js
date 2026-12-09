/**
 * Overtime from attendance: minutes beyond the rostered shift, night and rest-day rates, the
 * approval that writes one variable-pay line per employee, and the payroll run that pays it.
 * Needs a migrated database.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const { computeDay, DEFAULT_RULES } = require('../src/modules/hr/overtime.service');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
const stamp = parseInt(suffix, 16);
// A period far from real payroll and from the other payroll tests (2050-2089).
const year = 2091 + (stamp % 8);
const month = (stamp % 12) + 1;
const day = (d) => `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
let server, base, adminToken, receptionToken, empId, otherEmpId;

async function call(path, body, tok, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const attend = (employeeId, date, inAt, outAt) => getPool().query(
  `INSERT INTO attendance_records (employee_id, work_date, check_in_at, check_out_at, status, branch_id)
   VALUES ($1, $2::date, ($2 || ' ' || $3)::timestamp AT TIME ZONE 'Africa/Cairo',
           CASE WHEN $4::text IS NULL THEN NULL ELSE ($2 || ' ' || $4)::timestamp AT TIME ZONE 'Africa/Cairo' END, 'present', 1)`,
  [employeeId, date, inAt, outAt]);

test('computeDay: late checkout past the shift, the night window, rest day, threshold, overnight shift', () => {
  const rules = { ...DEFAULT_RULES };
  const shift = { start: 8 * 60, end: 16 * 60 };
  // 07:30 to 21:00 on an 08:00-16:00 shift: 5 hours over, 2 of them after 19:00. Early arrival not counted.
  assert.deepStrictEqual(computeDay({ inMin: 450, outMin: 1260, shift, restDay: false, rules }),
    { workedMin: 810, overtimeMin: 300, dayMin: 180, nightMin: 120, restMin: 0 });
  // Counting early arrival adds the 30 minutes before 08:00 (daytime, the night window ends at 07:00).
  assert.strictEqual(computeDay({ inMin: 450, outMin: 1260, shift, restDay: false, rules: { ...rules, countEarlyArrival: true } }).overtimeMin, 330);
  // 20 minutes over is under the 30-minute threshold.
  assert.strictEqual(computeDay({ inMin: 480, outMin: 980, shift, restDay: false, rules }).overtimeMin, 0);
  // A rest day: every worked minute at the rest-day rate.
  assert.deepStrictEqual(computeDay({ inMin: 600, outMin: 840, shift: null, restDay: true, rules }),
    { workedMin: 240, overtimeMin: 240, dayMin: 0, nightMin: 0, restMin: 240 });
  // No roster: measured against the 8-hour default day.
  assert.strictEqual(computeDay({ inMin: 540, outMin: 1080, shift: null, restDay: false, rules }).overtimeMin, 60);
  // Night shift 20:00-08:00, checkout 10:00 the next morning: 2 hours over, both after the night window.
  const night = computeDay({ inMin: 1200, outMin: 1440 + 600, shift: { start: 1200, end: 480 }, restDay: false, rules });
  assert.deepStrictEqual([night.overtimeMin, night.dayMin, night.nightMin], [120, 120, 0]);
  // Checkout before check-in is ignored, not negative.
  assert.strictEqual(computeDay({ inMin: 600, outMin: 500, shift, restDay: false, rules }).overtimeMin, 0);
});

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `ot_admin_${suffix}`, password, fullName: 'OT Admin', roles: ['super_admin'] });
  await auth.createUser({ username: `ot_rec_${suffix}`, password, fullName: 'OT Reception', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  adminToken = (await call('/api/auth/login', { username: `ot_admin_${suffix}`, password })).body.token;
  receptionToken = (await call('/api/auth/login', { username: `ot_rec_${suffix}`, password })).body.token;
  const e = await call('/api/hr/employees', { employeeCode: `OT-${suffix}`, fullName: 'ممرضة ساعات إضافية', department: 'تمريض', baseSalary: 24000 }, adminToken);
  assert.strictEqual(e.status, 201, JSON.stringify(e.body));
  empId = e.body.id;
  const o = await call('/api/hr/employees', { employeeCode: `OT2-${suffix}`, fullName: 'فني بدون جدول', department: 'أشعة', baseSalary: 12000 }, adminToken);
  otherEmpId = o.body.id;

  const pool = getPool();
  const { rows: [shift] } = await pool.query(
    `INSERT INTO work_shifts (branch_id, name, start_time, end_time) VALUES (1, $1, '08:00', '16:00') RETURNING id`, [`صباحي ${suffix}`]);
  for (const d of [3, 4, 5]) {
    await pool.query('INSERT INTO shift_assignments (employee_id, shift_id, work_date, branch_id) VALUES ($1, $2, $3::date, 1)', [empId, shift.id, day(d)]);
  }
  await attend(empId, day(3), '07:30', '21:00'); // 3h day + 2h night overtime
  await attend(empId, day(4), '08:00', '16:10'); // 10 minutes: below the threshold
  await attend(empId, day(5), '08:00', null); // never checked out
  await attend(empId, day(6), '10:00', '14:00'); // not rostered: rest day, 4h
  await attend(otherEmpId, day(3), '09:00', '19:30'); // no roster: 2.5h past the 8-hour day, 30 min of it at night
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('the period proposal prices day, night and rest-day minutes from the base salary', async () => {
  assert.strictEqual((await call(`/api/hr/overtime?year=${year}&month=${month}`, null, receptionToken)).status, 403);
  assert.strictEqual((await call(`/api/hr/overtime?year=${year}&month=13`, null, adminToken)).status, 400);
  const r = await call(`/api/hr/overtime?year=${year}&month=${month}`, null, adminToken);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const e = r.body.employees.find((x) => x.employeeId === empId);
  assert.deepStrictEqual([e.dayMin, e.nightMin, e.restMin], [180, 120, 240]);
  assert.strictEqual(e.hourly, 100);
  // 100 x (3 x 1.35 + 2 x 1.70 + 4 x 2) = 1545
  assert.strictEqual(e.amount, 1545);
  assert.deepStrictEqual(e.missingCheckout, [day(5)]);
  assert.strictEqual(e.days.length, 2);
  assert.ok(e.days.find((d) => d.date === day(6)).restDay);
  const o = r.body.employees.find((x) => x.employeeId === otherEmpId);
  // 12000 / 240 = 50 per hour; 2h day x 1.35 + 0.5h night x 1.70 = 135 + 42.5
  assert.deepStrictEqual([o.dayMin, o.nightMin, o.amount], [120, 30, 177.5]);
});

test('approving writes one overtime line, re-approving replaces it, payroll pays it, approval locks it', async () => {
  assert.strictEqual((await call('/api/hr/overtime/apply', { year, month, employeeIds: [empId] }, receptionToken)).status, 403);
  assert.strictEqual((await call('/api/hr/overtime/apply', { year, month, employeeIds: [] }, adminToken)).status, 400);
  const first = await call('/api/hr/overtime/apply', { year, month, employeeIds: [empId, otherEmpId] }, adminToken);
  assert.strictEqual(first.status, 200, JSON.stringify(first.body));
  assert.deepStrictEqual(first.body.results.map((x) => x.amount), [1545, 177.5]);

  // More attendance, approve again: still one live line, with the new figure.
  await attend(empId, day(7), '12:00', '14:00'); // another rest day, 2h
  const again = await call('/api/hr/overtime/apply', { year, month, employeeIds: [empId] }, adminToken);
  assert.strictEqual(again.body.results[0].amount, 1945);
  const { rows } = await getPool().query(
    `SELECT amount::text, source FROM payroll_adjustments WHERE employee_id = $1 AND period_year = $2 AND period_month = $3 AND voided_at IS NULL`,
    [empId, year, month]);
  assert.deepStrictEqual(rows, [{ amount: '1945.00', source: 'attendance' }]);
  const view = await call(`/api/hr/overtime?year=${year}&month=${month}`, null, adminToken);
  assert.strictEqual(view.body.employees.find((x) => x.employeeId === empId).applied.amount, 1945);

  const run = await call('/api/hr/payroll/generate', { year, month }, adminToken);
  assert.strictEqual(run.status, 201, JSON.stringify(run.body));
  const detail = await call(`/api/hr/payroll/${run.body.id}`, null, adminToken);
  const line = detail.body.lines.find((l) => l.employeeId === empId);
  assert.strictEqual(Number(line.variablePay), 1945);

  // The run's author cannot approve it; clear the author so this admin can.
  await getPool().query('UPDATE payroll_runs SET created_by = NULL WHERE id = $1', [run.body.id]);
  const ok = await call(`/api/hr/payroll/${run.body.id}/approve`, {}, adminToken);
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  const locked = await call('/api/hr/overtime/apply', { year, month, employeeIds: [empId] }, adminToken);
  assert.strictEqual(locked.status, 409);
  assert.strictEqual((await call(`/api/hr/overtime?year=${year}&month=${month}`, null, adminToken)).body.locked, true);
});

test('rules can be read and changed by HR managers only, with validation', async () => {
  const r = await call('/api/hr/overtime/rules', null, adminToken);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.dayRate, 1.35);
  assert.strictEqual((await call('/api/hr/overtime/rules', { ...r.body, dayRate: 1.5 }, receptionToken, 'PUT')).status, 403);
  assert.strictEqual((await call('/api/hr/overtime/rules', { ...r.body, dayRate: 0.5 }, adminToken, 'PUT')).status, 400);
  assert.strictEqual((await call('/api/hr/overtime/rules', { ...r.body, nightStart: '25:00' }, adminToken, 'PUT')).status, 400);
  const saved = await call('/api/hr/overtime/rules', { ...r.body, minMinutes: 15 }, adminToken, 'PUT');
  assert.strictEqual(saved.status, 200, JSON.stringify(saved.body));
  assert.strictEqual(saved.body.minMinutes, 15);
  // Put the default back for anything that runs after this file.
  await call('/api/hr/overtime/rules', { ...r.body }, adminToken, 'PUT');
});
