/**
 * Patient referred by a doctor or an employee ("من طرف").
 * The whole invoice is charged to the referrer and the patient pays nothing at the cashier:
 *  - employee: Dr 1500 / Cr 1300 and a one-installment advance that the first open payroll recovers;
 *  - doctor:   Dr 2440 / Cr 1300 and a debit on his account statement. The treating doctor (the referrer
 *    himself, or another) still earns the usual share on the lines he treated, so a referrer who treated
 *    the case ends up paying only the hospital's part, and one who did not pays the treating doctor's share too.
 * The charge happens when the treasury approves the invoice (billing.approve).
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { withUserContext } = require('../../core/db/pool');
const { Money } = require('../../core/money/Money');
const audit = require('../../core/audit/audit');
const ledger = require('../ledger/ledger.service');
const doctorStatement = require('../doctor-statement/doctor-statement.service');

const bad = (msg, fields) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400, fields ? { fields } : undefined);

/** Checked when the invoice is drafted: the referrer must be an active employee (a doctor, for a doctor referral). */
async function validate(client, referral, branchId) {
  if (!referral) return null;
  const { kind, employeeId } = referral;
  const { rows: [emp] } = await client.query(
    'SELECT id, full_name, is_doctor FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true', [employeeId, branchId]);
  if (!emp) throw bad('الجهة المحوِّلة غير موجودة أو غير مفعّلة', ['referral']);
  if (kind === 'doctor' && !emp.is_doctor) throw bad('الطبيب المحوِّل غير مسجل كطبيب', ['referral']);
  if (kind === 'employee' && emp.is_doctor) throw bad('هذا طبيب، اختر "من طرف طبيب"', ['referral']);
  return { kind, employeeId: emp.id, name: emp.full_name };
}

/** First payroll period still open: this month, or the next when this month's payroll is already approved. */
async function firstOpenPeriod(client, branchId) {
  const { rows: [now] } = await client.query(
    `SELECT EXTRACT(YEAR FROM NOW() AT TIME ZONE 'Africa/Cairo')::int AS y, EXTRACT(MONTH FROM NOW() AT TIME ZONE 'Africa/Cairo')::int AS m`);
  const { rows: [run] } = await client.query(
    "SELECT 1 FROM payroll_runs WHERE branch_id = $1 AND period_year = $2 AND period_month = $3 AND status <> 'draft'", [branchId, now.y, now.m]);
  if (!run) return { year: now.y, month: now.m };
  return now.m === 12 ? { year: now.y + 1, month: 1 } : { year: now.y, month: now.m + 1 };
}

/**
 * Charge the patient's remaining amount of an approved invoice to its referrer and mark the invoice paid.
 * Returns the updated invoice row (with `remaining`), or null when nothing is left to charge.
 */
async function charge(client, inv, user) {
  const amount = Money.normalize(Money.subtract(
    inv.patient_share != null && inv.patient_share !== '' ? inv.patient_share : inv.total,
    Money.add(inv.credited_amount || 0, inv.paid_amount || 0)));
  if (!Money.isPositive(amount)) return null;
  const { rows: [emp] } = await client.query('SELECT id, full_name, employee_code FROM employees WHERE id = $1', [inv.referral_employee_id]);
  if (!emp) throw new AppError(ErrorCodes.CONFLICT, 'الجهة المحوِّلة لم تعد موجودة', 409);
  const branchId = inv.branch_id;
  const createdBy = Number.isInteger(user?.id) ? user.id : null;
  const label = `${inv.invoice_number} · من طرف ${emp.full_name}`;
  if (inv.referral_kind === 'employee') {
    const { year, month } = await firstOpenPeriod(client, branchId);
    await client.query(
      `INSERT INTO employee_loans (employee_id, kind, principal, installments, installment_amount, start_year, start_month,
         reason, status, branch_id, requested_by, decided_by, decided_at, disbursed_by, disbursed_at, invoice_id)
       VALUES ($1, 'advance', $2, 1, $2, $3, $4, $5, 'disbursed', $6, $7, $7, NOW(), $7, NOW(), $8) RETURNING id`,
      [emp.id, amount, year, month, `فاتورة علاج محوّلة على الموظف · ${inv.invoice_number}`, branchId, createdBy, inv.id]);
    await ledger.postEntry(client, {
      referenceType: 'invoice_referral', referenceId: inv.id, debitAccount: '1500', creditAccount: ledger.Accounts.AR,
      amount, description: `فاتورة محوّلة على الموظف · ${label}`, branchId, createdBy });
  } else {
    await client.query(
      `INSERT INTO doctor_account_entries (employee_id, kind, credit, debit, invoice_id, patient_id, description, created_by, branch_id)
       VALUES ($1, 'deduction', 0, $2, $3, $4, $5, $6, $7)`,
      [emp.id, amount, inv.id, inv.patient_id, `مريض محوّل منه · ${label}`, createdBy, branchId]);
    await ledger.postEntry(client, {
      referenceType: 'invoice_referral', referenceId: inv.id, debitAccount: doctorStatement.PAYABLE, creditAccount: ledger.Accounts.AR,
      amount, description: `فاتورة محوّلة على الطبيب · ${label}`, branchId, createdBy });
  }
  const { rows: [upd] } = await client.query(
    `UPDATE invoices SET paid_amount = paid_amount + $2::numeric, referral_amount = $2::numeric, status = 'paid', version = version + 1
      WHERE id = $1 RETURNING *, GREATEST(0, COALESCE(patient_share, total) - credited_amount - paid_amount) AS remaining`,
    [inv.id, amount]);
  await audit.record(client, { user, action: 'invoice.referral_charge', entity: 'invoice', entityId: inv.id,
    after: { kind: inv.referral_kind, employeeId: emp.id, amount } });
  return upd;
}

/** Active employees reception can pick as the referrer (doctors and staff). */
async function listSources(user) {
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT id, employee_code, full_name, is_doctor FROM employees
        WHERE branch_id = $1 AND is_active = true ORDER BY is_doctor DESC, full_name LIMIT 1000`, [user?.branchId || 1]);
    return rows.map((r) => ({ id: r.id, code: r.employee_code, name: r.full_name, isDoctor: !!r.is_doctor }));
  });
}

module.exports = { validate, charge, firstOpenPeriod, listSources };
