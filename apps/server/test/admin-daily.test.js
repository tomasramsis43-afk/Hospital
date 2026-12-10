/**
 * Administrative daily report (GET /api/reports/admin-daily).
 * Requires a migrated DATABASE_URL (skips on the mock DB).
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Admin-daily-1234';
const sfx = Date.now().toString(36);
const names = { director: `ad_dir_${sfx}`, manager: `ad_gm_${sfx}`, reception: `ad_recp_${sfx}`, accountant: `ad_acct_${sfx}` };
let server, base, pool;
const tokens = {};
const ids = {};

async function call(path, { token } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { headers });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const report = async (q = '') => {
  const r = await call(`/api/reports/admin-daily${q}`, { token: tokens.director });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const cairoDay = (offset = 0) => {
  const d = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(d);
};

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  const auth = require('../src/modules/auth/auth.service');
  await auth.createUser({ username: names.director, password, fullName: 'AD Director', roles: ['admin_director'] });
  await auth.createUser({ username: names.manager, password, fullName: 'AD Manager', roles: ['general_manager'] });
  await auth.createUser({ username: names.reception, password, fullName: 'AD Reception', roles: ['reception'] });
  await auth.createUser({ username: names.accountant, password, fullName: 'AD Accountant', roles: ['accountant'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [k, u] of Object.entries(names)) {
    const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ username: u, password }) });
    const body = await r.json();
    assert.equal(r.status, 200, JSON.stringify(body));
    tokens[k] = body.token;
  }

  const today = cairoDay();
  const emp = async (label, active = true) => (await pool.query(
    `INSERT INTO employees (employee_code, full_name, department, is_active, branch_id) VALUES ($1, $2, 'الإدارة', $3, 1) RETURNING id`,
    [`AD-${label}-${sfx}`, `موظف ${label} ${sfx}`, active])).rows[0].id;
  const shift = async (name, start, end) => (await pool.query(
    `INSERT INTO work_shifts (branch_id, name, start_time, end_time) VALUES (1, $1, $2, $3) RETURNING id`, [`${name} ${sfx}`, start, end])).rows[0].id;
  const assign = (e, s) => pool.query('INSERT INTO shift_assignments (employee_id, shift_id, work_date, branch_id) VALUES ($1, $2, $3, 1)', [e, s, today]);
  const attend = (e, status) => pool.query('INSERT INTO attendance_records (employee_id, work_date, status, branch_id) VALUES ($1, $2, $3, 1)', [e, today, status]);

  // A shift that runs all day: present, absent, no record, approved leave, and an inactive one.
  ids.dayShift = await shift('يوم كامل', '00:00', '23:59');
  ids.present = await emp('حاضر'); await assign(ids.present, ids.dayShift); await attend(ids.present, 'present');
  ids.absent = await emp('غائب'); await assign(ids.absent, ids.dayShift); await attend(ids.absent, 'absent');
  ids.noRecord = await emp('بدون-سجل'); await assign(ids.noRecord, ids.dayShift);
  ids.leave = await emp('إجازة'); await assign(ids.leave, ids.dayShift);
  await pool.query(`INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, status) VALUES ($1, 'annual', $2, $2, 1, 'approved')`, [ids.leave, today]);
  ids.inactive = await emp('غير-نشط', false); await assign(ids.inactive, ids.dayShift);

  // A shift that starts at the last minute of the day: not started yet.
  ids.lateShift = await shift('متأخرة', '23:59', '23:58');
  ids.late = await emp('متأخر'); await assign(ids.late, ids.lateShift);

  // A device that is in maintenance and also overdue.
  await pool.query(`INSERT INTO equipment_assets (code, name, status, next_maintenance_date, branch_id) VALUES ($1, 'جهاز اختبار', 'maintenance', CURRENT_DATE - 10, 1)`, [`AD-EQ-${sfx}`]);

  // Incidents: a minor one today, a sentinel still open from 3 days ago, a minor closed one from 3 days ago.
  const inc = (title, severity, status, daysAgo) => pool.query(
    `INSERT INTO quality_incidents (title, category, severity, status, branch_id, created_at) VALUES ($1, 'complaint', $2, $3, 1, NOW() - make_interval(days => $4))`,
    [`${title} ${sfx}`, severity, status, daysAgo]);
  await inc('بسيط اليوم', 'minor', 'open', 0);
  await inc('جسيم مفتوح', 'sentinel', 'investigating', 3);
  await inc('بسيط مغلق', 'minor', 'closed', 3);

  // Purchase requests: an urgent submitted one shows, a normal one does not.
  await pool.query(`INSERT INTO purchase_requests (request_number, branch_id, priority, status) VALUES ($1, 1, 'urgent', 'submitted'), ($2, 1, 'normal', 'submitted')`,
    [`AD-PR-U-${sfx}`, `AD-PR-N-${sfx}`]);
});

test.after(async () => {
  if (server) server.close();
  if (pool) await pool.end().catch(() => {});
});

const skip = (t) => (isDatabaseMock() || !base ? (t.skip('requires real DATABASE_URL'), true) : false);

test('admin daily is limited to admin_director and general_manager', async (t) => {
  if (skip(t)) return;
  assert.equal((await call('/api/reports/admin-daily')).status, 401);
  assert.equal((await call('/api/reports/admin-daily', { token: tokens.reception })).status, 403);
  assert.equal((await call('/api/reports/admin-daily', { token: tokens.accountant })).status, 403);
  assert.equal((await call('/api/reports/admin-daily', { token: tokens.director })).status, 200);
  assert.equal((await call('/api/reports/admin-daily', { token: tokens.manager })).status, 200);
});

test('rejects a future or malformed date', async (t) => {
  if (skip(t)) return;
  assert.equal((await call('/api/reports/admin-daily?date=2999-01-01', { token: tokens.director })).status, 400);
  assert.equal((await call('/api/reports/admin-daily?date=abc', { token: tokens.director })).status, 400);
});

test('counts shift shortage, leave and absence; an inactive employee is not counted', async (t) => {
  if (skip(t)) return;
  const r = await report();
  assert.equal(r.isToday, true);
  const s = r.staff.shifts.find((x) => x.id === ids.dayShift);
  assert.ok(s, 'day shift listed');
  assert.deepEqual({ started: s.started, assigned: s.assigned, present: s.present, absent: s.absent, onLeave: s.onLeave, shortage: s.shortage },
    { started: true, assigned: 4, present: 1, absent: 2, onLeave: 1, shortage: 2 });
  const absentNames = r.staff.absentees.map((a) => a.name);
  assert.ok(absentNames.includes(`موظف غائب ${sfx}`));
  assert.ok(absentNames.includes(`موظف بدون-سجل ${sfx}`));
  assert.ok(!absentNames.includes(`موظف إجازة ${sfx}`));
  assert.ok(!absentNames.includes(`موظف غير-نشط ${sfx}`));
});

test('a shift that has not started yet is not short', async (t) => {
  if (skip(t)) return;
  const r = await report();
  const s = r.staff.shifts.find((x) => x.id === ids.lateShift);
  assert.ok(s, 'late shift listed');
  assert.equal(s.started, false);
  assert.equal(s.shortage, 0);
  assert.ok(!r.staff.absentees.some((a) => a.name === `موظف متأخر ${sfx}`));
});

test('a past date marks beds and faults as live only', async (t) => {
  if (skip(t)) return;
  const r = await report(`?date=${cairoDay(-1)}`);
  assert.equal(r.isToday, false);
  assert.deepEqual(r.liveOnly.sort(), ['alerts', 'beds', 'faults', 'workOrders']);
  const today = await report();
  assert.deepEqual(today.liveOnly, []);
});

test('beds match the branch totals', async (t) => {
  if (skip(t)) return;
  const r = await report();
  const { rows: [b] } = await pool.query(
    `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'available')::int AS available FROM beds WHERE branch_id = 1`);
  assert.equal(r.beds.total, b.total);
  assert.equal(r.beds.byStatus.available, b.available);
  assert.equal(r.summary.bedsAvailable, b.available);
});

test('a device in maintenance and overdue appears once', async (t) => {
  if (skip(t)) return;
  const r = await report();
  const mine = r.faults.filter((f) => f.code === `AD-EQ-${sfx}`);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].reason, 'maintenance');
});

test("incidents: today's and still-open serious ones, worst first", async (t) => {
  if (skip(t)) return;
  const r = await report();
  const mine = r.incidents.items.filter((i) => i.title.endsWith(sfx)).map((i) => i.title);
  assert.deepEqual(mine, [`جسيم مفتوح ${sfx}`, `بسيط اليوم ${sfx}`]);
  assert.ok(r.incidents.complaints >= 2);
});

test('pending: only urgent or high submitted purchase requests', async (t) => {
  if (skip(t)) return;
  const r = await report();
  const numbers = r.pending.purchase.map((p) => p.number);
  assert.ok(numbers.includes(`AD-PR-U-${sfx}`));
  assert.ok(!numbers.includes(`AD-PR-N-${sfx}`));
});

test('facility work orders: open ones listed (urgent first), completed ones not', async (t) => {
  if (skip(t)) return;
  const wo = (n, priority, status) => pool.query(
    `INSERT INTO work_orders (number, title, priority, status, branch_id, completed_at)
     VALUES ($1, $2, $3, $4::varchar, 1, CASE WHEN $4::varchar = 'completed' THEN NOW() END)`, [`ADW-${n}-${sfx}`, `عطل ${n} ${sfx}`, priority, status]);
  await wo('N', 'normal', 'open');
  await wo('U', 'urgent', 'in_progress');
  await wo('C', 'urgent', 'completed');
  const r = await report();
  const mine = r.workOrders.open.filter((w) => w.number.endsWith(sfx)).map((w) => w.number);
  assert.deepEqual(mine, [`ADW-U-${sfx}`, `ADW-N-${sfx}`]);
  assert.ok(r.workOrders.reported >= 3);
  assert.ok(r.workOrders.completed >= 1);
  assert.equal(r.summary.workOrders, r.workOrders.openTotal);
});

test("complaints: today's are listed; an old open complaint counts as overdue", async (t) => {
  if (skip(t)) return;
  const c = (n, ago) => pool.query(
    `INSERT INTO complaints (number, description, branch_id, received_at) VALUES ($1, 'وصف', 1, NOW() - $2::interval)`, [`ADC-${n}-${sfx}`, ago]);
  const before = (await report()).complaints.overdue;
  await c('NEW', '1 hour');
  await c('OLD', '5 days');
  const r = await report();
  const mine = r.complaints.items.map((x) => x.number).filter((n) => n.endsWith(sfx));
  assert.deepEqual(mine, [`ADC-NEW-${sfx}`]);
  assert.equal(r.complaints.overdue, before + 1);
});

test('alerts: an expiring license shows with days left', async (t) => {
  if (skip(t)) return;
  await pool.query(
    `INSERT INTO facility_licenses (name, authority, expiry_date, renewal_lead_days, branch_id)
     VALUES ($1, 'وزارة الصحة', (NOW() AT TIME ZONE 'Africa/Cairo')::date + 10, 60, 1),
            ($2, 'وزارة الصحة', (NOW() AT TIME ZONE 'Africa/Cairo')::date + 200, 60, 1)`, [`ترخيص قريب ${sfx}`, `ترخيص بعيد ${sfx}`]);
  const r = await report();
  const mine = r.alerts.licenses.filter((l) => l.name.endsWith(sfx));
  assert.deepEqual(mine.map((l) => [l.name, l.daysLeft]), [[`ترخيص قريب ${sfx}`, 10]]);
  assert.equal(typeof r.alerts.visitorsInside, 'number');
});
