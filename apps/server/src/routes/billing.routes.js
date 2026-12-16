/**
 * Invoices, Cashier shifts & Clinic schedules routes
 */
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const billing = require('../modules/billing/billing.service');
const deposits = require('../modules/billing/deposits.service');
const clinicSchedules = require('../modules/clinics/schedules.service');
const waitingReceipt = require('../modules/billing/waiting-receipt.service');
const cashier = require('../modules/cashier/cashier.service');
const cashbox = require('../modules/cashier/cashbox.service');
const treasury = require('../modules/cashier/statement.service');
const treasurySettings = require('../modules/cashier/treasury-settings');
const { intParam, ifMatch, wrap, isoDate } = require('./helpers');
const { AppError, ErrorCodes } = require('../core/errors/AppError');

function registerBillingRoutes(r) {
  // ---------- Invoices and payments: every write needs Idempotency-Key ----------
  // Patient advances (F-REV-07)
  r.get('/patients/:id/deposits', authenticate, requireAnyPermission('invoice:pay', 'invoice:read'), intParam, wrap(async (req, res) => {
    res.json(await deposits.getDeposits(req.params.id, req.user));
  }));
  r.post('/patients/:id/deposits', authenticate, requirePermission('invoice:pay'), intParam, idempotent, validate('patientDeposit'), wrap(async (req, res) => {
    res.status(201).json(await deposits.collectDeposit(req.params.id, req.body, req.user));
  }));
  r.post('/patients/:id/deposits/refund', authenticate, requirePermission('invoice:pay'), intParam, idempotent, validate('patientDepositRefund'), wrap(async (req, res) => {
    res.status(201).json(await deposits.refundDeposit(req.params.id, req.body, req.user));
  }));
  r.post('/invoices', authenticate, requirePermission('invoice:create'), idempotent, validate('invoice'), wrap(async (req, res) => {
    // Reception's outpatient lab/radiology requests go to the department before the treasury
    res.status(201).json(await billing.createInvoice({ ...req.body, serviceFirst: true }, req.user));
  }));
  r.get('/invoices/referral-sources', authenticate, requirePermission('invoice:create'), wrap(async (req, res) => {
    res.json(await billing.referralSources(req.user));
  }));
  r.get('/invoices/today-summary', authenticate, requirePermission('invoice:read'), wrap(async (req, res) => {
    res.json(await billing.todaySummary(req.user));
  }));
  r.get('/invoices', authenticate, requirePermission('invoice:read'), wrap(async (req, res) => {
    const { visitId, patientId, status, number, limit } = req.query;
    res.json(await billing.listInvoices({ visitId: parseInt(visitId, 10) || undefined,
      patientId: parseInt(patientId, 10) || undefined, status, number: typeof number === 'string' ? number : undefined, limit }, req.user));
  }));
  r.get('/payments', authenticate, requirePermission('invoice:pay'), wrap(async (req, res) => {
    const { from, to, method, kind, q, limit } = req.query;
    res.json(await billing.listCollections({ from, to, method, kind, q, limit }, req.user));
  }));
  // Cancellation: reception requests, the treasury decides (declared before /invoices/:id)
  r.get('/invoices/cancel-requests', authenticate, requirePermission('invoice:cancel_decide'), wrap(async (req, res) => {
    res.json(await billing.listCancelRequests({ status: req.query.status, limit: req.query.limit }, req.user));
  }));
  r.post('/invoices/cancel-requests/:id/approve', authenticate, requirePermission('invoice:cancel_decide'), intParam, idempotent, validate('cancelApprove'), wrap(async (req, res) => {
    res.json(await billing.decideCancellation(req.params.id, { ...req.body, approve: true }, req.user));
  }));
  r.post('/invoices/cancel-requests/:id/reject', authenticate, requirePermission('invoice:cancel_decide'), intParam, idempotent, validate('cancelReject'), wrap(async (req, res) => {
    res.json(await billing.decideCancellation(req.params.id, { approve: false, note: req.body.note }, req.user));
  }));
  r.post('/invoices/:id/cancel-request', authenticate, requirePermission('invoice:cancel_request'), intParam, idempotent, validate('cancelRequest'), wrap(async (req, res) => {
    res.status(201).json(await billing.requestCancellation(req.params.id, req.body.reason, req.user, { amount: req.body.amount ?? null, itemId: req.body.itemId ?? null }));
  }));
  r.get('/invoices/:id', authenticate, requirePermission('invoice:read'), intParam, wrap(async (req, res) => {
    res.json(await billing.getInvoice(req.params.id, req.user));
  }));
  r.post('/invoices/:id/approve', authenticate, requirePermission('invoice:approve'), intParam, idempotent, wrap(async (req, res) => {
    res.json(await billing.approve(req.params.id, req.user, ifMatch(req)));
  }));
  r.patch('/invoices/:id', authenticate, requirePermission('invoice:create'), intParam, idempotent, validate('invoiceEdit'), wrap(async (req, res) => {
    res.json(await billing.editReturned(req.params.id, req.body, req.user, req.get('If-Match')));
  }));
  r.post('/invoices/:id/resend', authenticate, requirePermission('invoice:create'), intParam, idempotent, wrap(async (req, res) => {
    res.json(await billing.resendReturned(req.params.id, req.user, req.get('If-Match')));
  }));
  r.post('/invoices/:id/return', authenticate, requirePermission('invoice:approve'), intParam, idempotent, validate('returnInvoice'), wrap(async (req, res) => {
    res.json(await billing.returnInvoice(req.params.id, req.body.reason, req.user, ifMatch(req)));
  }));
  // Treasury prints this for the patient once the invoice is collected in full
  r.get('/invoices/:id/waiting-receipt', authenticate, requirePermission('invoice:pay'), intParam, wrap(async (req, res) => {
    res.json(await waitingReceipt.getWaitingReceipt(req.params.id, req.user));
  }));
  r.post('/invoices/:id/pay', authenticate, requirePermission('invoice:pay'), intParam, idempotent, validate('payment'), wrap(async (req, res) => {
    res.json(await billing.pay(req.params.id, req.body, req.user));
  }));
  // Contract/exemption covers it all: close the approved invoice with no collection
  r.post('/invoices/:id/settle', authenticate, requirePermission('invoice:pay'), intParam, idempotent, wrap(async (req, res) => {
    res.json(await billing.settleNothingDue(req.params.id, req.user));
  }));
  // No one cancels or refunds alone: reception requests (/invoices/:id/cancel-request, with an amount for a
  // refund) and the treasury approves or rejects. The old direct routes answer with that path.
  const viaRequest = (what) => wrap(async () => {
    throw new AppError(ErrorCodes.FORBIDDEN, `${what} يتم بطلب من الاستقبال وموافقة الخزنة فقط`, 403, { use: 'cancel-request' });
  });
  r.post('/invoices/:id/void', authenticate, viaRequest('إلغاء الفاتورة'));
  r.post('/invoices/:id/refund', authenticate, viaRequest('الاسترداد'));

  // ---------- Shifts ----------
  r.post('/shifts/open', authenticate, requirePermission('shift:open'), idempotent, validate('shiftOpen'), wrap(async (req, res) => {
    res.status(201).json(await cashier.openShift(req.body.countedBalance ?? req.body.openingBalance, req.user, req.body));
  }));
  r.get('/shifts/current', authenticate, requirePermission('shift:open'), wrap(async (req, res) => {
    const shift = await cashier.getCurrentShift(req.user);
    const drawer = shift ? null : await cashier.drawerBalance(req.user, req.query.drawer || null);
    res.json({ shift, cashBalance: shift?.cashBalance ?? await cashier.getBranchCashBalance(req.user),
      drawerBalance: shift ? shift.expectedBalance : drawer.balance, drawerHolder: drawer?.holder || null });
  }));
  r.get('/shifts/handovers', authenticate, requirePermission('shift:open'), wrap(async (req, res) => {
    res.json(await cashier.listPendingHandovers(req.user));
  }));
  r.post('/shifts/handover', authenticate, requirePermission('shift:open'), idempotent, validate('shiftHandover'), wrap(async (req, res) => {
    res.json(await cashier.submitHandover(req.body.countedBalance, req.user, req.body));
  }));
  r.post('/shifts/:id/receive', authenticate, requirePermission('shift:open'), intParam, idempotent, validate('shiftReceive'), wrap(async (req, res) => {
    res.status(201).json(await cashier.receiveHandover(req.params.id, req.body.countedBalance, req.user, req.body));
  }));
  r.get('/shifts', authenticate, requirePermission('shift:close'), wrap(async (req, res) => {
    res.json(await cashier.listOpenShifts(req.user));
  }));
  r.get('/cashbox/today', authenticate, requireAnyPermission('cashbox:collect', 'report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await treasury.today(req.user));
  }));
  r.get('/cashbox/statement', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await treasury.statement({ from: req.query.from, to: req.query.to }, req.user));
  }));
  r.get('/cashbox/statement/entries/:id', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), intParam, wrap(async (req, res) => {
    res.json(await treasury.entryDetail(req.params.id, req.user));
  }));
  r.get('/shifts/:id/report', authenticate, requireAnyPermission('shift:open', 'shift:close'), intParam, wrap(async (req, res) => {
    res.json(await treasury.shiftReport(req.params.id, req.user));
  }));
  r.post('/cashbox/deposits', authenticate, requirePermission('cashbox:collect'), idempotent, validate('cashDeposit'), wrap(async (req, res) => {
    res.status(201).json(await cashbox.depositCash(req.body, req.user));
  }));
  r.get('/cashbox/expenses/:id/attachment', authenticate, requireAnyPermission('cashbox:expense_request', 'cashbox:expense_approve'), intParam, wrap(async (req, res) => {
    res.json(await cashbox.getExpenseAttachment(req.params.id, req.user));
  }));
  r.get('/cashbox/settings', authenticate, requireAnyPermission('cashbox:collect', 'report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await treasurySettings.treasurySettings());
  }));
  r.put('/cashbox/settings', authenticate, requirePermission('accounting:manage'), validate('treasurySettings'), wrap(async (req, res) => {
    res.json(await treasurySettings.saveTreasurySettings(req.body, req.user));
  }));

  // ---------- Cashbox: other revenues and cash expenses (expenses need the accountant's approval) ----------
  r.get('/cashbox/income-items', authenticate, requireAnyPermission('cashbox:collect', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await cashbox.listIncomeItems({ includeInactive: req.query.all === '1' }));
  }));
  r.post('/cashbox/income-items', authenticate, requirePermission('accounting:manage'), idempotent, validate('cashboxIncomeItem'), wrap(async (req, res) => {
    res.status(201).json(await cashbox.saveIncomeItem(req.body, req.user));
  }));
  r.put('/cashbox/income-items/:id', authenticate, requirePermission('accounting:manage'), intParam, validate('cashboxIncomeItem'), wrap(async (req, res) => {
    res.json(await cashbox.saveIncomeItem({ ...req.body, id: req.params.id, active: req.body.active !== false }, req.user));
  }));
  r.get('/cashbox/expense-accounts', authenticate, requireAnyPermission('cashbox:expense_request', 'cashbox:expense_approve'), wrap(async (req, res) => {
    res.json(await cashbox.listExpenseAccounts());
  }));
  r.post('/cashbox/receipts', authenticate, requirePermission('cashbox:collect'), idempotent, validate('cashboxReceipt'), wrap(async (req, res) => {
    res.status(201).json(await cashbox.collectOtherIncome(req.body, req.user));
  }));
  r.get('/cashbox/receipts', authenticate, requirePermission('cashbox:collect'), wrap(async (req, res) => {
    res.json(await cashbox.listReceipts({ shiftId: parseInt(req.query.shiftId, 10) || undefined }, req.user));
  }));
  r.get('/cashbox/operations', authenticate, requireAnyPermission('cashbox:collect', 'cashbox:expense_approve', 'report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await cashbox.listOperations({
      from: req.query.from, to: req.query.to, type: req.query.type,
      method: req.query.method, q: req.query.q, limit: req.query.limit
    }, req.user));
  }));
  r.get('/cashbox/doctors', authenticate, requireAnyPermission('cashbox:expense_request', 'cashbox:expense_approve'), wrap(async (req, res) => {
    res.json(await cashbox.listPayableDoctors(req.user));
  }));
  r.get('/cashbox/providers', authenticate, requireAnyPermission('cashbox:expense_request', 'cashbox:expense_approve'), wrap(async (req, res) => {
    res.json(await cashbox.listPayableProviders(req.user));
  }));
  r.post('/cashbox/expenses', authenticate, requirePermission('cashbox:expense_request'), idempotent, validate('cashboxExpense'), wrap(async (req, res) => {
    res.status(201).json(await cashbox.requestExpense(req.body, req.user));
  }));
  r.get('/cashbox/expenses', authenticate, requireAnyPermission('cashbox:expense_request', 'cashbox:expense_approve'), wrap(async (req, res) => {
    let canApprove = true;
    try { require('../modules/auth/auth.service').checkPermission(req.user, 'cashbox:expense_approve'); } catch (e) { canApprove = false; }
    res.json(await cashbox.listExpenses({ status: req.query.status, mine: !canApprove }, req.user));
  }));
  r.post('/cashbox/expenses/:id/cancel', authenticate, requirePermission('cashbox:expense_request'), intParam, idempotent, wrap(async (req, res) => {
    res.json(await cashbox.cancelExpense(req.params.id, req.user));
  }));
  r.post('/cashbox/expenses/:id/decision', authenticate, requirePermission('cashbox:expense_approve'), intParam, idempotent, validate('cashboxDecision'), wrap(async (req, res) => {
    res.json(await cashbox.decideExpense(req.params.id, req.body, req.user));
  }));
  r.post('/shifts/:id/close', authenticate, requirePermission('shift:close'), intParam, idempotent, validate('shiftClose'), wrap(async (req, res) => {
    res.json(await cashier.closeShift(req.params.id, req.body.closingBalance, req.user, req.body));
  }));

  r.get('/clinic-schedules', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    res.json(await clinicSchedules.listSchedules({
      doctorId: parseInt(req.query.doctorId, 10) || undefined, specialty: req.query.specialty,
      includeInactive: req.query.includeInactive === 'true' }, req.user));
  }));
  r.get('/clinic-schedules/upcoming', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    res.json(await clinicSchedules.upcoming({
      specialty: req.query.specialty || null,
      from: req.query.from ? isoDate(req.query.from) : null,
      days: req.query.days }, req.user));
  }));
  r.get('/clinic-schedules/day', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    res.json(await clinicSchedules.dayView(isoDate(req.query.date), req.user));
  }));
  r.get('/clinic-schedules/substitutes', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    res.json(await clinicSchedules.substitutes({
      specialty: req.query.specialty || null,
      date: req.query.date ? isoDate(req.query.date) : null,
      absentDoctorId: parseInt(req.query.absentDoctorId, 10) || null }, req.user));
  }));
  r.post('/clinic-schedules', authenticate, requirePermission('schedule:manage'), validate('clinicSchedule'), wrap(async (req, res) => {
    res.status(201).json(await clinicSchedules.createSchedule(req.body, req.user));
  }));
  r.patch('/clinic-schedules/:id', authenticate, requirePermission('schedule:manage'), intParam, validate('clinicScheduleUpdate'), wrap(async (req, res) => {
    res.json(await clinicSchedules.updateSchedule(Number(req.params.id), req.body, req.user));
  }));
  r.post('/clinic-absences', authenticate, requirePermission('schedule:override'), validate('clinicAbsence'), wrap(async (req, res) => {
    isoDate(req.body.date);
    res.status(201).json(await clinicSchedules.recordAbsence(req.body, req.user));
  }));
  // Reception: today only (no date in the body, so no other day can be touched)
  r.post('/clinic-absences/cover-today', authenticate, requireAnyPermission('schedule:cover_today', 'schedule:override'), validate('clinicCoverToday'), wrap(async (req, res) => {
    res.status(201).json(await clinicSchedules.coverToday(req.body, req.user));
  }));
  r.post('/clinic-absences/:id/cover', authenticate, requirePermission('schedule:override'), intParam, validate('clinicCover'), wrap(async (req, res) => {
    res.json(await clinicSchedules.assignCover(Number(req.params.id), req.body.coveringDoctorId, req.user));
  }));
  r.post('/clinic-absences/:id/restore', authenticate, requirePermission('schedule:override'), intParam, wrap(async (req, res) => {
    res.json(await clinicSchedules.restore(Number(req.params.id), req.user));
  }));
}

module.exports = { registerBillingRoutes };
