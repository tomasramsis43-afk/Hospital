/**
 * HR leaves: a request, an approval, and the effect on attendance.
 * - annual and casual leave draw from the employee's annual balance (calendar days, assumption)
 * - sick, maternity and other_paid leave are paid and do not touch the balance
 * - unpaid leave is written as absence, so the existing payroll deduction applies
 * Approved days are written to attendance_records, marked leave:<id> in notes so a cancel can take them back.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
const LEAVE_TYPES = {
  annual: 'سنوية', casual: 'عارضة', sick: 'مرضية', maternity: 'وضع', unpaid: 'بدون مرتب', other_paid: 'أخرى بمرتب'
};
const BALANCE_TYPES = ['annual', 'casual'];
const MAX_DAYS = 90;

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الإجازات تحتاج قاعدة بيانات', 503);
}
const bad = (msg, fields) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400, fields ? { fields } : undefined);
const iso = (d) => (d ? (d instanceof Date ? d.toLocaleDateString('en-CA') : String(d).slice(0, 10)) : null);

function mapLeave(r) {
  return {
    id: Number(r.id), employeeId: r.employee_id, employeeCode: r.employee_code, employeeName: r.full_name,
    type: r.leave_type, typeName: LEAVE_TYPES[r.leave_type], startDate: iso(r.start_date), endDate: iso(r.end_date),
    days: r.days, reason: r.reason, status: r.status, decidedAt: r.decided_at, decisionNote: r.decision_note,
    createdAt: r.created_at
  };
}

function parseRange(startDate, endDate) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(String(startDate || ''))) throw bad('تاريخ بداية الإجازة غير صحيح', ['startDate']);
  if (!re.test(String(endDate || ''))) throw bad('تاريخ نهاية الإجازة غير صحيح', ['endDate']);
  const a = Date.parse(`${startDate}T00:00:00Z`); const b = Date.parse(`${endDate}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) throw bad('تاريخ غير صحيح');
  if (b < a) throw bad('نهاية الإجازة قبل بدايتها', ['endDate']);
  const days = Math.round((b - a) / 86400000) + 1;
  if (days > MAX_DAYS) throw bad(`الإجازة لا تزيد عن ${MAX_DAYS} يوماً`, ['endDate']);
  return days;
}

/** Days of the employee's annual balance used (approved) and held (pending) in a calendar year. */
async function balanceOf(client, employeeId, year, excludeId = null) {
  const { rows } = await client.query(
    `SELECT e.annual_leave_days AS entitlement,
            COALESCE(SUM(GREATEST(0,
              (LEAST(l.end_date, make_date($2, 12, 31)) - GREATEST(l.start_date, make_date($2, 1, 1)) + 1)))
              FILTER (WHERE l.status = 'approved'), 0)::int AS used,
            COALESCE(SUM(GREATEST(0,
              (LEAST(l.end_date, make_date($2, 12, 31)) - GREATEST(l.start_date, make_date($2, 1, 1)) + 1)))
              FILTER (WHERE l.status = 'pending'), 0)::int AS pending
       FROM employees e
       LEFT JOIN leave_requests l ON l.employee_id = e.id AND l.leave_type IN ('annual', 'casual')
            AND l.status IN ('approved', 'pending') AND ($3::bigint IS NULL OR l.id <> $3)
            AND l.start_date <= make_date($2, 12, 31) AND l.end_date >= make_date($2, 1, 1)
      WHERE e.id = $1
      GROUP BY e.annual_leave_days`, [employeeId, year, excludeId]);
  const r = rows[0] || { entitlement: 21, used: 0, pending: 0 };
  return { year, entitlement: r.entitlement, used: r.used, pending: r.pending, remaining: r.entitlement - r.used - r.pending };
}

async function getBalance(employeeId, year, user) {
  requireDb();
  const y = Number(year) || new Date().getFullYear();
  return withUserContext(user, async (client) => {
    const e = await client.query('SELECT id FROM employees WHERE id = $1 AND branch_id = $2', [employeeId, branchOf(user)]);
    if (!e.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
    return balanceOf(client, employeeId, y);
  });
}

async function listLeaves(user, { status = null, employeeId = null, year = null } = {}) {
  requireDb();
  const params = [branchOf(user)];
  const where = ['l.branch_id = $1'];
  if (status && ['pending', 'approved', 'rejected', 'cancelled'].includes(status)) { params.push(status); where.push(`l.status = $${params.length}`); }
  if (employeeId) { params.push(Number(employeeId)); where.push(`l.employee_id = $${params.length}`); }
  if (year) { params.push(Number(year)); where.push(`(EXTRACT(YEAR FROM l.start_date) = $${params.length} OR EXTRACT(YEAR FROM l.end_date) = $${params.length})`); }
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT l.*, e.employee_code, e.full_name FROM leave_requests l JOIN employees e ON e.id = l.employee_id
        WHERE ${where.join(' AND ')} ORDER BY (l.status = 'pending') DESC, l.start_date DESC, l.id DESC LIMIT 500`, params);
    return rows.map(mapLeave);
  });
}

async function assertNoOverlap(client, employeeId, startDate, endDate, excludeId = null) {
  const { rows } = await client.query(
    `SELECT id FROM leave_requests WHERE employee_id = $1 AND status IN ('pending', 'approved')
        AND start_date <= $3::date AND end_date >= $2::date AND ($4::bigint IS NULL OR id <> $4) LIMIT 1`,
    [employeeId, startDate, endDate, excludeId]);
  if (rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'للموظف إجازة أخرى تتقاطع مع هذه الفترة', 409, { fields: ['startDate'] });
}

async function assertBalance(client, employeeId, type, startDate, endDate, days, excludeId = null) {
  if (!BALANCE_TYPES.includes(type)) return;
  // a request across New Year draws from both years
  const y1 = Number(startDate.slice(0, 4)); const y2 = Number(endDate.slice(0, 4));
  for (let y = y1; y <= y2; y += 1) {
    const from = y === y1 ? startDate : `${y}-01-01`; const to = y === y2 ? endDate : `${y}-12-31`;
    const need = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
    const bal = await balanceOf(client, employeeId, y, excludeId);
    if (need > bal.remaining) {
      throw new AppError(ErrorCodes.CONFLICT, `رصيد الإجازة السنوية لا يكفي (المتبقي ${Math.max(0, bal.remaining)} يوم في ${y})`, 409, { fields: ['days'] });
    }
  }
}

async function requestLeave(data, user) {
  requireDb();
  const employeeId = Number(data.employeeId);
  const type = String(data.type || '');
  if (!employeeId) throw bad('اختر الموظف', ['employeeId']);
  if (!LEAVE_TYPES[type]) throw bad('نوع الإجازة غير صحيح', ['type']);
  const days = parseRange(data.startDate, data.endDate);
  const reason = data.reason ? String(data.reason).trim().slice(0, 300) : null;
  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [880000 + employeeId]);
    const e = await client.query('SELECT id FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true', [employeeId, branchOf(user)]);
    if (!e.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود أو منتهي الخدمة', 404);
    await assertNoOverlap(client, employeeId, data.startDate, data.endDate);
    await assertBalance(client, employeeId, type, data.startDate, data.endDate, days);
    const { rows } = await client.query(
      `INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, reason, requested_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [employeeId, type, data.startDate, data.endDate, days, reason, user?.id ?? null, branchOf(user)]);
    await audit.record(client, { user, action: 'hr.leave_request', entity: 'leave', entityId: rows[0].id });
    return mapLeave(rows[0]);
  }, user);
}

/** Writes the approved days to attendance; a day the employee already worked (check-in) is left alone. */
async function writeAttendance(client, leave, user) {
  const status = leave.leave_type === 'unpaid' ? 'absent' : 'leave';
  await client.query(
    `INSERT INTO attendance_records (employee_id, work_date, status, notes, branch_id, created_by)
     SELECT $1, d::date, $4, $5, $2, $3 FROM generate_series($6::date, $7::date, interval '1 day') AS d
     ON CONFLICT (employee_id, work_date) DO UPDATE
       SET status = EXCLUDED.status, notes = EXCLUDED.notes
     WHERE attendance_records.check_in_at IS NULL`,
    [leave.employee_id, leave.branch_id, user?.id ?? null, status, `leave:${leave.id} ${LEAVE_TYPES[leave.leave_type]}`,
      iso(leave.start_date), iso(leave.end_date)]);
}

async function decide(id, action, note, user) {
  requireDb();
  if (!['approve', 'reject'].includes(action)) throw bad('إجراء غير معروف');
  return withTransaction(async (client) => {
    const cur = await client.query('SELECT * FROM leave_requests WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    const leave = cur.rows[0];
    if (!leave) throw new AppError(ErrorCodes.NOT_FOUND, 'طلب الإجازة غير موجود', 404);
    if (leave.status !== 'pending') throw new AppError(ErrorCodes.CONFLICT, 'تم البت في هذا الطلب من قبل', 409);
    if (action === 'approve') {
      await client.query('SELECT pg_advisory_xact_lock($1)', [880000 + leave.employee_id]);
      await assertNoOverlap(client, leave.employee_id, iso(leave.start_date), iso(leave.end_date), leave.id);
      await assertBalance(client, leave.employee_id, leave.leave_type, iso(leave.start_date), iso(leave.end_date), leave.days, leave.id);
    }
    const { rows } = await client.query(
      `UPDATE leave_requests SET status = $2, decided_by = $3, decided_at = NOW(), decision_note = $4
        WHERE id = $1 RETURNING *`,
      [id, action === 'approve' ? 'approved' : 'rejected', user?.id ?? null, note ? String(note).trim().slice(0, 300) : null]);
    if (action === 'approve') await writeAttendance(client, rows[0], user);
    await audit.record(client, { user, action: `hr.leave_${action}`, entity: 'leave', entityId: id });
    return mapLeave({ ...rows[0], ...(await empInfo(client, rows[0].employee_id)) });
  }, user);
}

async function empInfo(client, employeeId) {
  const { rows } = await client.query('SELECT employee_code, full_name FROM employees WHERE id = $1', [employeeId]);
  return rows[0] || {};
}

/** A pending or approved leave can be cancelled; its attendance rows go back unless the employee worked that day. */
async function cancelLeave(id, user) {
  requireDb();
  return withTransaction(async (client) => {
    const cur = await client.query('SELECT * FROM leave_requests WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    const leave = cur.rows[0];
    if (!leave) throw new AppError(ErrorCodes.NOT_FOUND, 'طلب الإجازة غير موجود', 404);
    if (!['pending', 'approved'].includes(leave.status)) throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن إلغاء هذا الطلب', 409);
    if (leave.status === 'approved') {
      await client.query(
        `DELETE FROM attendance_records WHERE employee_id = $1 AND check_in_at IS NULL AND notes LIKE $2
            AND work_date BETWEEN $3::date AND $4::date`,
        [leave.employee_id, `leave:${leave.id} %`, iso(leave.start_date), iso(leave.end_date)]);
    }
    const { rows } = await client.query(`UPDATE leave_requests SET status = 'cancelled', decided_by = $2, decided_at = NOW() WHERE id = $1 RETURNING *`, [id, user?.id ?? null]);
    await audit.record(client, { user, action: 'hr.leave_cancel', entity: 'leave', entityId: id });
    return mapLeave({ ...rows[0], ...(await empInfo(client, rows[0].employee_id)) });
  }, user);
}

module.exports = { LEAVE_TYPES, listLeaves, getBalance, requestLeave, decide, cancelLeave };
