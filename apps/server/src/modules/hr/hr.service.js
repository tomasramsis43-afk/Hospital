/**
 * HR MVP — employees + attendance check-in/out
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الموارد البشرية تحتاج قاعدة بيانات', 503);
}

const mapEmp = (r) => ({
  id: r.id,
  employeeCode: r.employee_code,
  fullName: r.full_name,
  department: r.department,
  jobTitle: r.job_title,
  phone: r.phone,
  hireDate: r.hire_date,
  userId: r.user_id,
  isActive: r.is_active,
  branchId: r.branch_id
});

const mapAtt = (r) => ({
  id: r.id,
  employeeId: r.employee_id,
  employeeCode: r.employee_code,
  fullName: r.full_name,
  department: r.department,
  workDate: r.work_date,
  checkInAt: r.check_in_at,
  checkOutAt: r.check_out_at,
  status: r.status,
  notes: r.notes
});

async function listEmployees(user, { activeOnly = true } = {}) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM employees
        WHERE branch_id = $1 AND ($2::boolean = false OR is_active = true)
        ORDER BY department, full_name`,
      [branchOf(user), activeOnly]
    );
    return rows.map(mapEmp);
  });
}

async function upsertEmployee(data, user) {
  requireDb();
  const {
    id = null,
    employeeCode,
    fullName,
    department = 'عام',
    jobTitle = null,
    phone = null,
    hireDate = null,
    userId = null,
    isActive = true
  } = data;
  if (!employeeCode || !fullName) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كود الموظف والاسم مطلوبان', 400);
  }
  return withTransaction(async (client) => {
    if (id) {
      const { rows } = await client.query(
        `UPDATE employees SET
           employee_code = $2, full_name = $3, department = $4, job_title = $5,
           phone = $6, hire_date = $7, user_id = $8, is_active = $9
         WHERE id = $1 AND branch_id = $10 RETURNING *`,
        [id, employeeCode, fullName, department, jobTitle, phone, hireDate, userId, isActive, branchOf(user)]
      );
      if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
      await audit.record(client, { user, action: 'hr.employee_update', entity: 'employee', entityId: id });
      return mapEmp(rows[0]);
    }
    const { rows } = await client.query(
      `INSERT INTO employees
         (employee_code, full_name, department, job_title, phone, hire_date, user_id, is_active, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (branch_id, employee_code) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         department = EXCLUDED.department,
         job_title = EXCLUDED.job_title,
         phone = EXCLUDED.phone,
         hire_date = EXCLUDED.hire_date,
         user_id = EXCLUDED.user_id,
         is_active = EXCLUDED.is_active
       RETURNING *`,
      [employeeCode, fullName, department, jobTitle, phone, hireDate, userId, isActive, branchOf(user)]
    );
    await audit.record(client, { user, action: 'hr.employee_upsert', entity: 'employee', entityId: rows[0].id });
    return mapEmp(rows[0]);
  }, user);
}

async function listAttendance(user, { date = null } = {}) {
  requireDb();
  const day = date || new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT a.*, e.employee_code, e.full_name, e.department
         FROM attendance_records a
         JOIN employees e ON e.id = a.employee_id
        WHERE a.branch_id = $1 AND a.work_date = $2::date
        ORDER BY e.department, e.full_name`,
      [branchOf(user), day]
    );
    return rows.map(mapAtt);
  });
}

async function checkIn(employeeId, user) {
  requireDb();
  return withTransaction(async (client) => {
    const emp = await client.query(
      'SELECT * FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true',
      [employeeId, branchOf(user)]
    );
    if (!emp.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
    const { rows } = await client.query(
      `INSERT INTO attendance_records (employee_id, work_date, check_in_at, status, branch_id, created_by)
       VALUES ($1, (NOW() AT TIME ZONE 'Africa/Cairo')::date, NOW(), 'present', $2, $3)
       ON CONFLICT (employee_id, work_date) DO UPDATE SET
         check_in_at = COALESCE(attendance_records.check_in_at, EXCLUDED.check_in_at),
         status = 'present'
       RETURNING *`,
      [employeeId, branchOf(user), user?.id ?? null]
    );
    await audit.record(client, { user, action: 'hr.check_in', entity: 'attendance', entityId: rows[0].id });
    return mapAtt({ ...rows[0], employee_code: emp.rows[0].employee_code, full_name: emp.rows[0].full_name, department: emp.rows[0].department });
  }, user);
}

async function checkOut(employeeId, user) {
  requireDb();
  return withTransaction(async (client) => {
    const dayRes = await client.query(
      `SELECT a.*, e.employee_code, e.full_name, e.department
         FROM attendance_records a
         JOIN employees e ON e.id = a.employee_id
        WHERE a.employee_id = $1 AND a.branch_id = $2
          AND a.work_date = (NOW() AT TIME ZONE 'Africa/Cairo')::date
        FOR UPDATE OF a`,
      [employeeId, branchOf(user)]
    );
    if (!dayRes.rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'لا يوجد حضور اليوم لهذا الموظف — سجّل الحضور أولاً', 409);
    if (!dayRes.rows[0].check_in_at) {
      throw new AppError(ErrorCodes.CONFLICT, 'لم يتم تسجيل الحضور بعد', 409);
    }
    const { rows } = await client.query(
      `UPDATE attendance_records SET check_out_at = NOW()
       WHERE id = $1 RETURNING *`,
      [dayRes.rows[0].id]
    );
    await audit.record(client, { user, action: 'hr.check_out', entity: 'attendance', entityId: rows[0].id });
    return mapAtt({ ...rows[0], employee_code: dayRes.rows[0].employee_code, full_name: dayRes.rows[0].full_name, department: dayRes.rows[0].department });
  }, user);
}

async function markAbsent(employeeId, user, notes = null) {
  requireDb();
  return withTransaction(async (client) => {
    const emp = await client.query(
      'SELECT * FROM employees WHERE id = $1 AND branch_id = $2',
      [employeeId, branchOf(user)]
    );
    if (!emp.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
    const { rows } = await client.query(
      `INSERT INTO attendance_records (employee_id, work_date, status, notes, branch_id, created_by)
       VALUES ($1, (NOW() AT TIME ZONE 'Africa/Cairo')::date, 'absent', $2, $3, $4)
       ON CONFLICT (employee_id, work_date) DO UPDATE SET status = 'absent', notes = COALESCE($2, attendance_records.notes)
       RETURNING *`,
      [employeeId, notes, branchOf(user), user?.id ?? null]
    );
    return mapAtt({ ...rows[0], employee_code: emp.rows[0].employee_code, full_name: emp.rows[0].full_name, department: emp.rows[0].department });
  }, user);
}

module.exports = { listEmployees, upsertEmployee, listAttendance, checkIn, checkOut, markAbsent };
