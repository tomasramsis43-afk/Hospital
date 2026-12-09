/**
 * Payroll adjustments (variable pay): allowance, bonus and overtime add to the month's pay,
 * a penalty takes from it. They are entered per employee and period and read by generatePayroll.
 * Once the period's payroll run is approved or paid, adjustments are locked.
 * Rows are never deleted: a removal sets voided_at so the audit trail stays whole.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
const KINDS = { allowance: 'بدل', bonus: 'حافز', overtime: 'ساعات إضافية', penalty: 'جزاء' };

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الرواتب تحتاج قاعدة بيانات', 503);
}
const bad = (msg, fields) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400, fields ? { fields } : undefined);

function mapAdj(r) {
  return {
    id: Number(r.id), employeeId: r.employee_id, employeeCode: r.employee_code, fullName: r.full_name,
    year: r.period_year, month: r.period_month, kind: r.kind, kindLabel: KINDS[r.kind] || r.kind,
    isDeduction: r.kind === 'penalty', amount: Number(r.amount), note: r.note, createdAt: r.created_at,
    source: r.source || 'manual'
  };
}

async function periodIsLocked(client, user, year, month) {
  const { rows } = await client.query(
    `SELECT status FROM payroll_runs WHERE branch_id = $1 AND period_year = $2 AND period_month = $3`,
    [branchOf(user), year, month]);
  return !!rows[0] && rows[0].status !== 'draft';
}

async function listAdjustments(user, { year, month } = {}) {
  requireDb();
  const y = Number(year);
  const m = Number(month);
  if (!y || !m || m < 1 || m > 12) throw bad('سنة وشهر غير صالحين', ['year', 'month']);
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT a.*, e.employee_code, e.full_name
         FROM payroll_adjustments a JOIN employees e ON e.id = a.employee_id
        WHERE a.branch_id = $1 AND a.period_year = $2 AND a.period_month = $3 AND a.voided_at IS NULL
        ORDER BY e.full_name, a.id`, [branchOf(user), y, m]);
    return { locked: await periodIsLocked(client, user, y, m), items: rows.map(mapAdj) };
  });
}

async function addAdjustment({ employeeId, year, month, kind, amount, note }, user) {
  requireDb();
  if (!KINDS[kind]) throw bad('نوع البند غير صحيح', ['kind']);
  return withTransaction(async (client) => {
    const emp = await client.query(
      'SELECT id, employee_code, full_name FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true',
      [employeeId, branchOf(user)]);
    if (!emp.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود أو غير نشط', 404);
    if (await periodIsLocked(client, user, year, month)) {
      throw new AppError(ErrorCodes.CONFLICT, 'مسير هذه الفترة معتمد أو مدفوع ولا يمكن تعديل بنوده', 409);
    }
    const { rows } = await client.query(
      `INSERT INTO payroll_adjustments (employee_id, period_year, period_month, kind, amount, note, branch_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [employeeId, year, month, kind, amount, note || null, branchOf(user), user?.id ?? null]);
    await audit.record(client, { user, action: 'hr.payroll_adjustment_add', entity: 'payroll_adjustment', entityId: rows[0].id,
      after: { employeeId, year, month, kind, amount, note } });
    // Only the employee's code and name are merged in; its id must not replace the adjustment's id.
    return mapAdj({ ...rows[0], employee_code: emp.rows[0].employee_code, full_name: emp.rows[0].full_name });
  }, user);
}

async function voidAdjustment(id, user) {
  requireDb();
  return withTransaction(async (client) => {
    const found = await client.query(
      'SELECT * FROM payroll_adjustments WHERE id = $1 AND branch_id = $2 AND voided_at IS NULL FOR UPDATE',
      [id, branchOf(user)]);
    const a = found.rows[0];
    if (!a) throw new AppError(ErrorCodes.NOT_FOUND, 'البند غير موجود', 404);
    if (await periodIsLocked(client, user, a.period_year, a.period_month)) {
      throw new AppError(ErrorCodes.CONFLICT, 'مسير هذه الفترة معتمد أو مدفوع ولا يمكن تعديل بنوده', 409);
    }
    await client.query('UPDATE payroll_adjustments SET voided_at = NOW(), voided_by = $2 WHERE id = $1', [id, user?.id ?? null]);
    await audit.record(client, { user, action: 'hr.payroll_adjustment_void', entity: 'payroll_adjustment', entityId: id,
      before: { employeeId: a.employee_id, kind: a.kind, amount: a.amount } });
    return { id: Number(id), voided: true };
  }, user);
}

module.exports = { KINDS, listAdjustments, addAdjustment, voidAdjustment };
