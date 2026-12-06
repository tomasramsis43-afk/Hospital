/**
 * Invoices, Cashier shifts & Clinic schedules routes
 */
const { authenticate } = require('../middleware/authenticate');
const { requirePermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const billing = require('../modules/billing/billing.service');
const clinicSchedules = require('../modules/clinics/schedules.service');
const waitingReceipt = require('../modules/billing/waiting-receipt.service');
const cashier = require('../modules/cashier/cashier.service');
const { intParam, ifMatch, wrap, isoDate } = require('./helpers');

function registerBillingRoutes(r) {
  // ---------- Invoices and payments: every write needs Idempotency-Key ----------
  r.post('/invoices', authenticate, requirePermission('invoice:create'), idempotent, validate('invoice'), wrap(async (req, res) => {
    res.status(201).json(await billing.createInvoice(req.body, req.user));
  }));
  r.get('/invoices', authenticate, requirePermission('invoice:read'), wrap(async (req, res) => {
    const { visitId, patientId, status, limit } = req.query;
    res.json(await billing.listInvoices({ visitId: parseInt(visitId, 10) || undefined,
      patientId: parseInt(patientId, 10) || undefined, status, limit }, req.user));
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
    res.status(201).json(await billing.requestCancellation(req.params.id, req.body.reason, req.user));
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
  r.post('/invoices/:id/void', authenticate, requirePermission('invoice:void'), intParam, idempotent, validate('voidInvoice'), wrap(async (req, res) => {
    res.json(await billing.voidInvoice(req.params.id, req.body.reason, req.user, ifMatch(req)));
  }));
  r.post('/invoices/:id/refund', authenticate, requirePermission('invoice:refund'), intParam, idempotent, validate('refund'), wrap(async (req, res) => {
    res.json(await billing.refund(req.params.id, req.body, req.user, ifMatch(req)));
  }));

  // ---------- Shifts ----------
  r.post('/shifts/open', authenticate, requirePermission('shift:open'), idempotent, validate('shiftOpen'), wrap(async (req, res) => {
    res.status(201).json(await cashier.openShift(req.body.openingBalance, req.user));
  }));
  r.get('/shifts/current', authenticate, requirePermission('shift:open'), wrap(async (req, res) => {
    res.json({ shift: await cashier.getCurrentShift(req.user) });
  }));
  r.get('/shifts', authenticate, requirePermission('shift:close'), wrap(async (req, res) => {
    res.json(await cashier.listOpenShifts(req.user));
  }));
  r.post('/shifts/:id/close', authenticate, requirePermission('shift:close'), intParam, idempotent, validate('shiftClose'), wrap(async (req, res) => {
    res.json(await cashier.closeShift(req.params.id, req.body.closingBalance, req.user));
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
  r.post('/clinic-absences/:id/cover', authenticate, requirePermission('schedule:override'), intParam, validate('clinicCover'), wrap(async (req, res) => {
    res.json(await clinicSchedules.assignCover(Number(req.params.id), req.body.coveringDoctorId, req.user));
  }));
  r.post('/clinic-absences/:id/restore', authenticate, requirePermission('schedule:override'), intParam, wrap(async (req, res) => {
    res.json(await clinicSchedules.restore(Number(req.params.id), req.user));
  }));
}

module.exports = { registerBillingRoutes };
