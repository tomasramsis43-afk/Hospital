/**
 * Command dashboard periods: totals compared with the same window one period earlier (cut at the
 * same time of day), revenue/visit series, clinic waiting, open ER by triage and beds per ward.
 * Runs in its own branch so other tests' rows do not move the numbers. Skips on the mock DB.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');

const sfx = Date.now().toString(36);
let pool, branchId, user;

const ago = (minutes) => `NOW() - INTERVAL '${minutes} minutes'`;

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  branchId = (await pool.query(`INSERT INTO branches (name) VALUES ($1) RETURNING id`, [`dash ${sfx}`])).rows[0].id;
  user = { id: 0, branchId, roles: ['general_manager'] };

  // Two patients: one registered now, one exactly a week earlier (inside the comparison window).
  const patient = async (code, at) => (await pool.query(
    `INSERT INTO patients (mrn, full_name, branch_id, created_at) VALUES ($1, 'مريض لوحة', $2, ${at}) RETURNING id`,
    [`D${sfx}${code}`, branchId])).rows[0].id;
  const p1 = await patient('a', ago(1));
  await patient('b', `NOW() - INTERVAL '7 days' - INTERVAL '1 minute'`);

  const visit = (code, opened, called, queue = 'done') => pool.query(
    `INSERT INTO visits (visit_number, patient_id, branch_id, opened_at, called_at, queue_status)
     VALUES ($1, $2, $3, ${opened}, ${called}, $4)`, [`DV${sfx}${code}`, p1, branchId, queue]);
  await visit('1', ago(3), ago(1));            // waited 2 minutes
  await visit('2', ago(2), 'NULL', 'waiting'); // still waiting
  await visit('3', `NOW() - INTERVAL '7 days' - INTERVAL '10 minutes'`, `NOW() - INTERVAL '7 days' - INTERVAL '4 minutes'`); // waited 6 last week

  // Revenue is what the books hold (F-RPT-01): an issued invoice has its issue entry posted.
  const invoice = async (code, total, status, at) => {
    const { rows: [inv] } = await pool.query(
      `INSERT INTO invoices (invoice_number, patient_id, branch_id, subtotal, total, status, created_at)
       VALUES ($1, $2, $3, $4, $4, $5, ${at}) RETURNING id`, [`DI${sfx}${code}`, p1, branchId, total, status]);
    if (status !== 'draft') {
      await pool.query(
        `INSERT INTO journal_entries (entry_number, description, status, branch_id, reference_type, reference_id)
         VALUES ($1, 'إصدار فاتورة', 'posted', $2, 'invoice_issue', $3)`, [`DJ${sfx}${code}`, branchId, String(inv.id)]);
    }
  };
  await invoice('1', 300, 'approved', ago(1));
  await invoice('2', 999, 'draft', ago(1)); // not revenue
  await invoice('3', 200, 'paid', `NOW() - INTERVAL '7 days' - INTERVAL '1 minute'`);

  const er = (code, level, status) => pool.query(
    `INSERT INTO er_tickets (ticket_number, patient_id, complaint, triage_level, status, branch_id) VALUES ($1, $2, 'ألم', $3, $4, $5)`,
    [`DE${sfx}${code}`, p1, level, status, branchId]);
  await er('1', 1, 'triaged');
  await er('2', null, 'waiting');
  await er('3', 3, 'discharged'); // closed: not counted

  for (const [code, ward, status] of [['1', 'باطنة', 'occupied'], ['2', 'باطنة', 'available'], ['3', 'جراحة', 'cleaning']]) {
    await pool.query(`INSERT INTO beds (code, ward, status, branch_id) VALUES ($1, $2, $3, $4)`, [`DB${sfx}${code}`, ward, status, branchId]);
  }
});

test('day: today against the same weekday last week, hourly series of 24', async (t) => {
  if (isDatabaseMock()) return t.skip('needs DATABASE_URL');
  const reports = require('../src/modules/reports/reports.service');
  const d = await reports.dashboard(user, 'day');
  assert.equal(d.period, 'day');
  assert.equal(d.unit, 'hour');
  assert.equal(d.series.length, 24);
  assert.deepEqual(d.summary.newPatients, { now: 1, prev: 1, change: 0 });
  assert.equal(d.summary.visits.now, 2);
  assert.equal(d.summary.visits.prev, 1);
  assert.equal(d.summary.visits.change, 100);
  assert.equal(Number(d.summary.revenue.now), 300);
  assert.equal(Number(d.summary.revenue.prev), 200);
  assert.equal(d.summary.revenue.change, 50);
  assert.equal(d.series.reduce((s, x) => s + x.revenue, 0), 300);
  assert.equal(d.series.reduce((s, x) => s + x.prevRevenue, 0), 200);
  assert.equal(d.series.reduce((s, x) => s + x.visits, 0), 2);
  assert.deepEqual(
    { now: d.waiting.now, avg: d.waiting.avgMinutes, prev: d.waiting.prevAvgMinutes, seen: d.waiting.seen },
    { now: 1, avg: 2, prev: 6, seen: 1 });
  assert.ok(d.waiting.longestMinutes >= 2);
  assert.deepEqual(d.er.map((e) => [e.level, e.count]), [[1, 1], [null, 1]]);
  assert.deepEqual(d.wards, [
    { ward: 'باطنة', total: 2, occupied: 1, available: 1 },
    { ward: 'جراحة', total: 1, occupied: 0, available: 0 }
  ]);
  // The fields the screen already used are still there.
  assert.ok(Array.isArray(d.patientFlow) && Array.isArray(d.alerts) && d.trends);
});

test('week and month: daily series; last week falls in the comparison window', async (t) => {
  if (isDatabaseMock()) return t.skip('needs DATABASE_URL');
  const reports = require('../src/modules/reports/reports.service');
  const w = await reports.dashboard(user, 'week');
  assert.equal(w.unit, 'day');
  assert.equal(w.series.length, 7);
  assert.equal(Number(w.summary.revenue.now), 300);
  assert.equal(Number(w.summary.revenue.prev), 200);
  const m = await reports.dashboard(user, 'month');
  assert.equal(m.series.length, 30);
  assert.equal(Number(m.summary.revenue.now), 500);
  assert.equal(m.summary.newPatients.now, 2);
  assert.equal(m.summary.revenue.change, null); // nothing in the 30 days before
  const bad = await reports.dashboard(user, 'year');
  assert.equal(bad.period, 'day');
});

test('kpis count waiting ER patients as open', async (t) => {
  if (isDatabaseMock()) return t.skip('needs DATABASE_URL');
  const reports = require('../src/modules/reports/reports.service');
  const k = await reports.kpis(user);
  assert.equal(k.erOpen, 2);
});

test.after(async () => {
  if (isDatabaseMock() || !pool) return;
  await pool.end().catch(() => {});
});
