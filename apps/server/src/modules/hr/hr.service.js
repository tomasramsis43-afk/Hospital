/**
 * HR MVP — employees + attendance check-in/out
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { hasPermission } = require('../../../../../packages/shared/roles');
const auth = require('../auth/auth.service');
const ledger = require('../ledger/ledger.service');
const egyptPayroll = require('../../core/egypt/payrollRules');
const loans = require('./loans.service');
const { encrypt, decrypt, blindIndex } = require('../../core/crypto/fieldCrypto');
const { parseNationalId } = require('../../core/egypt/nationalId');

const branchOf = (user) => user?.branchId || 1;
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الموارد البشرية تحتاج قاعدة بيانات', 503);
}
function money(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}
function mapRun(r) {
  return {
    id: r.id,
    year: r.period_year,
    month: r.period_month,
    status: r.status,
    totalGross: Number(r.total_gross),
    totalDeductions: Number(r.total_deductions),
    totalNet: Number(r.total_net),
    createdAt: r.created_at,
    approvedAt: r.approved_at,
    paidAt: r.paid_at,
    paymentMethod: r.payment_method,
    accrualEntry: r.accrual_entry_number,
    paymentEntry: r.payment_entry_number
  };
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
  branchId: r.branch_id,
  baseSalary: r.base_salary != null ? Number(r.base_salary) : 0,
  isDoctor: !!r.is_doctor,
  isInsured: r.is_insured !== false,
  staffCategory: r.staff_category || (r.is_doctor ? 'doctor' : 'other'),
  specialties: r.catalog_specialties?.length ? r.catalog_specialties : (r.specialties || []),
  specialtyCodes: r.specialty_codes || [],
  hasAccount: !!r.user_id,
  employmentType: r.employment_type || 'permanent',
  terminationDate: dateOnly(r.termination_date),
  terminationReason: r.termination_reason || null,
  account: r.user_id && r.account_username
    ? { username: r.account_username, isActive: r.account_active !== false, roles: r.account_roles || [] }
    : null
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
      `SELECT e.*, catalog.catalog_specialties, catalog.specialty_codes,
              au.username AS account_username, au.is_active AS account_active, au.roles AS account_roles
         FROM employees e
         LEFT JOIN users au ON au.id = e.user_id
         LEFT JOIN LATERAL (
           SELECT array_agg(ref.name_ar ORDER BY ref.sort_order, ref.name_ar) AS catalog_specialties,
                  array_agg(ref.code ORDER BY ref.sort_order, ref.name_ar) AS specialty_codes
             FROM (
               SELECT DISTINCT m.code, m.name_ar, m.sort_order
                 FROM employee_specialty_assignments esa
                 JOIN medical_specialties m ON m.code = esa.specialty_code AND m.is_active = true
                WHERE esa.employee_id = e.id
             ) ref
         ) catalog ON true
        WHERE e.branch_id = $1 AND ($2::boolean = false OR e.is_active = true)
        ORDER BY e.department, e.full_name`,
      [branchOf(user), activeOnly]
    );
    return rows.map(mapEmp);
  });
}

async function syncEmployeeSpecialtyAssignments(client, employee) {
  await client.query('DELETE FROM employee_specialty_assignments WHERE employee_id = $1', [employee.id]);
  const labels = [];
  const assigned = new Map();
  const jobTitle = String(employee.job_title || '').trim();
  const department = String(employee.department || '').trim();
  if (jobTitle === 'طبيب' && department) {
    labels.push({ value: department, source: 'department', primary: true });
  }
  for (const value of employee.specialties || []) {
    const label = String(value || '').trim();
    if (label) {
      labels.push({ value: label, source: 'specialties', primary: false });
    }
  }
  for (const label of labels) {
    const { rows } = await client.query(
      `SELECT m.code, m.name_ar
         FROM medical_specialties m
        WHERE m.is_active
          AND (LOWER(BTRIM(m.name_ar)) = LOWER($1)
            OR EXISTS (SELECT 1 FROM medical_specialty_aliases a
                        WHERE a.specialty_code = m.code AND LOWER(BTRIM(a.alias_text)) = LOWER($1)))
        ORDER BY (LOWER(BTRIM(m.name_ar)) = LOWER($1)) DESC, m.sort_order, m.code
        LIMIT 1`,
      [label.value]
    );
    if (!rows[0]) continue;
    await client.query(
      `INSERT INTO employee_specialty_assignments
         (employee_id, specialty_code, source_column, source_value, is_primary)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (employee_id, specialty_code, source_column)
       DO UPDATE SET source_value = EXCLUDED.source_value, is_primary = EXCLUDED.is_primary`,
      [employee.id, rows[0].code, label.source, label.value, label.primary]
    );
    assigned.set(rows[0].code, rows[0].name_ar);
  }
  const specialties = [...assigned.entries()];
  return {
    catalog_specialties: specialties.map(([, name]) => name),
    specialty_codes: specialties.map(([code]) => code)
  };
}

// ---- personal file: personal, professional and emergency data, kept apart from the list payload ----
const EMPLOYMENT_TYPES = ['permanent', 'contract', 'part_time', 'visiting', 'trainee'];
const MARITAL = ['single', 'married', 'divorced', 'widowed'];
const dateOnly = (v) => (v ? (v instanceof Date ? v.toLocaleDateString('en-CA') : String(v).slice(0, 10)) : null);
const blankToNull = (v) => (v === undefined ? undefined : (v === null || String(v).trim() === '' ? null : String(v).trim()));

function mapProfile(r) {
  return {
    id: r.id,
    employeeCode: r.employee_code,
    fullName: r.full_name,
    nationalId: r.national_id_enc ? decrypt(r.national_id_enc) : null,
    birthDate: dateOnly(r.birth_date),
    gender: r.gender || null,
    maritalStatus: r.marital_status || null,
    address: r.address || null,
    email: r.email || null,
    emergencyName: r.emergency_name || null,
    emergencyPhone: r.emergency_phone || null,
    emergencyRelation: r.emergency_relation || null,
    employmentType: r.employment_type || 'permanent',
    insuranceNumber: r.insurance_number || null,
    licenseNumber: r.license_number || null,
    licenseExpiry: dateOnly(r.license_expiry),
    qualifications: r.qualifications || null,
    annualLeaveDays: r.annual_leave_days != null ? Number(r.annual_leave_days) : 21,
    notes: r.notes || null,
    isActive: r.is_active,
    hasAccount: !!r.user_id,
    terminationDate: dateOnly(r.termination_date),
    terminationReason: r.termination_reason || null
  };
}

/** Validates the personal part of a payload. Only the keys that were sent are returned (partial update). */
function readPersonal(data) {
  const out = {};
  const bad = (msg, field) => { throw new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400, { fields: [field] }); };
  const text = { address: 'address', email: 'email', emergencyName: 'emergency_name', emergencyPhone: 'emergency_phone',
    emergencyRelation: 'emergency_relation', insuranceNumber: 'insurance_number', licenseNumber: 'license_number',
    qualifications: 'qualifications', notes: 'notes', birthDate: 'birth_date', licenseExpiry: 'license_expiry' };
  for (const [key, col] of Object.entries(text)) {
    const v = blankToNull(data[key]);
    if (v !== undefined) out[col] = v;
  }
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) bad('البريد الإلكتروني غير صحيح', 'email');
  for (const col of ['birth_date', 'license_expiry']) {
    if (out[col] && !/^\d{4}-\d{2}-\d{2}$/.test(out[col])) bad('تاريخ غير صحيح', col === 'birth_date' ? 'birthDate' : 'licenseExpiry');
  }
  const g = blankToNull(data.gender);
  if (g !== undefined) { if (g && !['male', 'female'].includes(g)) bad('النوع غير صحيح', 'gender'); out.gender = g; }
  const m = blankToNull(data.maritalStatus);
  if (m !== undefined) { if (m && !MARITAL.includes(m)) bad('الحالة الاجتماعية غير صحيحة', 'maritalStatus'); out.marital_status = m; }
  if (data.annualLeaveDays !== undefined && data.annualLeaveDays !== null && data.annualLeaveDays !== '') {
    const n = Number(data.annualLeaveDays);
    if (!Number.isInteger(n) || n < 0 || n > 60) bad('رصيد الإجازة السنوية بين 0 و60 يوماً', 'annualLeaveDays');
    out.annual_leave_days = n;
  }
  const t = blankToNull(data.employmentType);
  if (t !== undefined) { if (t && !EMPLOYMENT_TYPES.includes(t)) bad('نوع التوظيف غير صحيح', 'employmentType'); out.employment_type = t || 'permanent'; }

  // national ID: the lists never carry it, but a client may echo a masked value back: ignore that
  const nid = blankToNull(data.nationalId);
  if (nid !== undefined && !(nid && nid.includes('*'))) {
    if (nid) {
      const info = parseNationalId(nid);
      if (!info) bad('الرقم القومي غير صحيح', 'nationalId');
      if (out.birth_date === undefined) out.birth_date = info.dateOfBirth;
      if (out.gender === undefined) out.gender = info.gender;
      out.national_id_enc = encrypt(nid);
      out.national_id_bidx = blindIndex(nid);
    } else {
      out.national_id_enc = null; out.national_id_bidx = null;
    }
  }
  return out;
}

async function applyPersonal(client, employeeId, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  await client.query(
    `UPDATE employees SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1`,
    [employeeId, ...keys.map((k) => fields[k])]);
}

async function nextEmployeeCode(client, branchId) {
  await client.query('SELECT pg_advisory_xact_lock($1)', [770000 + Number(branchId)]);
  const { rows } = await client.query(
    `SELECT COALESCE(MAX(substring(employee_code FROM 5)::bigint), 0) + 1 AS n
       FROM employees WHERE branch_id = $1 AND employee_code ~ '^EMP-[0-9]{1,15}$'`, [branchId]);
  return `EMP-${String(rows[0].n).padStart(4, '0')}`;
}

/** One employee's personal file (full national ID: the route is hr:manage only). */
async function getEmployeeProfile(id, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query('SELECT * FROM employees WHERE id = $1 AND branch_id = $2', [id, branchOf(user)]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
    return mapProfile(rows[0]);
  });
}

/** End of service: the file stays, the employee leaves attendance and payroll. */
async function terminateEmployee(id, { date = null, reason = null } = {}, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE employees SET is_active = false, termination_date = COALESCE($3::date, CURRENT_DATE),
              termination_reason = $4, updated_at = NOW()
        WHERE id = $1 AND branch_id = $2 AND is_active = true RETURNING *`,
      [id, branchOf(user), blankToNull(date) || null, blankToNull(reason) || null]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود أو منتهي الخدمة', 404);
    await audit.record(client, { user, action: 'hr.employee_terminate', entity: 'employee', entityId: id });
    return { ...mapProfile(rows[0]), accountStillActive: !!rows[0].user_id };
  }, user);
}

const STAFF_CATEGORIES = ['doctor', 'nursing', 'technician', 'pharmacy', 'admin', 'support', 'other'];

async function upsertEmployee(data, user) {
  requireDb();
  let {
    id = null,
    employeeCode,
    fullName,
    department = 'عام',
    jobTitle = null,
    phone = null,
    hireDate = null,
    userId = null,
    isActive = true,
    baseSalary = 0,
    isDoctor = false,
    staffCategory = null,
    isInsured = true,
    specialties = []
  } = data;
  if (!fullName || (id && !employeeCode)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كود الموظف والاسم مطلوبان', 400);
  }
  if (staffCategory != null && !STAFF_CATEGORIES.includes(staffCategory)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'فئة الموظف غير صحيحة', 400, { fields: ['staffCategory'] });
  }
  // doctor category and the is_doctor flag always agree
  if (staffCategory === 'doctor') isDoctor = true;
  if (isDoctor) staffCategory = 'doctor';
  else if (!staffCategory || staffCategory === 'doctor') staffCategory = 'other';
  const personal = readPersonal(data);
  const doctorSpecialties = Array.isArray(specialties)
    ? [...new Set(specialties.map((x) => String(x).trim()).filter(Boolean))].slice(0, 20)
    : [];
  if (doctorSpecialties.some((x) => x.length > 50)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'التخصص لا يزيد عن 50 حرفًا', 400);
  }
  if (isDoctor && doctorSpecialties.length === 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أدخل تخصصًا واحدًا على الأقل للطبيب', 400, { fields: ['specialties'] });
  }
  return withTransaction(async (client) => {
    if (!id && !employeeCode) employeeCode = await nextEmployeeCode(client, branchOf(user));
    if (userId) {
      const linkedUser = await client.query(
        'SELECT id FROM users WHERE id = $1 AND branch_id = $2', [userId, branchOf(user)]);
      if (!linkedUser.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'حساب المستخدم غير موجود في هذا الفرع', 404);
      const taken = await client.query(
        `SELECT id FROM employees WHERE user_id = $1 AND id IS DISTINCT FROM $2
            AND NOT (branch_id = $3 AND employee_code = $4)`,
        [userId, id, branchOf(user), employeeCode]);
      if (taken.rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'هذا الحساب مربوط بموظف آخر', 409, { fields: ['userId'] });
    }
    if (id) {
      const { rows } = await client.query(
        `UPDATE employees SET
           employee_code = $2, full_name = $3, department = $4, job_title = $5,
           phone = $6, hire_date = $7, user_id = $8, is_active = $9, base_salary = $10,
           is_doctor = $11, specialties = $12, staff_category = $14, is_insured = $15
         WHERE id = $1 AND branch_id = $13 RETURNING *`,
        [id, employeeCode, fullName, department, jobTitle, phone, hireDate, userId, isActive, Number(baseSalary) || 0, !!isDoctor, doctorSpecialties, branchOf(user), staffCategory, isInsured !== false]
      );
      if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
      const catalog = await syncEmployeeSpecialtyAssignments(client, rows[0]);
      await applyPersonal(client, rows[0].id, personal);
      await syncUserSpecialties(client, rows[0].id, rows[0].user_id);
      await audit.record(client, { user, action: 'hr.employee_update', entity: 'employee', entityId: id });
      return mapEmp({ ...rows[0], ...catalog });
    }
    const { rows } = await client.query(
      `INSERT INTO employees
         (employee_code, full_name, department, job_title, phone, hire_date, user_id, is_active, branch_id, base_salary, is_doctor, specialties, staff_category, is_insured)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (branch_id, employee_code) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         department = EXCLUDED.department,
         job_title = EXCLUDED.job_title,
         phone = EXCLUDED.phone,
         hire_date = EXCLUDED.hire_date,
         user_id = EXCLUDED.user_id,
         is_active = EXCLUDED.is_active,
         base_salary = EXCLUDED.base_salary,
         is_doctor = EXCLUDED.is_doctor,
         specialties = EXCLUDED.specialties,
         staff_category = EXCLUDED.staff_category,
         is_insured = EXCLUDED.is_insured
       RETURNING *`,
      [employeeCode, fullName, department, jobTitle, phone, hireDate, userId, isActive, branchOf(user), Number(baseSalary) || 0, !!isDoctor, doctorSpecialties, staffCategory, isInsured !== false]
    );
    const catalog = await syncEmployeeSpecialtyAssignments(client, rows[0]);
    await applyPersonal(client, rows[0].id, personal);
    await audit.record(client, { user, action: 'hr.employee_upsert', entity: 'employee', entityId: rows[0].id });
    return mapEmp({ ...rows[0], ...catalog });
  }, user).catch((err) => {
    if (err.code === '23505' && err.constraint === 'uq_employee_national_id') {
      throw new AppError(ErrorCodes.CONFLICT, 'الرقم القومي مسجل لموظف آخر', 409, { fields: ['nationalId'] });
    }
    throw err;
  });
}


// Keep users.specialties (legacy readers such as /users/doctors) in step with the HR catalog assignments.
async function syncUserSpecialties(client, employeeId, userId) {
  if (!userId) return [];
  const { rows } = await client.query(
    `SELECT COALESCE(array_agg(d.name_ar ORDER BY d.sort_order, d.name_ar), ARRAY[]::text[]) AS names
       FROM (SELECT DISTINCT m.code, m.name_ar, m.sort_order
               FROM employee_specialty_assignments a
               JOIN medical_specialties m ON m.code = a.specialty_code AND m.is_active
              WHERE a.employee_id = $1) d`, [employeeId]);
  const names = rows[0].names || [];
  await client.query('UPDATE users SET specialties = $2 WHERE id = $1', [userId, names]);
  return names;
}

/** Link (or unlink with userId = null) a login account to an HR employee. */
async function linkAccount(employeeId, { userId = null, addDoctorRole = false } = {}, actor) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: emp } = await client.query(
      'SELECT * FROM employees WHERE id = $1 AND branch_id = $2 FOR UPDATE', [employeeId, branchOf(actor)]);
    if (!emp[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
    if (userId == null) {
      await client.query('UPDATE employees SET user_id = NULL WHERE id = $1', [employeeId]);
      await audit.record(client, { user: actor, action: 'hr.account_unlink', entity: 'employee', entityId: employeeId,
        before: { userId: emp[0].user_id } });
      return { employeeId, userId: null };
    }
    // the account must be in the caller's branch (the same rule as the employee above)
    const { rows: usr } = await client.query(
      'SELECT id, roles, is_active FROM users WHERE id = $1 AND COALESCE(branch_id, 1) = $2 FOR UPDATE', [userId, branchOf(actor)]);
    if (!usr[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
    const { rows: taken } = await client.query(
      'SELECT id, full_name, employee_code FROM employees WHERE user_id = $1 AND id <> $2', [userId, employeeId]);
    if (taken[0]) {
      if (taken[0].employee_code === `DOC-${userId}`) {
        // a placeholder record created automatically when the doctor account was made on the users page:
        // retire it (kept for history) and attach the account to the real HR employee instead
        await client.query('UPDATE employees SET user_id = NULL, is_active = false, is_doctor = false WHERE id = $1', [taken[0].id]);
        await audit.record(client, { user: actor, action: 'hr.placeholder_retired', entity: 'employee', entityId: taken[0].id,
          after: { replacedBy: employeeId, userId } });
      } else {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, `هذا الحساب مرتبط بالموظف ${taken[0].full_name}`, 409);
      }
    }
    const grantDoctor = addDoctorRole && emp[0].is_doctor && !(usr[0].roles || []).includes('doctor');
    // adding the doctor role goes through the same grant rules as the users page:
    // no self-grant and never a role whose permissions (e.g. rx:prescribe) exceed the caller's own
    if (grantDoctor) auth.assertCanGrantRoles(actor, [...(usr[0].roles || []), 'doctor'], usr[0].roles || [], userId);
    await client.query('UPDATE employees SET user_id = $2 WHERE id = $1', [employeeId, userId]);
    if (grantDoctor) {
      await client.query("UPDATE users SET roles = array_append(roles, 'doctor') WHERE id = $1", [userId]);
    }
    const specialties = await syncUserSpecialties(client, employeeId, userId);
    await audit.record(client, { user: actor, action: 'hr.account_link', entity: 'employee', entityId: employeeId,
      before: { userId: emp[0].user_id }, after: { userId, addDoctorRole: !!addDoctorRole } });
    return { employeeId, userId, specialties };
  }, actor);
}

/** Create a login account for an HR employee and link it in one step. */
async function createAccount(employeeId, { username, password, roles = null } = {}, actor) {
  requireDb();
  const { rows } = await getPool().query(
    'SELECT * FROM employees WHERE id = $1 AND branch_id = $2', [employeeId, branchOf(actor)]);
  const emp = rows[0];
  if (!emp) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
  if (emp.user_id) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الموظف لديه حساب بالفعل', 409);
  const finalRoles = Array.isArray(roles) && roles.length ? roles : (emp.is_doctor ? ['doctor'] : []);
  if (!finalRoles.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر دورًا واحدًا على الأقل للحساب', 400);
  const created = await auth.createUser(
    { username, password, fullName: emp.full_name, roles: finalRoles, branchId: emp.branch_id }, actor, { skipDoctorEmployee: true });
  try {
    await linkAccount(employeeId, { userId: created.id }, actor);
  } catch (e) {
    await auth.setUserActive(created.id, false, actor).catch(() => {});
    throw e;
  }
  return { employeeId, userId: created.id, username: created.username, roles: finalRoles };
}

async function listDoctors(user) {
  requireDb();
  // All active HR physicians — source of truth for clinic schedules and reception booking.
  // Previously excluded employees linked to a user with role doctor, which hid most HR doctors.
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT e.id, e.full_name, e.specialties, e.user_id,
              catalog.catalog_specialties, catalog.specialty_codes
         FROM employees e
         LEFT JOIN LATERAL (
           SELECT array_agg(ref.name_ar ORDER BY ref.sort_order, ref.name_ar) AS catalog_specialties,
                  array_agg(ref.code ORDER BY ref.sort_order, ref.name_ar) AS specialty_codes
             FROM (
               SELECT DISTINCT m.code, m.name_ar, m.sort_order
                 FROM employee_specialty_assignments esa
                 JOIN medical_specialties m ON m.code = esa.specialty_code AND m.is_active = true
                WHERE esa.employee_id = e.id
             ) ref
         ) catalog ON true
        WHERE e.branch_id = $1 AND e.is_active = true AND e.is_doctor = true
        ORDER BY e.full_name`, [branchOf(user)]);
    return rows.map((r) => ({
      id: Number(r.id),
      employeeId: Number(r.id),
      doctorType: 'employee',
      fullName: r.full_name,
      specialties: r.catalog_specialties?.length ? r.catalog_specialties : (r.specialties || []),
      specialtyCodes: r.specialty_codes || [],
      userId: r.user_id ? Number(r.user_id) : null
    }));
  });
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


/**
 * Generate/rebuild draft payroll for year-month.
 * Gross = base salary + variable pay (allowance, bonus, overtime). Deductions = absence + penalty + employee social insurance + income tax (Egyptian rules,
 * see core/egypt/payrollRules.js). Net = gross - deductions. Present = status present with check-in.
 */
async function generatePayroll({ year, month, workingDays = 30 }, user) {
  requireDb();
  const y = Number(year);
  const m = Number(month);
  const wd = Math.max(1, Number(workingDays) || 30);
  if (!y || !m || m < 1 || m > 12) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سنة وشهر غير صالحين', 400);
  }
  return withTransaction(async (client) => {
    const existing = await client.query(
      `SELECT * FROM payroll_runs WHERE branch_id = $1 AND period_year = $2 AND period_month = $3 FOR UPDATE`,
      [branchOf(user), y, m]
    );
    if (existing.rows[0] && existing.rows[0].status !== 'draft') {
      throw new AppError(ErrorCodes.CONFLICT, 'مسير الرواتب معتمد أو مدفوع ولا يمكن إعادة توليده', 409);
    }
    let runId;
    if (existing.rows[0]) {
      runId = existing.rows[0].id;
      await client.query('DELETE FROM payroll_lines WHERE run_id = $1', [runId]);
      await client.query('DELETE FROM employee_loan_repayments WHERE run_id = $1', [runId]);
      // Whoever regenerated the figures last is their author for the approval check.
      await client.query('UPDATE payroll_runs SET created_by = $2 WHERE id = $1', [runId, user?.id ?? null]);
    } else {
      const ins = await client.query(
        `INSERT INTO payroll_runs (period_year, period_month, status, branch_id, created_by)
         VALUES ($1,$2,'draft',$3,$4) RETURNING id`,
        [y, m, branchOf(user), user?.id ?? null]
      );
      runId = ins.rows[0].id;
    }
    const emps = await client.query(
      `SELECT * FROM employees WHERE branch_id = $1 AND is_active = true`, [branchOf(user)]);
    // Variable pay entered for this period: earnings add to the month's pay, penalties take from it.
    const adjRows = await client.query(
      `SELECT employee_id,
              COALESCE(SUM(amount) FILTER (WHERE kind IN ('allowance','bonus','overtime')), 0) AS earnings,
              COALESCE(SUM(amount) FILTER (WHERE kind = 'penalty'), 0) AS penalty
         FROM payroll_adjustments
        WHERE branch_id = $1 AND period_year = $2 AND period_month = $3 AND voided_at IS NULL
        GROUP BY employee_id`, [branchOf(user), y, m]);
    const adjByEmployee = new Map(adjRows.rows.map((r) => [r.employee_id, r]));
    let totalGross = 0;
    let totalDed = 0;
    let totalNet = 0;
    for (const e of emps.rows) {
      const att = await client.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'present' AND check_in_at IS NOT NULL)::int AS present_days,
           COUNT(*) FILTER (WHERE status = 'absent')::int AS absent_days,
           COUNT(*) FILTER (WHERE status = 'leave')::int AS leave_days
         FROM attendance_records
         WHERE employee_id = $1 AND branch_id = $2
           AND work_date >= make_date($3,$4,1)
           AND work_date < (make_date($3,$4,1) + INTERVAL '1 month')`,
        [e.id, branchOf(user), y, m]
      );
      const presentDays = att.rows[0].present_days || 0;
      const absentDays = att.rows[0].absent_days || 0;
      const leaveDays = att.rows[0].leave_days || 0; // paid leave counts as a paid day
      const base = Number(e.base_salary) || 0;
      // If no attendance recorded, assume full month (avoid zeroing everyone before attendance use)
      const ratio = (presentDays + absentDays + leaveDays) === 0 ? 1 : Math.min(1, (presentDays + leaveDays) / wd);
      const attendanceEarned = egyptPayroll.round2(base * ratio);
      const adj = adjByEmployee.get(e.id);
      const variablePay = egyptPayroll.round2(Number(adj?.earnings) || 0);
      // A penalty can never take more than the employee earned this month.
      const penaltyDeduction = egyptPayroll.round2(Math.min(Number(adj?.penalty) || 0, attendanceEarned + variablePay));
      const earned = egyptPayroll.round2(attendanceEarned + variablePay - penaltyDeduction);
      const absenceDeduction = egyptPayroll.round2(base - attendanceEarned);
      // Insurance is on the basic wage only; variable pay is taxable but not insurable.
      const { insuranceEmployee, insuranceEmployer, incomeTax } = egyptPayroll.calculate({ base, earned, insured: e.is_insured !== false });
      const gross = egyptPayroll.round2(base + variablePay);
      const statutory = egyptPayroll.round2(absenceDeduction + penaltyDeduction + insuranceEmployee + incomeTax);
      // Advance and loan installments come out of what is left after statutory deductions, never below zero.
      const installments = await loans.installmentsFor(client, {
        employeeId: e.id, runId, year: y, month: m, available: egyptPayroll.round2(gross - statutory) });
      let loanDeduction = 0;
      for (const inst of installments) {
        await client.query(
          'INSERT INTO employee_loan_repayments (loan_id, run_id, amount, branch_id) VALUES ($1,$2,$3,$4)',
          [inst.loanId, runId, inst.amount, branchOf(user)]);
        loanDeduction += Number(inst.amount);
      }
      loanDeduction = egyptPayroll.round2(loanDeduction);
      const deductions = egyptPayroll.round2(statutory + loanDeduction);
      const net = egyptPayroll.round2(gross - deductions);
      totalGross += gross;
      totalDed += deductions;
      totalNet += net;
      await client.query(
        `INSERT INTO payroll_lines (run_id, employee_id, base_salary, present_days, absent_days, gross, deductions, net,
           absence_deduction, insurance_employee, insurance_employer, income_tax, variable_pay, penalty_deduction,
           loan_deduction)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [runId, e.id, base, presentDays, absentDays, gross, deductions, net,
          absenceDeduction, insuranceEmployee, insuranceEmployer, incomeTax, variablePay, penaltyDeduction,
          loanDeduction]
      );
    }
    const { rows } = await client.query(
      `UPDATE payroll_runs SET total_gross = $2, total_deductions = $3, total_net = $4, status = 'draft'
       WHERE id = $1 RETURNING *`,
      [runId, totalGross, totalDed, totalNet]
    );
    await audit.record(client, { user, action: 'hr.payroll_generate', entity: 'payroll_run', entityId: runId,
      after: { year: y, month: m, totalNet } });
    return { id: rows[0].id, year: y, month: m, status: rows[0].status,
      totalGross, totalDeductions: totalDed, totalNet };
  }, user);
}

async function listPayrollRuns(user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM payroll_runs WHERE branch_id = $1
        ORDER BY period_year DESC, period_month DESC LIMIT 24`, [branchOf(user)]);
    return rows.map(mapRun);
  });
}

async function getPayrollRun(id, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      'SELECT * FROM payroll_runs WHERE id = $1 AND branch_id = $2', [id, branchOf(user)]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'مسير الرواتب غير موجود', 404);
    const lines = await client.query(
      `SELECT l.*, e.employee_code, e.full_name, e.department
         FROM payroll_lines l JOIN employees e ON e.id = l.employee_id
        WHERE l.run_id = $1 ORDER BY e.department, e.full_name`, [id]);
    const r = rows[0];
    return {
      ...mapRun(r),
      lines: lines.rows.map((l) => ({
        employeeId: l.employee_id, employeeCode: l.employee_code, fullName: l.full_name,
        department: l.department, baseSalary: Number(l.base_salary),
        presentDays: l.present_days, absentDays: l.absent_days,
        gross: Number(l.gross), deductions: Number(l.deductions), net: Number(l.net),
        absenceDeduction: Number(l.absence_deduction), insuranceEmployee: Number(l.insurance_employee),
        insuranceEmployer: Number(l.insurance_employer), incomeTax: Number(l.income_tax),
        variablePay: Number(l.variable_pay), penaltyDeduction: Number(l.penalty_deduction),
        loanDeduction: Number(l.loan_deduction)
      }))
    };
  });
}

async function approvePayroll(id, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM payroll_runs WHERE id = $1 AND branch_id = $2 FOR UPDATE`,
      [id, branchOf(user)]
    );
    const run = rows[0];
    if (!run || run.status !== 'draft') {
      throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن اعتماد هذا المسير', 409);
    }
    // Payroll is approved by finance management, never by IT or by whoever only manages HR data (F-HR-01).
    if (!hasPermission(user?.roles || [], 'payroll:approve') && !(user?.tempPermissions || []).includes('payroll:approve')) {
      throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'اعتماد مسير الرواتب للمدير المالي أو المدير العام', 403);
    }
    // Segregation of duties: the person who generated the run does not approve it.
    if (run.created_by != null && Number(run.created_by) === Number(user?.id)
        && !(user?.roles || []).includes('super_admin')) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك اعتماد مسير رواتب ولّدته بنفسك؛ يعتمده مسؤول آخر', 403);
    }
    const gross = money(run.total_gross);
    const deductions = money(run.total_deductions);
    const net = money(run.total_net);
    if (Math.abs(money(gross - net - deductions)) > 0.02) {
      throw new AppError(ErrorCodes.CONFLICT, 'مسير غير متوازن: الإجمالي لا يساوي الصافي والاستقطاعات', 409);
    }
    const parts = (await client.query(
      `SELECT COALESCE(SUM(absence_deduction),0) AS absence, COALESCE(SUM(penalty_deduction),0) AS penalty,
              COALESCE(SUM(insurance_employee + income_tax),0) AS withheld,
              COALESCE(SUM(insurance_employer),0) AS employer, COALESCE(SUM(loan_deduction),0) AS loan
         FROM payroll_lines WHERE run_id = $1`, [id])).rows[0];
    const loan = money(parts.loan);
    const absence = money(parts.absence);
    const penalty = money(parts.penalty);
    const withheld = money(parts.withheld);
    const employer = money(parts.employer);
    // Salary expense is what was earned; absence and penalties are never an expense or a liability.
    const expense = money(gross - absence - penalty);
    let journal = null;
    if (gross > 0) {
      const lines = [{ accountCode: '5300', debit: expense, memo: 'مصروف رواتب وأجور' }];
      if (net > 0) lines.push({ accountCode: '2410', credit: net, memo: 'مستحقات رواتب الموظفين' });
      if (withheld > 0) lines.push({ accountCode: '2420', credit: withheld, memo: 'تأمينات وضريبة كسب العمل المستقطعة' });
      // Installments recovered from salaries reduce the advances receivable.
      if (loan > 0) lines.push({ accountCode: '1500', credit: loan, memo: 'أقساط سلف وقروض الموظفين' });
      if (employer > 0) {
        lines.push({ accountCode: '5310', debit: employer, memo: 'حصة صاحب العمل في التأمينات' });
        lines.push({ accountCode: '2430', credit: employer, memo: 'تأمينات اجتماعية مستحقة' });
      }
      if (lines.length < 2) {
        throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن ترحيل مسير بلا طرف دائن', 409);
      }
      journal = await ledger.postBalancedJournal(client, {
        description: `استحقاق رواتب ${run.period_year}-${String(run.period_month).padStart(2, '0')}`,
        lines,
        branchId: branchOf(user),
        createdBy: user?.id ?? null,
        referenceType: 'payroll_accrual',
        referenceId: id
      });
    }
    const updated = await client.query(
      `UPDATE payroll_runs
          SET status = 'approved', approved_by = $2, approved_at = NOW(),
              accrual_entry_number = $3
        WHERE id = $1 RETURNING *`,
      [id, user?.id ?? null, journal?.entryNumber || null]
    );
    await loans.settleRecovered(client, id);
    await audit.record(client, {
      user, action: 'hr.payroll_approve', entity: 'payroll_run', entityId: id,
      after: { journal: journal?.entryNumber || null, totalNet: net, totalGross: gross }
    });
    return { ...mapRun(updated.rows[0]), journal: journal?.entryNumber || null };
  }, user);
}

async function payPayroll(id, { method = 'bank' } = {}, user) {
  requireDb();
  if (method !== 'cash' && method !== 'bank') {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'طريقة الصرف: الخزينة الرئيسية أو البنك', 400);
  }
  // Cash salaries leave the main safe (1110), never a cashier's drawer (1100).
  const creditAccount = method === 'cash' ? '1110' : '1200';
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM payroll_runs WHERE id = $1 AND branch_id = $2 FOR UPDATE`,
      [id, branchOf(user)]
    );
    const run = rows[0];
    if (!run) throw new AppError(ErrorCodes.NOT_FOUND, 'مسير الرواتب غير موجود', 404);
    if (run.status === 'paid') throw new AppError(ErrorCodes.CONFLICT, 'هذا المسير مصروف بالفعل', 409);
    if (run.status !== 'approved') throw new AppError(ErrorCodes.CONFLICT, 'يُصرف المسير بعد اعتماد الموارد البشرية', 409);
    const net = money(run.total_net);
    let journal = null;
    if (net > 0) {
      if (!run.accrual_entry_number) {
        throw new AppError(ErrorCodes.CONFLICT, 'لا يوجد قيد استحقاق لهذا المسير — أعد الاعتماد بعد ترحيل دليل الحسابات', 409);
      }
      await ledger.assertFunds(client, creditAccount, net, branchOf(user));
      journal = await ledger.postBalancedJournal(client, {
        description: `صرف رواتب ${run.period_year}-${String(run.period_month).padStart(2, '0')} من ${method === 'cash' ? 'الخزينة الرئيسية' : 'البنك'}`,
        lines: [
          { accountCode: '2410', debit: net, memo: 'تسوية مستحقات الرواتب' },
          { accountCode: creditAccount, credit: net, memo: method === 'cash' ? 'صرف من الخزينة الرئيسية' : 'صرف من البنك' }
        ],
        branchId: branchOf(user),
        createdBy: user?.id ?? null,
        referenceType: 'payroll_payment',
        referenceId: id
      });
      if (!journal) {
        throw new AppError(ErrorCodes.INTERNAL_ERROR, 'تعذر ترحيل قيد الصرف', 500);
      }
    }
    const updated = await client.query(
      `UPDATE payroll_runs
          SET status = 'paid', paid_by = $2, paid_at = NOW(),
              payment_method = $3, payment_entry_number = $4
        WHERE id = $1 RETURNING *`,
      [id, user?.id ?? null, method, journal?.entryNumber || null]
    );
    await audit.record(client, {
      user, action: 'hr.payroll_pay', entity: 'payroll_run', entityId: id,
      after: { method, journal: journal?.entryNumber || null, totalNet: net }
    });
    return { ...mapRun(updated.rows[0]), journal: journal?.entryNumber || null };
  }, user);
}

// ---------------------------------------------------------------- withholdings remittance (F-HR-02)

const REMITTABLE = { 2420: 'استقطاعات الرواتب (ضريبة كسب العمل وحصة الموظف في التأمينات)', 2430: 'حصة صاحب العمل في التأمينات' };

async function liabilityBalance(client, code, branchId) {
  const { rows: [r] } = await client.query(
    `SELECT COALESCE(SUM(l.credit - l.debit), 0)::numeric(14,2)::text AS owed
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.branch_id = $1 AND e.status = 'posted' AND l.account_code = $2`, [branchId, code]);
  return r.owed;
}

/** What is withheld and not yet paid to the tax authority and social insurance, and past remittances. */
async function listRemittances(user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const outstanding = {};
    for (const code of Object.keys(REMITTABLE)) outstanding[code] = Number(await liabilityBalance(client, code, branchOf(user)));
    const { rows } = await client.query(
      `SELECT r.*, e.entry_number, u.full_name AS created_by_name FROM payroll_remittances r
         JOIN journal_entries e ON e.id = r.journal_entry_id LEFT JOIN users u ON u.id = r.created_by
        WHERE r.branch_id = $1 ORDER BY r.created_at DESC LIMIT 200`, [branchOf(user)]);
    return {
      outstanding,
      items: rows.map((r) => ({
        id: r.id, accountCode: r.account_code, amount: Number(r.amount), method: r.method, reference: r.reference,
        periodYear: r.period_year, periodMonth: r.period_month, journal: r.entry_number,
        createdBy: r.created_by_name, createdAt: r.created_at
      }))
    };
  });
}

/**
 * Pay withheld amounts to the authority: Dr 2420 or 2430 / Cr bank (1200) or main safe (1110).
 * Never more than the books owe, and never beyond the funds the books show (F-CASH-02).
 */
async function remitWithholdings({ accountCode, amount, method = 'bank', reference, periodYear = null, periodMonth = null } = {}, user) {
  requireDb();
  const code = String(accountCode || '');
  if (!REMITTABLE[code]) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الحساب يكون 2420 أو 2430', 400, { fields: ['accountCode'] });
  if (!['bank', 'cash'].includes(method)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'طريقة الصرف: البنك أو الخزينة الرئيسية', 400, { fields: ['method'] });
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(String(amount)) || !(Number(amount) > 0)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'مبلغ غير صالح', 400, { fields: ['amount'] });
  }
  if (!reference || !String(reference).trim()) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'رقم إيصال السداد للجهة مطلوب', 400, { fields: ['reference'] });
  }
  const pay = Number(amount).toFixed(2);
  const fund = method === 'cash' ? '1110' : '1200';
  return withTransaction(async (client) => {
    const branchId = branchOf(user);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), $2)', [`remit:${code}`, branchId]);
    const owed = await liabilityBalance(client, code, branchId);
    if (Number(pay) > Number(owed)) {
      throw new AppError(ErrorCodes.CONFLICT, `المستحق في ${code} هو ${owed} فقط`, 409, { owed });
    }
    await ledger.assertFunds(client, fund, pay, branchId);
    const journal = await ledger.postBalancedJournal(client, {
      description: `توريد ${REMITTABLE[code]}${periodYear ? ` عن ${periodYear}-${String(periodMonth || '').padStart(2, '0')}` : ''} — ${String(reference).trim()}`,
      lines: [
        { accountCode: code, debit: pay, memo: 'سداد للجهة المختصة' },
        { accountCode: fund, credit: pay, memo: method === 'cash' ? 'من الخزينة الرئيسية' : 'من البنك' }
      ],
      branchId, createdBy: user?.id ?? null, referenceType: 'payroll_remittance'
    });
    const { rows: [row] } = await client.query(
      `INSERT INTO payroll_remittances (account_code, amount, method, period_year, period_month, reference, journal_entry_id, created_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [code, pay, method, periodYear || null, periodMonth || null, String(reference).trim().slice(0, 100), journal.id, user?.id ?? null, branchId]);
    await audit.record(client, { user, action: 'hr.withholding_remit', entity: 'payroll_remittance', entityId: row.id,
      after: { accountCode: code, amount: pay, method, journal: journal.entryNumber } });
    return { id: row.id, accountCode: code, amount: Number(pay), method, journal: journal.entryNumber,
      remaining: Number((Number(owed) - Number(pay)).toFixed(2)) };
  }, user);
}

module.exports = {
  listRemittances, remitWithholdings,
  listEmployees, listDoctors, getEmployeeProfile, terminateEmployee, upsertEmployee, linkAccount, createAccount, listAttendance, checkIn, checkOut, markAbsent,
  generatePayroll, listPayrollRuns, getPayrollRun, approvePayroll, payPayroll,
  // used by the Excel import, which writes doctors inside its own transaction
  nextEmployeeCode, syncEmployeeSpecialtyAssignments, syncUserSpecialties
};
