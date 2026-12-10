/**
 * Overtime from attendance.
 *
 * For each day an employee checked in and out, the minutes worked beyond the rostered shift are
 * overtime. A day with no roster entry, in a month where the employee has a roster, is the weekly
 * rest day: all of it is overtime at the rest-day rate. An employee with no roster that month is
 * measured against the branch's default day length. Minutes inside the night window are paid at
 * the night rate. The hourly wage is the base salary divided by the monthly hours.
 *
 * The result is a proposal. HR approves it per employee, which writes one variable-pay line
 * (payroll_adjustments, source 'attendance') that the payroll run picks up. Approving again
 * replaces that line, so the figure always matches the latest attendance.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
const DAY = 1440;
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

const DEFAULT_RULES = {
  dayRate: 1.35, nightRate: 1.7, restDayRate: 2, nightStart: '19:00', nightEnd: '07:00',
  monthlyHours: 240, defaultDayHours: 8, minMinutes: 30, countEarlyArrival: false
};

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الرواتب تحتاج قاعدة بيانات', 503);
}
const bad = (msg, fields) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400, fields ? { fields } : undefined);
const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
const hhmm = (t) => String(t).slice(0, 5);

function parsePeriod(year, month) {
  const y = Number(year); const m = Number(month);
  if (!Number.isInteger(y) || y < 2000 || y > 2100 || !Number.isInteger(m) || m < 1 || m > 12) {
    throw bad('سنة وشهر غير صالحين', ['year', 'month']);
  }
  return { y, m };
}

function mapRules(r) {
  if (!r) return { ...DEFAULT_RULES };
  return {
    dayRate: Number(r.day_rate), nightRate: Number(r.night_rate), restDayRate: Number(r.rest_day_rate),
    nightStart: hhmm(r.night_start), nightEnd: hhmm(r.night_end), monthlyHours: Number(r.monthly_hours),
    defaultDayHours: Number(r.default_day_hours), minMinutes: Number(r.min_minutes), countEarlyArrival: r.count_early_arrival
  };
}

/** Minutes of [a, b) that fall in the night window, with a and b counted from the work day's midnight. */
function nightMinutes(a, b, rules) {
  const ns = toMin(rules.nightStart); const ne = toMin(rules.nightEnd);
  let total = 0;
  for (let d = -1; d <= 2; d++) {
    const start = d * DAY + ns;
    const end = ns > ne ? (d + 1) * DAY + ne : d * DAY + ne;
    total += Math.max(0, Math.min(b, end) - Math.max(a, start));
  }
  return total;
}

/**
 * One day's overtime. inMin/outMin are minutes from the work day's midnight (outMin may pass 1440).
 * shift is { start, end } in minutes, or null. Returns minutes split into day, night and rest-day.
 */
function computeDay({ inMin, outMin, shift, restDay, rules }) {
  const worked = outMin - inMin;
  const none = { workedMin: Math.max(0, worked), overtimeMin: 0, dayMin: 0, nightMin: 0, restMin: 0 };
  if (!(worked > 0)) return none;
  if (restDay) {
    if (worked < rules.minMinutes) return none;
    return { workedMin: worked, overtimeMin: worked, dayMin: 0, nightMin: 0, restMin: worked };
  }
  const segments = [];
  if (shift) {
    const s = shift.start;
    const e = shift.end <= shift.start ? shift.end + DAY : shift.end;
    if (outMin > e) segments.push([Math.max(e, inMin), outMin]);
    if (rules.countEarlyArrival && inMin < s) segments.push([inMin, Math.min(s, outMin)]);
  } else {
    const from = inMin + rules.defaultDayHours * 60;
    if (outMin > from) segments.push([from, outMin]);
  }
  const total = segments.reduce((n, [a, b]) => n + (b - a), 0);
  if (total <= 0 || total < rules.minMinutes) return none;
  const night = segments.reduce((n, [a, b]) => n + nightMinutes(a, b, rules), 0);
  return { workedMin: worked, overtimeMin: total, dayMin: total - night, nightMin: night, restMin: 0 };
}

function priceMinutes({ dayMin, nightMin, restMin }, hourly, rules) {
  return round2(hourly * ((dayMin / 60) * rules.dayRate + (nightMin / 60) * rules.nightRate + (restMin / 60) * rules.restDayRate));
}

async function loadRules(client, user) {
  const { rows } = await client.query('SELECT * FROM hr_overtime_rules WHERE branch_id = $1', [branchOf(user)]);
  return mapRules(rows[0]);
}

async function periodIsLocked(client, user, y, m) {
  const { rows } = await client.query(
    'SELECT status FROM payroll_runs WHERE branch_id = $1 AND period_year = $2 AND period_month = $3', [branchOf(user), y, m]);
  return !!rows[0] && rows[0].status !== 'draft';
}

/** The period's overtime per employee, from attendance and the roster. */
async function computePeriod(client, user, y, m, employeeIds = null) {
  const rules = await loadRules(client, user);
  const params = [branchOf(user), y, m];
  let empFilter = '';
  if (employeeIds) { params.push(employeeIds); empFilter = ` AND e.id = ANY($${params.length}::int[])`; }
  const { rows } = await client.query(
    `WITH roster AS (
       SELECT employee_id, COUNT(*)::int AS n FROM shift_assignments
        WHERE branch_id = $1 AND work_date >= make_date($2, $3, 1) AND work_date < make_date($2, $3, 1) + INTERVAL '1 month'
        GROUP BY employee_id)
     SELECT e.id AS employee_id, e.employee_code, e.full_name, e.department, e.base_salary,
            a.work_date::text AS work_date, a.status, a.check_in_at, a.check_out_at,
            EXTRACT(EPOCH FROM ((a.check_in_at AT TIME ZONE 'Africa/Cairo') - a.work_date::timestamp)) / 60 AS in_min,
            EXTRACT(EPOCH FROM ((a.check_out_at AT TIME ZONE 'Africa/Cairo') - a.work_date::timestamp)) / 60 AS out_min,
            ws.name AS shift_name, ws.start_time, ws.end_time, COALESCE(r.n, 0) AS roster_days
       FROM employees e
       JOIN attendance_records a ON a.employee_id = e.id AND a.branch_id = $1
            AND a.work_date >= make_date($2, $3, 1) AND a.work_date < make_date($2, $3, 1) + INTERVAL '1 month'
       LEFT JOIN shift_assignments sa ON sa.employee_id = e.id AND sa.work_date = a.work_date
       LEFT JOIN work_shifts ws ON ws.id = sa.shift_id
       LEFT JOIN roster r ON r.employee_id = e.id
      WHERE e.branch_id = $1 AND e.is_active = true AND a.status = 'present' AND a.check_in_at IS NOT NULL ${empFilter}
      ORDER BY e.full_name, a.work_date`, params);

  const byEmp = new Map();
  for (const r of rows) {
    let emp = byEmp.get(r.employee_id);
    if (!emp) {
      const base = Number(r.base_salary) || 0;
      emp = {
        employeeId: r.employee_id, employeeCode: r.employee_code, fullName: r.full_name, department: r.department,
        baseSalary: base, hourly: round2(base / rules.monthlyHours), hasRoster: r.roster_days > 0,
        days: [], missingCheckout: [], dayMin: 0, nightMin: 0, restMin: 0
      };
      byEmp.set(r.employee_id, emp);
    }
    if (!r.check_out_at) { emp.missingCheckout.push(r.work_date); continue; }
    const shift = r.start_time ? { start: toMin(r.start_time), end: toMin(r.end_time) } : null;
    const restDay = !shift && emp.hasRoster;
    const d = computeDay({ inMin: Math.round(Number(r.in_min)), outMin: Math.round(Number(r.out_min)), shift, restDay, rules });
    if (d.overtimeMin > 0) {
      emp.days.push({
        date: r.work_date, shift: shift ? { name: r.shift_name, start: hhmm(r.start_time), end: hhmm(r.end_time) } : null,
        restDay, checkIn: r.check_in_at, checkOut: r.check_out_at, ...d
      });
      emp.dayMin += d.dayMin; emp.nightMin += d.nightMin; emp.restMin += d.restMin;
    }
  }
  const list = [...byEmp.values()].map((e) => ({
    ...e, overtimeMin: e.dayMin + e.nightMin + e.restMin, amount: priceMinutes(e, e.hourly, rules)
  }));
  return { rules, list };
}

async function getRules(user) {
  requireDb();
  return withUserContext(user, (client) => loadRules(client, user));
}

async function updateRules(data = {}, user) {
  requireDb();
  const r = { ...DEFAULT_RULES, ...data };
  const rate = (v, f) => { const n = Number(v); if (!(n >= 1 && n <= 5)) throw bad('معامل الأجر بين 1 و 5', [f]); return n; };
  const time = (v, f) => { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) throw bad('وقت غير صالح', [f]); return String(v); };
  const vals = {
    dayRate: rate(r.dayRate, 'dayRate'), nightRate: rate(r.nightRate, 'nightRate'), restDayRate: rate(r.restDayRate, 'restDayRate'),
    nightStart: time(r.nightStart, 'nightStart'), nightEnd: time(r.nightEnd, 'nightEnd'),
    monthlyHours: Number(r.monthlyHours), defaultDayHours: Number(r.defaultDayHours), minMinutes: Number(r.minMinutes),
    countEarlyArrival: r.countEarlyArrival === true || r.countEarlyArrival === 'true'
  };
  if (!(vals.monthlyHours > 0 && vals.monthlyHours <= 400)) throw bad('ساعات الشهر غير صالحة', ['monthlyHours']);
  if (!(vals.defaultDayHours > 0 && vals.defaultDayHours <= 24)) throw bad('ساعات اليوم غير صالحة', ['defaultDayHours']);
  if (!(Number.isInteger(vals.minMinutes) && vals.minMinutes >= 0 && vals.minMinutes <= 240)) throw bad('الحد الأدنى بالدقائق بين 0 و 240', ['minMinutes']);
  return withTransaction(async (client) => {
    await client.query(
      `INSERT INTO hr_overtime_rules (branch_id, day_rate, night_rate, rest_day_rate, night_start, night_end, monthly_hours,
         default_day_hours, min_minutes, count_early_arrival, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
       ON CONFLICT (branch_id) DO UPDATE SET day_rate = $2, night_rate = $3, rest_day_rate = $4, night_start = $5, night_end = $6,
         monthly_hours = $7, default_day_hours = $8, min_minutes = $9, count_early_arrival = $10, updated_by = $11, updated_at = NOW()`,
      [branchOf(user), vals.dayRate, vals.nightRate, vals.restDayRate, vals.nightStart, vals.nightEnd, vals.monthlyHours,
        vals.defaultDayHours, vals.minMinutes, vals.countEarlyArrival, user?.id ?? null]);
    await audit.record(client, { user, action: 'hr.overtime_rules', entity: 'hr_overtime_rules', entityId: branchOf(user), after: vals });
    return loadRules(client, user);
  }, user);
}

/** The period's proposal next to what was already approved and any overtime HR typed by hand. */
async function calculate({ year, month } = {}, user) {
  requireDb();
  const { y, m } = parsePeriod(year, month);
  return withUserContext(user, async (client) => {
    const { rules, list } = await computePeriod(client, user, y, m);
    const { rows: adj } = await client.query(
      `SELECT employee_id, source, id, amount FROM payroll_adjustments
        WHERE branch_id = $1 AND period_year = $2 AND period_month = $3 AND kind = 'overtime' AND voided_at IS NULL`,
      [branchOf(user), y, m]);
    const applied = new Map(adj.filter((a) => a.source === 'attendance').map((a) => [a.employee_id, { id: Number(a.id), amount: Number(a.amount) }]));
    const manual = new Map();
    for (const a of adj.filter((x) => x.source !== 'attendance')) manual.set(a.employee_id, round2((manual.get(a.employee_id) || 0) + Number(a.amount)));
    const employees = list
      .filter((e) => e.overtimeMin > 0 || e.missingCheckout.length || applied.has(e.employeeId))
      .map((e) => ({ ...e, applied: applied.get(e.employeeId) || null, manualOvertime: manual.get(e.employeeId) || 0 }));
    // An approved line whose attendance has since disappeared still shows, so it can be cleared.
    for (const [employeeId, a] of applied) {
      if (!employees.some((e) => e.employeeId === employeeId)) {
        const { rows: [e] } = await client.query('SELECT employee_code, full_name, department FROM employees WHERE id = $1', [employeeId]);
        employees.push({ employeeId, employeeCode: e?.employee_code, fullName: e?.full_name, department: e?.department, days: [], missingCheckout: [],
          dayMin: 0, nightMin: 0, restMin: 0, overtimeMin: 0, amount: 0, applied: a, manualOvertime: manual.get(employeeId) || 0 });
      }
    }
    return { year: y, month: m, locked: await periodIsLocked(client, user, y, m), rules, employees };
  });
}

/** Writes (or replaces) each employee's attendance-overtime line for the period. */
async function apply({ year, month, employeeIds } = {}, user) {
  requireDb();
  const { y, m } = parsePeriod(year, month);
  const ids = Array.isArray(employeeIds) ? [...new Set(employeeIds.map(Number))].filter((n) => Number.isInteger(n) && n > 0) : [];
  if (!ids.length) throw bad('اختر موظفاً واحداً على الأقل', ['employeeIds']);
  return withTransaction(async (client) => {
    // Serialise against payroll generation and approval for the same period.
    await client.query(
      'SELECT id FROM payroll_runs WHERE branch_id = $1 AND period_year = $2 AND period_month = $3 FOR UPDATE', [branchOf(user), y, m]);
    if (await periodIsLocked(client, user, y, m)) {
      throw new AppError(ErrorCodes.CONFLICT, 'مسير هذه الفترة معتمد أو مدفوع ولا يمكن تعديل بنوده', 409);
    }
    const { list } = await computePeriod(client, user, y, m, ids);
    const results = [];
    for (const employeeId of ids) {
      const e = list.find((x) => x.employeeId === employeeId);
      await client.query(
        `UPDATE payroll_adjustments SET voided_at = NOW(), voided_by = $4
          WHERE employee_id = $1 AND period_year = $2 AND period_month = $3 AND source = 'attendance' AND voided_at IS NULL`,
        [employeeId, y, m, user?.id ?? null]);
      if (!e || !(e.amount > 0)) { results.push({ employeeId, amount: 0, adjustmentId: null }); continue; }
      const hours = round2(e.overtimeMin / 60);
      const details = { dayMin: e.dayMin, nightMin: e.nightMin, restMin: e.restMin, hourly: e.hourly, days: e.days.length };
      const { rows: [row] } = await client.query(
        `INSERT INTO payroll_adjustments (employee_id, period_year, period_month, kind, amount, note, branch_id, created_by, source, details)
         VALUES ($1, $2, $3, 'overtime', $4, $5, $6, $7, 'attendance', $8) RETURNING id`,
        [employeeId, y, m, e.amount, `ساعات إضافية من الحضور: ${hours} ساعة في ${e.days.length} يوم`, branchOf(user), user?.id ?? null, details]);
      await audit.record(client, { user, action: 'hr.overtime_apply', entity: 'payroll_adjustment', entityId: row.id,
        after: { employeeId, year: y, month: m, amount: e.amount, ...details } });
      results.push({ employeeId, amount: e.amount, hours, adjustmentId: Number(row.id) });
    }
    return { year: y, month: m, results };
  }, user);
}

module.exports = { getRules, updateRules, calculate, apply, computeDay, nightMinutes, priceMinutes, DEFAULT_RULES };
