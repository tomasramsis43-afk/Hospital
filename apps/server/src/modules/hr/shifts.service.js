/**
 * HR shifts: shift templates and the staff roster.
 * One shift per employee per day. A day on an approved leave cannot be rostered;
 * bulk operations skip such days and report them.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
const MAX_RANGE = 62;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الورديات تحتاج قاعدة بيانات', 503);
}
const bad = (msg, fields) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400, fields ? { fields } : undefined);
const hhmm = (t) => (t ? String(t).slice(0, 5) : null);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

function checkDate(v, field) {
  if (!DATE_RE.test(String(v || '')) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw bad('تاريخ غير صحيح', [field]);
  return String(v);
}
function checkRange(from, to) {
  const a = checkDate(from, 'from'); const b = checkDate(to || from, 'to');
  const n = Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000) + 1;
  if (n < 1) throw bad('نهاية الفترة قبل بدايتها', ['to']);
  if (n > MAX_RANGE) throw bad(`الفترة لا تزيد عن ${MAX_RANGE} يوماً`, ['to']);
  return { from: a, to: b, days: n };
}

const mapShift = (r) => ({
  id: r.id, name: r.name, startTime: hhmm(r.start_time), endTime: hhmm(r.end_time), isActive: r.is_active,
  overnight: hhmm(r.end_time) <= hhmm(r.start_time)
});

async function listTemplates(user, { all = false } = {}) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM work_shifts WHERE branch_id = $1 AND ($2::boolean OR is_active) ORDER BY start_time, name`,
      [branchOf(user), all]);
    return rows.map(mapShift);
  });
}

function readTemplate(data) {
  const name = String(data.name || '').trim();
  if (!name) throw bad('اسم الوردية مطلوب', ['name']);
  if (name.length > 60) throw bad('اسم الوردية طويل', ['name']);
  const t = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!t.test(String(data.startTime || ''))) throw bad('وقت بداية الوردية غير صحيح', ['startTime']);
  if (!t.test(String(data.endTime || ''))) throw bad('وقت نهاية الوردية غير صحيح', ['endTime']);
  if (data.startTime === data.endTime) throw bad('بداية الوردية ونهايتها متطابقتان', ['endTime']);
  return { name, startTime: data.startTime, endTime: data.endTime, isActive: data.isActive === undefined ? true : !!data.isActive };
}

async function saveTemplate(data, user) {
  requireDb();
  const t = readTemplate(data);
  const id = data.id ? Number(data.id) : null;
  try {
    return await withTransaction(async (client) => {
      let row;
      if (id) {
        const res = await client.query(
          `UPDATE work_shifts SET name = $3, start_time = $4, end_time = $5, is_active = $6
            WHERE id = $1 AND branch_id = $2 RETURNING *`, [id, branchOf(user), t.name, t.startTime, t.endTime, t.isActive]);
        row = res.rows[0];
        if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'الوردية غير موجودة', 404);
      } else {
        const res = await client.query(
          `INSERT INTO work_shifts (branch_id, name, start_time, end_time, is_active) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
          [branchOf(user), t.name, t.startTime, t.endTime, t.isActive]);
        row = res.rows[0];
      }
      await audit.record(client, { user, action: id ? 'hr.shift_update' : 'hr.shift_create', entity: 'work_shift', entityId: row.id });
      return mapShift(row);
    }, user);
  } catch (err) {
    if (err.code === '23505') throw new AppError(ErrorCodes.CONFLICT, 'توجد وردية بنفس الاسم', 409, { fields: ['name'] });
    throw err;
  }
}

/** The roster for [from, from + days): employees with their shift per day, leave days, and coverage per shift. */
async function getRoster(user, { from, days = 7, department = null } = {}) {
  requireDb();
  const f = checkDate(from, 'from');
  const span = Math.min(Math.max(parseInt(days, 10) || 7, 1), 31);
  const to = addDays(f, span - 1);
  return withUserContext(user, async (client) => {
    const dep = department ? String(department) : null;
    const [emps, asg, lv, tpl] = await Promise.all([
      client.query(
        `SELECT id, employee_code, full_name, department, job_title FROM employees
          WHERE branch_id = $1 AND is_active = true AND ($2::text IS NULL OR COALESCE(NULLIF(BTRIM(department), ''), 'عام') = $2)
          ORDER BY COALESCE(department, ''), full_name`, [branchOf(user), dep]),
      client.query(
        `SELECT employee_id, shift_id, work_date::text AS d FROM shift_assignments
          WHERE branch_id = $1 AND work_date BETWEEN $2::date AND $3::date`, [branchOf(user), f, to]),
      client.query(
        `SELECT employee_id, leave_type, start_date::text AS s, end_date::text AS e FROM leave_requests
          WHERE branch_id = $1 AND status = 'approved' AND start_date <= $3::date AND end_date >= $2::date`, [branchOf(user), f, to]),
      client.query(`SELECT * FROM work_shifts WHERE branch_id = $1 AND is_active ORDER BY start_time, name`, [branchOf(user)])
    ]);
    const dates = Array.from({ length: span }, (_, i) => addDays(f, i));
    const shiftOf = new Map(asg.rows.map((r) => [`${r.employee_id}|${r.d}`, r.shift_id]));
    const onLeave = (empId, d) => lv.rows.some((l) => l.employee_id === empId && l.s <= d && l.e >= d);
    const coverage = Object.fromEntries(dates.map((d) => [d, {}]));
    const rows = emps.rows.map((e) => {
      const cells = {};
      for (const d of dates) {
        const sid = shiftOf.get(`${e.id}|${d}`) || null;
        const leave = onLeave(e.id, d);
        cells[d] = { shiftId: sid, leave };
        if (sid && !leave) coverage[d][sid] = (coverage[d][sid] || 0) + 1;
      }
      return { employeeId: e.id, employeeCode: e.employee_code, fullName: e.full_name, department: e.department, jobTitle: e.job_title, cells };
    });
    return { from: f, to, dates, shifts: tpl.rows.map(mapShift), rows, coverage };
  });
}

async function leaveDays(client, employeeId, from, to) {
  const { rows } = await client.query(
    `SELECT d::date::text AS d FROM generate_series($2::date, $3::date, interval '1 day') AS d
      WHERE EXISTS (SELECT 1 FROM leave_requests l WHERE l.employee_id = $1 AND l.status = 'approved'
                     AND l.start_date <= d::date AND l.end_date >= d::date)`, [employeeId, from, to]);
  return new Set(rows.map((r) => r.d));
}

async function assertEmployee(client, employeeId, user) {
  const { rows } = await client.query('SELECT id FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true', [employeeId, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود أو منتهي الخدمة', 404);
}

/** Puts an employee on a shift for each day of the range, skipping days on approved leave. */
async function assign({ employeeId, shiftId, from, to }, user) {
  requireDb();
  const empId = Number(employeeId); const sid = Number(shiftId);
  if (!empId) throw bad('اختر الموظف', ['employeeId']);
  if (!sid) throw bad('اختر الوردية', ['shiftId']);
  const range = checkRange(from, to);
  return withTransaction(async (client) => {
    await assertEmployee(client, empId, user);
    const sh = await client.query('SELECT id FROM work_shifts WHERE id = $1 AND branch_id = $2 AND is_active = true', [sid, branchOf(user)]);
    if (!sh.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الوردية غير موجودة', 404);
    const skipped = await leaveDays(client, empId, range.from, range.to);
    if (range.days === 1 && skipped.size) {
      throw new AppError(ErrorCodes.CONFLICT, 'الموظف في إجازة معتمدة في هذا اليوم', 409, { fields: ['from'] });
    }
    const { rows } = await client.query(
      `INSERT INTO shift_assignments (employee_id, shift_id, work_date, branch_id, created_by)
       SELECT $1, $2, d::date, $3, $4 FROM generate_series($5::date, $6::date, interval '1 day') AS d
        WHERE NOT (d::date::text = ANY($7::text[]))
       ON CONFLICT (employee_id, work_date) DO UPDATE SET shift_id = EXCLUDED.shift_id, created_by = EXCLUDED.created_by
       RETURNING work_date::text AS d`,
      [empId, sid, branchOf(user), user?.id ?? null, range.from, range.to, [...skipped]]);
    await audit.record(client, { user, action: 'hr.shift_assign', entity: 'employee', entityId: empId });
    return { assigned: rows.length, skippedLeaveDays: [...skipped].sort() };
  }, user);
}

async function clear({ employeeId, from, to }, user) {
  requireDb();
  const empId = Number(employeeId);
  if (!empId) throw bad('اختر الموظف', ['employeeId']);
  const range = checkRange(from, to);
  return withTransaction(async (client) => {
    const res = await client.query(
      `DELETE FROM shift_assignments WHERE employee_id = $1 AND branch_id = $2 AND work_date BETWEEN $3::date AND $4::date`,
      [empId, branchOf(user), range.from, range.to]);
    await audit.record(client, { user, action: 'hr.shift_clear', entity: 'employee', entityId: empId });
    return { cleared: res.rowCount };
  }, user);
}

/** Repeats the 7 days starting at weekStart on the following 7 days (leave days and ended employees skipped). */
async function copyWeek({ weekStart }, user) {
  requireDb();
  const start = checkDate(weekStart, 'weekStart');
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO shift_assignments (employee_id, shift_id, work_date, branch_id, created_by)
       SELECT a.employee_id, a.shift_id, a.work_date + 7, a.branch_id, $4
         FROM shift_assignments a
         JOIN employees e ON e.id = a.employee_id AND e.is_active = true
         JOIN work_shifts s ON s.id = a.shift_id AND s.is_active = true
        WHERE a.branch_id = $1 AND a.work_date BETWEEN $2::date AND $3::date
          AND NOT EXISTS (SELECT 1 FROM leave_requests l WHERE l.employee_id = a.employee_id AND l.status = 'approved'
                           AND l.start_date <= a.work_date + 7 AND l.end_date >= a.work_date + 7)
       ON CONFLICT (employee_id, work_date) DO NOTHING
       RETURNING id`,
      [branchOf(user), start, addDays(start, 6), user?.id ?? null]);
    await audit.record(client, { user, action: 'hr.shift_copy_week', entity: 'roster', entityId: 0 });
    return { copied: rows.length, targetWeekStart: addDays(start, 7) };
  }, user);
}

/**
 * Doctors on shift right now (Cairo time), for reception to pick who performs a procedure or takes an ER case.
 * A shift that crosses midnight counts from yesterday's roster too. Doctors on approved leave are left out.
 */
async function doctorsOnShift(user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `WITH now_local AS (SELECT (NOW() AT TIME ZONE 'Africa/Cairo') AS t)
       SELECT e.id AS employee_id, e.user_id, e.full_name, s.name AS shift_name, s.start_time, s.end_time
         FROM shift_assignments a
         JOIN work_shifts s ON s.id = a.shift_id
         JOIN employees e ON e.id = a.employee_id AND e.is_active = true AND e.is_doctor = true
         CROSS JOIN now_local n
        WHERE a.branch_id = $1
          AND (
            -- today's shift: same-day, or the evening part of an overnight shift
            (a.work_date = n.t::date AND n.t::time >= s.start_time AND (s.end_time > s.start_time AND n.t::time < s.end_time OR s.end_time < s.start_time))
            -- yesterday's overnight shift, still running after midnight
            OR (a.work_date = n.t::date - 1 AND s.end_time < s.start_time AND n.t::time < s.end_time)
          )
          AND NOT EXISTS (SELECT 1 FROM leave_requests l WHERE l.employee_id = e.id AND l.status = 'approved'
                           AND l.start_date <= n.t::date AND l.end_date >= n.t::date)
        ORDER BY e.full_name`, [branchOf(user)]);
    return rows.map((r) => ({
      employeeId: r.employee_id, userId: r.user_id || null, fullName: r.full_name,
      shiftName: r.shift_name, startTime: hhmm(r.start_time), endTime: hhmm(r.end_time)
    }));
  });
}

module.exports = { doctorsOnShift, listTemplates, saveTemplate, getRoster, assign, clear, copyWeek };
