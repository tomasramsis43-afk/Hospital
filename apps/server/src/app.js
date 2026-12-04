/**
 * Express app — HTTP layer for the Hospital System
 * Auth (JWT + 2FA) + RBAC + Patients + Visits/Queue + Billing + static screens.
 * All routes live in one router and are mounted at /api and /api/v1.
 */
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('./core/errors/AppError');
const { isDatabaseMock, getPool } = require('./core/db/pool');
const { requestIdMiddleware } = require('./middleware/requestId');
const { errorHandler } = require('./middleware/errorHandler');
const { authenticate } = require('./middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('./middleware/rbac');
const { validate } = require('./middleware/validate');
const auth = require('./modules/auth/auth.service');
const patients = require('./modules/patients/patients.service');
const visits = require('./modules/visits/visits.service');
const appointments = require('./modules/appointments/appointments.service');
const billing = require('./modules/billing/billing.service');
const serviceCatalog = require('./modules/services/services.service');
const waitingReceipt = require('./modules/billing/waiting-receipt.service');
const cashier = require('./modules/cashier/cashier.service');
<<<<<<< Updated upstream
const reports = require('./modules/reports/reports.service');
const emr = require('./modules/emr/emr.service');
const orders = require('./modules/emr/orders.service');
const lab = require('./modules/lab/lab.service');
const radiology = require('./modules/radiology/radiology.service');
const inpatient = require('./modules/inpatient/inpatient.service');
const emergency = require('./modules/emergency/emergency.service');
const surgery = require('./modules/surgery/surgery.service');
const cssd = require('./modules/cssd/cssd.service');
=======
const emr = require('./modules/emr/emr.service');
>>>>>>> Stashed changes
const { idempotent } = require('./middleware/idempotency');

// Route ids must be plain positive integers
function intParam(req, res, next) {
  if (!/^[1-9][0-9]{0,9}$/.test(req.params.id) || Number(req.params.id) > 2147483647) {
    return next(new AppError(ErrorCodes.NOT_FOUND, 'غير موجود', 404));
  }
  req.params.id = Number(req.params.id);
  next();
}

// If-Match: "3" or 3 -> version number for optimistic locking (optional)
function ifMatch(req) {
  const raw = req.headers['if-match'];
  if (raw == null) return undefined;
  const n = Number(String(raw).replace(/"/g, ''));
  if (!Number.isInteger(n)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'If-Match غير صحيح', 400);
  return n;
}

function wrap(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

const limitOf = (value, def, max) => Math.min(Math.max(parseInt(value, 10) || def, 1), max);

function buildApiRouter() {
  const r = express.Router();

  // ---------- Auth ----------
  const limited = (req, res, next) => next(new AppError(ErrorCodes.FORBIDDEN, 'محاولات كثيرة، حاول لاحقاً', 429));
  const loginLimit = rateLimit({ windowMs: 15 * 60000, limit: 30, skipSuccessfulRequests: true, handler: limited, standardHeaders: true, legacyHeaders: false });
  const mfaLimit = rateLimit({ windowMs: 15 * 60000, limit: 20, skipSuccessfulRequests: true, handler: limited, standardHeaders: true, legacyHeaders: false });

  r.post('/auth/login', loginLimit, validate('login'), wrap(async (req, res) => {
    res.json(await auth.login(req.body.username, req.body.password, req.requestId));
  }));
  r.post('/auth/2fa/verify', mfaLimit, validate('twoFactorVerify'), wrap(async (req, res) => {
    res.json(await auth.verify2fa(req.body.challengeToken, req.body.code, req.requestId));
  }));
  r.get('/auth/me', authenticate, (req, res) => res.json({ user: req.user }));
  r.post('/auth/2fa/setup', authenticate, wrap(async (req, res) => {
    res.json(await auth.setup2fa(req.user));
  }));
  r.post('/auth/2fa/enable', authenticate, validate('twoFactorCode'), wrap(async (req, res) => {
    res.json(await auth.enable2fa(req.user, req.body.code));
  }));
  r.post('/auth/2fa/disable', authenticate, validate('twoFactorDisable'), wrap(async (req, res) => {
    res.json(await auth.disable2fa(req.user, req.body));
  }));
  r.post('/auth/2fa/backup-codes', authenticate, validate('twoFactorCode'), wrap(async (req, res) => {
    res.json(await auth.regenerateBackupCodes(req.user, req.body.code));
  }));

  // ---------- Users / staff directory ----------
  r.post('/users', authenticate, requirePermission('user:manage'), validate('user'), wrap(async (req, res) => {
    res.status(201).json(await auth.createUser(req.body, req.user));
  }));
  r.put('/users/:id/mfa', authenticate, requirePermission('user:manage'), intParam, validate('mfaPolicy'), wrap(async (req, res) => {
    res.json(await auth.setMfaRequired(req.params.id, req.body.required, req.user));
  }));
  r.get('/users/doctors', authenticate, wrap(async (req, res) => {
    if (isDatabaseMock()) return res.json([]);
    const { specialty } = req.query;
    const params = [];
    let clause = '';
    if (specialty) { params.push(specialty); clause = 'AND $1 = ANY(COALESCE(specialties, ARRAY[]::text[]))'; }
    const { rows } = await getPool().query(
      `SELECT id, full_name, username, roles, specialties FROM users
        WHERE is_active = true AND 'doctor' = ANY(roles) ${clause} ORDER BY full_name`, params);
    res.json(rows.map((u) => ({ id: u.id, fullName: u.full_name, username: u.username,
      specialties: u.specialties || [] })));
  }));

  // ---------- Patients ----------
  r.post('/patients', authenticate, requirePermission('patient:create'), validate('patient'), wrap(async (req, res) => {
    res.status(201).json(await patients.registerPatient(req.body, req.user));
  }));
  r.get('/patients', authenticate, requirePermission('patient:read'), wrap(async (req, res) => {
    const { q, mrn, phone, limit } = req.query;
    res.json(await patients.findPatients({ q, mrn, phone, limit }, req.user));
  }));
  r.get('/patients/:id/timeline', authenticate, requirePermission('patient:read'), intParam, wrap(async (req, res) => {
    res.json(await patients.getTimeline(req.params.id, req.user));
  }));
  r.post('/patients/merge', authenticate, requirePermission('patient:merge'), validate('patientMerge'), wrap(async (req, res) => {
    res.json(await patients.mergePatients(req.body, req.user));
  }));
  r.get('/patients/:id/card', authenticate, requirePermission('patient:read'), intParam, wrap(async (req, res) => {
    res.json(await patients.getPatientCard(req.params.id, req.user));
  }));
  r.get('/patients/:id', authenticate, requirePermission('patient:read'), intParam, wrap(async (req, res) => {
    res.json(await patients.getPatientById(req.params.id, req.user));
  }));

  // ---------- Visits & queue ----------
  r.post('/visits', authenticate, requirePermission('visit:create'), validate('visit'), wrap(async (req, res) => {
    res.status(201).json(await visits.openVisit(req.body, req.user));
  }));
  r.get('/visits/open', authenticate, requirePermission('visit:read'), wrap(async (req, res) => {
    const { specialty, limit } = req.query;
    res.json(await visits.listOpenVisits({ branchId: req.user.branchId, specialty, limit }, req.user));
  }));
  r.post('/visits/queue/call-next', authenticate, requirePermission('queue:manage'), validate('callNext'), wrap(async (req, res) => {
    res.json(await visits.callNext(req.body.specialty, req.user));
  }));
  r.get('/visits/:id', authenticate, requirePermission('visit:read'), intParam, wrap(async (req, res) => {
    res.json(await visits.getVisitById(req.params.id, req.user));
  }));

  // ---------- EMR: clinical notes & orders ----------
  r.post('/emr/notes', authenticate, requirePermission('emr:write'), validate('clinicalNote'), wrap(async (req, res) => {
    res.status(201).json(await emr.createNote(req.body, req.user));
  }));
  r.get('/patients/:id/notes', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await emr.getPatientNotes(req.params.id, req.query.limit, req.user));
  }));
  r.get('/visits/:id/encounter', authenticate, requireAnyPermission('emr:read', 'visit:read'), intParam, wrap(async (req, res) => {
    res.json(await emr.getEncounter(req.params.id, req.user));
  }));
  r.get('/visits/:id/notes', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await emr.getVisitNotes(req.params.id, req.user));
  }));
  r.post('/emr/orders', authenticate, requirePermission('order:create'), validate('clinicalOrder'), wrap(async (req, res) => {
    res.status(201).json(await emr.createOrder(req.body, req.user));
  }));
  r.get('/visits/:id/orders', authenticate, requireAnyPermission('emr:read', 'lab:result', 'radiology:report'), intParam, wrap(async (req, res) => {
    res.json(await emr.getVisitOrders(req.params.id, req.user));
  }));
  r.get('/orders/worklist/:type', authenticate, requireAnyPermission('lab:result', 'radiology:report', 'order:create'), wrap(async (req, res) => {
    const type = String(req.params.type);
    if (!['lab', 'radiology', 'procedure'].includes(type)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نوع الطلب غير معروف', 400);
    }
    const statuses = String(req.query.status || '').split(',').map((s) => s.trim()).filter(Boolean);
    res.json(await emr.getWorklist(type, statuses, req.user));
  }));
  r.get('/orders/:id', authenticate, requireAnyPermission('emr:read', 'lab:result', 'radiology:report'), intParam, wrap(async (req, res) => {
    res.json(await orders.getOrder(req.params.id, req.user));
  }));
  r.post('/orders/:id/status', authenticate, requireAnyPermission('order:create', 'lab:result', 'radiology:report'), intParam, validate('orderStatus'), wrap(async (req, res) => {
    res.json(await orders.updateOrderStatus(req.params.id, req.body.status, req.user, req.body.note));
  }));

  // ---------- Laboratory ----------
  r.post('/lab/samples', authenticate, requirePermission('lab:result'), validate('labSample'), wrap(async (req, res) => {
    res.status(201).json(await lab.receiveSample(req.body, req.user));
  }));
  r.get('/lab/samples/pending', authenticate, requirePermission('lab:result'), wrap(async (req, res) => {
    res.json(await lab.getPendingSamples(req.user));
  }));
  r.post('/lab/results', authenticate, requirePermission('lab:result'), validate('labResult'), wrap(async (req, res) => {
    res.status(201).json(await lab.enterResult(req.body, req.user));
  }));
  r.get('/lab/results/:id', authenticate, requireAnyPermission('lab:result', 'emr:read'), intParam, wrap(async (req, res) => {
    res.json(await lab.getResult(req.params.id, req.user));
  }));
  r.post('/lab/results/:id/verify', authenticate, requirePermission('lab:result'), intParam, wrap(async (req, res) => {
    res.json(await lab.verifyResult(req.params.id, req.user));
  }));
  r.get('/patients/:id/lab-results', authenticate, requireAnyPermission('lab:result', 'emr:read'), intParam, wrap(async (req, res) => {
    res.json(await lab.getPatientResults(req.params.id, req.query.limit, req.user));
  }));

  // ---------- Radiology ----------
  r.post('/radiology/reports', authenticate, requirePermission('radiology:report'), validate('radiologyReport'), wrap(async (req, res) => {
    res.status(201).json(await radiology.createReport(req.body, req.user));
  }));
  r.get('/radiology/reports/:id', authenticate, requireAnyPermission('radiology:report', 'emr:read'), intParam, wrap(async (req, res) => {
    res.json(await radiology.getReport(req.params.id, req.user));
  }));
  r.post('/radiology/reports/:id/verify', authenticate, requirePermission('radiology:report'), intParam, wrap(async (req, res) => {
    res.json(await radiology.verifyReport(req.params.id, req.user));
  }));
  r.get('/patients/:id/radiology-reports', authenticate, requireAnyPermission('radiology:report', 'emr:read'), intParam, wrap(async (req, res) => {
    res.json(await radiology.getPatientReports(req.params.id, req.query.limit, req.user));
  }));

  // ---------- Inpatient: beds, admissions, nursing ----------
  r.get('/beds', authenticate, requirePermission('bed:read'), wrap(async (req, res) => {
    res.json(await inpatient.getBeds(req.query.ward, req.user));
  }));
  r.post('/beds/:id/status', authenticate, requirePermission('bed:manage'), intParam, validate('bedStatus'), wrap(async (req, res) => {
    res.json(await inpatient.setBedStatus(req.params.id, req.body.status, req.user));
  }));
  r.get('/admissions', authenticate, requirePermission('admission:read'), wrap(async (req, res) => {
    res.json(await inpatient.listAdmissions(req.user, req.query.status || 'active'));
  }));
  r.post('/admissions', authenticate, requirePermission('admission:create'), validate('admission'), wrap(async (req, res) => {
    res.status(201).json(await inpatient.admitPatient(req.body, req.user));
  }));
  r.get('/admissions/:id', authenticate, requirePermission('admission:read'), intParam, wrap(async (req, res) => {
    res.json(await inpatient.getAdmission(req.params.id, req.user));
  }));
  r.post('/admissions/:id/discharge', authenticate, requirePermission('admission:discharge'), intParam, validate('discharge'), wrap(async (req, res) => {
    res.json(await inpatient.approveDischarge(req.params.id, req.user, req.body.reason));
  }));
  r.post('/admissions/:id/notes', authenticate, requirePermission('nursing:write'), intParam, validate('nursingNote'), wrap(async (req, res) => {
    res.status(201).json(await inpatient.addNursingNote(req.params.id, req.body, req.user));
  }));
  r.get('/admissions/:id/notes', authenticate, requirePermission('nursing:read'), intParam, wrap(async (req, res) => {
    res.json(await inpatient.getNursingNotes(req.params.id, req.user));
  }));

  // ---------- Operating rooms & CSSD ----------
  r.get('/or/rooms', authenticate, requirePermission('surgery:read'), wrap(async (req, res) => {
    res.json(await surgery.listRooms(req.user));
  }));
  r.get('/or/staff', authenticate, requirePermission('surgery:schedule'), wrap(async (req, res) => {
    res.json(await surgery.listStaff(req.user));
  }));
  r.get('/or/fees', authenticate, requirePermission('settings:prices'), wrap(async (req, res) => {
    res.json(await surgery.getFees());
  }));
  r.put('/or/fees', authenticate, requirePermission('settings:prices'), validate('surgeryFees'), wrap(async (req, res) => {
    res.json(await surgery.setFees(req.body, req.user));
  }));
  r.get('/surgeries', authenticate, requirePermission('surgery:read'), wrap(async (req, res) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : null;
    res.json(await surgery.listSurgeries(req.user, { date }));
  }));
  r.post('/surgeries', authenticate, requirePermission('surgery:schedule'), validate('surgery'), wrap(async (req, res) => {
    res.status(201).json(await surgery.schedule(req.body, req.user));
  }));
  r.get('/surgeries/:id', authenticate, requirePermission('surgery:read'), intParam, wrap(async (req, res) => {
    res.json(await surgery.getSurgery(req.params.id, req.user));
  }));
  r.post('/surgeries/:id/checklist', authenticate, requirePermission('surgery:checklist'), intParam, validate('surgeryChecklist'), wrap(async (req, res) => {
    res.json(await surgery.signStage(req.params.id, req.body, req.user));
  }));
  r.post('/surgeries/:id/trays', authenticate, requirePermission('surgery:checklist'), intParam, validate('surgeryTray'), wrap(async (req, res) => {
    res.json(await surgery.attachTray(req.params.id, req.body.trayId, req.user));
  }));
  r.post('/surgeries/:id/start', authenticate, requirePermission('surgery:manage'), intParam, wrap(async (req, res) => {
    res.json(await surgery.start(req.params.id, req.user));
  }));
  r.post('/surgeries/:id/complete', authenticate, requirePermission('surgery:manage'), intParam, wrap(async (req, res) => {
    res.json(await surgery.complete(req.params.id, req.user));
  }));
  r.post('/surgeries/:id/cancel', authenticate, requirePermission('surgery:schedule'), intParam, validate('surgeryCancel'), wrap(async (req, res) => {
    res.json(await surgery.cancel(req.params.id, req.body.reason, req.user));
  }));
  r.get('/cssd/trays', authenticate, requirePermission('cssd:read'), wrap(async (req, res) => {
    res.json(await cssd.listTrays(req.user));
  }));
  r.post('/cssd/trays', authenticate, requirePermission('cssd:sterilize'), validate('tray'), wrap(async (req, res) => {
    res.status(201).json(await cssd.createTray(req.body, req.user));
  }));
  r.post('/cssd/trays/:id/cycles', authenticate, requirePermission('cssd:sterilize'), intParam, validate('sterilization'), wrap(async (req, res) => {
    res.status(201).json(await cssd.recordCycle(req.params.id, req.body, req.user));
  }));

  // ---------- Emergency ----------
  r.post('/er/tickets', authenticate, requirePermission('er:create'), validate('erTicket'), wrap(async (req, res) => {
    res.status(201).json(await emergency.openTicket(req.body, req.user));
  }));
  r.get('/er/tickets', authenticate, requirePermission('er:read'), wrap(async (req, res) => {
    res.json(await emergency.listTickets(req.user, req.query.status || 'active'));
  }));
  r.get('/er/tickets/:id', authenticate, requirePermission('er:read'), intParam, wrap(async (req, res) => {
    res.json(await emergency.getTicket(req.params.id, req.user));
  }));
  r.post('/er/tickets/:id/triage', authenticate, requirePermission('er:triage'), intParam, validate('erTriage'), wrap(async (req, res) => {
    res.json(await emergency.triage(req.params.id, req.body, req.user));
  }));
  r.post('/er/tickets/:id/start', authenticate, requirePermission('er:manage'), intParam, validate('erStart'), wrap(async (req, res) => {
    res.json(await emergency.startTreatment(req.params.id, req.body.doctorId, req.user));
  }));
  r.post('/er/tickets/:id/close', authenticate, requirePermission('er:manage'), intParam, validate('erClose'), wrap(async (req, res) => {
    res.json(await emergency.closeTicket(req.params.id, req.body, req.user));
  }));

  // ---------- Appointments ----------
  r.post('/appointments', authenticate, requirePermission('appointment:create'), validate('appointment'), wrap(async (req, res) => {
    res.status(201).json(await appointments.book(req.body, req.user));
  }));
  r.get('/appointments', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    const { date, doctorId, specialty, status, patientId, limit } = req.query;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات غير صحيحة: التاريخ', 400, { fields: ['date'] });
    }
    res.json(await appointments.list({ date, doctorId: parseInt(doctorId, 10) || undefined, specialty, status,
      patientId: parseInt(patientId, 10) || undefined, limit }, req.user));
  }));
  r.post('/appointments/:id/cancel', authenticate, requirePermission('appointment:manage'), intParam, validate('appointmentCancel'), wrap(async (req, res) => {
    res.json(await appointments.cancel(req.params.id, req.body.reason, req.user));
  }));
  r.post('/appointments/:id/no-show', authenticate, requirePermission('appointment:manage'), intParam, wrap(async (req, res) => {
    res.json(await appointments.markNoShow(req.params.id, req.user));
  }));
  r.post('/appointments/:id/check-in', authenticate, requirePermission('appointment:manage'), intParam, wrap(async (req, res) => {
    res.json(await appointments.checkIn(req.params.id, req.user));
  }));

  // ---------- Invoices and payments: every write needs Idempotency-Key ----------
  r.post('/invoices', authenticate, requirePermission('invoice:create'), idempotent, validate('invoice'), wrap(async (req, res) => {
    res.status(201).json(await billing.createInvoice(req.body, req.user));
  }));
  r.get('/invoices', authenticate, requirePermission('invoice:read'), wrap(async (req, res) => {
    const { visitId, patientId, status, limit } = req.query;
    res.json(await billing.listInvoices({ visitId: parseInt(visitId, 10) || undefined,
      patientId: parseInt(patientId, 10) || undefined, status, limit }, req.user));
  }));
  // Cancellation: reception requests, the treasury decides (declared before /invoices/:id)
  r.get('/invoices/cancel-requests', authenticate, requirePermission('invoice:cancel_decide'), wrap(async (req, res) => {
    res.json(await billing.listCancelRequests({ status: req.query.status, limit: req.query.limit }, req.user));
  }));
  r.post('/invoices/cancel-requests/:id/approve', authenticate, requirePermission('invoice:cancel_decide'), intParam, idempotent, validate('cancelApprove'), wrap(async (req, res) => {
    res.json(await billing.decideCancellation(req.params.id, { approve: true, note: req.body.note }, req.user));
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

  // ---------- Services & settings ----------
  r.get('/services', authenticate, wrap(async (req, res) => {
    res.json(await serviceCatalog.listServices(req.query.category, req.user));
  }));
  r.post('/services', authenticate, requirePermission('settings:prices'), validate('serviceCreate'), wrap(async (req, res) => {
    res.status(201).json(await serviceCatalog.createService(req.body, req.user));
  }));
  r.put('/services/:id/price', authenticate, requirePermission('settings:prices'), intParam, validate('servicePrice'), wrap(async (req, res) => {
    res.json(await serviceCatalog.changePrice(req.params.id, req.body, req.user));
  }));
  r.get('/services/:id/history', authenticate, requirePermission('settings:prices'), intParam, wrap(async (req, res) => {
    res.json(await serviceCatalog.getPriceHistory(req.params.id, req.user));
  }));
  r.get('/settings', authenticate, requireAnyPermission('settings:prices', 'user:manage'), wrap(async (req, res) => {
    if (isDatabaseMock()) return res.json([]);
    const { rows } = await getPool().query('SELECT key, value, description, version, updated_at FROM settings ORDER BY key');
    res.json(rows);
  }));
  r.put('/settings/:key', authenticate, requirePermission('settings:prices'), wrap(async (req, res) => {
    if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الإعدادات تحتاج قاعدة بيانات', 503);
    const { rows } = await getPool().query(
      `UPDATE settings SET value = $2::jsonb, version = version + 1, updated_by = $3, updated_at = NOW()
       WHERE key = $1 RETURNING key, value, version`, [req.params.key, JSON.stringify(req.body), req.user.id]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الإعداد غير موجود', 404);
    res.json(rows[0]);
  }));

  // ---------- Audit ----------
  r.get('/audit', authenticate, requirePermission('audit:read'), wrap(async (req, res) => {
    const limit = limitOf(req.query.limit, 50, 200);
    const before = parseInt(req.query.before, 10) || null;
    const { rows } = await getPool().query(
      'SELECT * FROM audit_log WHERE ($1::bigint IS NULL OR id < $1) ORDER BY id DESC LIMIT $2', [before, limit]);
    res.json(rows);
  }));

  // ---------- Reports ----------
  r.get('/reports/daily-revenue', authenticate, requirePermission('report:financial'), wrap(async (req, res) => {
    res.json(await reports.dailyRevenueReport(req.query.date, req.user));
  }));
  r.get('/reports/patient-flow', authenticate, requireAnyPermission('report:financial', 'patient:read'), wrap(async (req, res) => {
    res.json(await reports.patientFlowReport(req.query.from, req.query.to, req.user));
  }));
  r.get('/reports/occupancy', authenticate, requirePermission('report:financial'), wrap(async (req, res) => {
    res.json(await reports.occupancyReport(req.user));
  }));

  r.use((req, res, next) => next(new AppError(ErrorCodes.NOT_FOUND, 'Route not found', 404)));
  return r;
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        // Screens still use inline scripts; remove once they move to files
        scriptSrc: ["'self'", "'unsafe-inline'"],
        scriptSrcAttr: ["'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null
      }
    },
    frameguard: { action: 'deny' }
  }));
  app.use(['/api', '/api/v1'], (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const limited = (req, res, next) => next(new AppError(ErrorCodes.FORBIDDEN, 'محاولات كثيرة، حاول لاحقاً', 429));
  app.use('/api', rateLimit({ windowMs: 60000, limit: 600, handler: limited, standardHeaders: true, legacyHeaders: false }));
  app.use(express.json({ limit: '1mb' }));

  // Health
  app.get('/health', (req, res) => res.json({ status: 'ok' }));
  app.get('/health/ready', async (req, res) => {
    if (isDatabaseMock()) return res.json({ status: 'ready', database: 'mock' });
    try {
      await getPool().query('SELECT 1');
      res.json({ status: 'ready', database: 'connected' });
    } catch (e) {
      res.status(503).json({ status: 'unavailable', database: 'disconnected' });
    }
  });

  const api = buildApiRouter();
  app.use('/api', api);
  app.use('/api/v1', api);

<<<<<<< Updated upstream
  // API contract
  app.get('/openapi.yaml', (req, res) => res.type('text/yaml').sendFile(path.join(__dirname, '../../../docs/api/openapi.yaml')));
=======
  // Users (admin)
  app.post('/api/users', authenticate, requirePermission('user:manage'), validate('user'), wrap(async (req, res) => {
    res.status(201).json(await auth.createUser(req.body, req.user));
  }));

  // Patients
  app.post('/api/patients', authenticate, requirePermission('patient:create'), validate('patient'), wrap(async (req, res) => {
    res.status(201).json(await patients.registerPatient(req.body, req.user));
  }));
  app.get('/api/patients', authenticate, requirePermission('patient:read'), wrap(async (req, res) => {
    const { q, mrn, phone, limit } = req.query;
    res.json(await patients.findPatients({ q, mrn, phone, limit }, req.user));
  }));
  app.post('/api/patients/merge', authenticate, requirePermission('patient:merge'), validate('patientMerge'), wrap(async (req, res) => {
    res.json(await patients.mergePatients(req.body, req.user));
  }));
  app.get('/api/patients/:id/card', authenticate, requirePermission('patient:read'), intParam, wrap(async (req, res) => {
    res.json(await patients.getPatientCard(req.params.id, req.user));
  }));
  app.get('/api/patients/:id', authenticate, requirePermission('patient:read'), wrap(async (req, res) => {
    res.json(await patients.getPatientById(req.params.id, req.user));
  }));

  // Visits & queue
  app.post('/api/visits', authenticate, requirePermission('visit:create'), validate('visit'), wrap(async (req, res) => {
    res.status(201).json(await visits.openVisit(req.body, req.user));
  }));
  app.get('/api/visits/open', authenticate, requirePermission('visit:read'), wrap(async (req, res) => {
    const { specialty, limit } = req.query;
    res.json(await visits.listOpenVisits({ branchId: req.user.branchId, specialty, limit }, req.user));
  }));
  app.post('/api/visits/queue/call-next', authenticate, requirePermission('queue:manage'), validate('callNext'), wrap(async (req, res) => {
    res.json(await visits.callNext(req.body.specialty, req.user));
  }));
  app.get('/api/visits/:id', authenticate, requirePermission('visit:read'), wrap(async (req, res) => {
    res.json(await visits.getVisitById(req.params.id, req.user));
  }));

  // Appointments
  app.post('/api/appointments', authenticate, requirePermission('appointment:create'), validate('appointment'), wrap(async (req, res) => {
    res.status(201).json(await appointments.book(req.body, req.user));
  }));
  app.get('/api/appointments', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    const { date, doctorId, specialty, status, patientId, limit } = req.query;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات غير صحيحة: التاريخ', 400, { fields: ['date'] });
    }
    res.json(await appointments.list({ date, doctorId: parseInt(doctorId, 10) || undefined, specialty, status,
      patientId: parseInt(patientId, 10) || undefined, limit }, req.user));
  }));
  app.post('/api/appointments/:id/cancel', authenticate, requirePermission('appointment:manage'), intParam, validate('appointmentCancel'), wrap(async (req, res) => {
    res.json(await appointments.cancel(req.params.id, req.body.reason, req.user));
  }));
  app.post('/api/appointments/:id/no-show', authenticate, requirePermission('appointment:manage'), intParam, wrap(async (req, res) => {
    res.json(await appointments.markNoShow(req.params.id, req.user));
  }));
  app.post('/api/appointments/:id/check-in', authenticate, requirePermission('appointment:manage'), intParam, wrap(async (req, res) => {
    res.json(await appointments.checkIn(req.params.id, req.user));
  }));

  // Invoices and payments: every write needs Idempotency-Key
  app.post('/api/invoices', authenticate, requirePermission('invoice:create'), idempotent, validate('invoice'), wrap(async (req, res) => {
    res.status(201).json(await billing.createInvoice(req.body, req.user));
  }));
  app.get('/api/invoices', authenticate, requirePermission('invoice:read'), wrap(async (req, res) => {
    const { visitId, patientId, status, limit } = req.query;
    res.json(await billing.listInvoices({ visitId: parseInt(visitId, 10) || undefined,
      patientId: parseInt(patientId, 10) || undefined, status, limit }, req.user));
  }));
  app.get('/api/invoices/:id', authenticate, requirePermission('invoice:read'), intParam, wrap(async (req, res) => {
    res.json(await billing.getInvoice(req.params.id, req.user));
  }));
  app.post('/api/invoices/:id/pay', authenticate, requirePermission('invoice:pay'), intParam, idempotent, validate('payment'), wrap(async (req, res) => {
    res.json(await billing.pay(req.params.id, req.body, req.user));
  }));
  app.post('/api/invoices/:id/void', authenticate, requirePermission('invoice:void'), intParam, idempotent, validate('voidInvoice'), wrap(async (req, res) => {
    res.json(await billing.voidInvoice(req.params.id, req.body.reason, req.user, ifMatch(req)));
  }));
  app.post('/api/invoices/:id/refund', authenticate, requirePermission('invoice:refund'), intParam, idempotent, validate('refund'), wrap(async (req, res) => {
    res.json(await billing.refund(req.params.id, req.body, req.user, ifMatch(req)));
  }));

  // Shifts
  app.post('/api/shifts/open', authenticate, requirePermission('shift:open'), idempotent, validate('shiftOpen'), wrap(async (req, res) => {
    res.status(201).json(await cashier.openShift(req.body.openingBalance, req.user));
  }));
  app.get('/api/shifts/current', authenticate, requirePermission('shift:open'), wrap(async (req, res) => {
    res.json({ shift: await cashier.getCurrentShift(req.user) });
  }));
  app.post('/api/shifts/:id/close', authenticate, requirePermission('shift:close'), intParam, idempotent, validate('shiftClose'), wrap(async (req, res) => {
    res.json(await cashier.closeShift(req.params.id, req.body.closingBalance, req.user));
  }));

  // Clinics and EMR
  app.get('/api/icd10', authenticate, requirePermission('emr:read'), wrap(async (req, res) => {
    res.json(await emr.searchIcd10(req.query.q, req.query.limit));
  }));
  app.post('/api/visits/:id/note', authenticate, requirePermission('emr:write'), intParam, validate('emrNote'), wrap(async (req, res) => {
    const { version, ...data } = req.body;
    res.json(await emr.saveVisitNote(req.params.id, data, req.user, version));
  }));
  app.post('/api/emr/notes/:id/sign', authenticate, requirePermission('emr:write'), intParam, wrap(async (req, res) => {
    res.json(await emr.signNote(req.params.id, req.user));
  }));
  app.post('/api/emr/notes/:id/addendum', authenticate, requirePermission('emr:write'), intParam, validate('emrAddendum'), wrap(async (req, res) => {
    res.status(201).json(await emr.addAddendum(req.params.id, req.body.text, req.user));
  }));
  app.post('/api/visits/:id/orders', authenticate, requirePermission('order:create'), intParam, validate('clinicalOrder'), wrap(async (req, res) => {
    res.status(201).json(await emr.createClinicalOrder(req.params.id, req.body, req.user));
  }));
  app.get('/api/visits/:id/orders', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await emr.listVisitOrders(req.params.id, req.user));
  }));
  app.post('/api/orders/:id/cancel', authenticate, requirePermission('order:create'), intParam, validate('orderCancel'), wrap(async (req, res) => {
    res.json(await emr.cancelClinicalOrder(req.params.id, req.body.reason, req.user));
  }));
  app.post('/api/visits/:id/complete', authenticate, requirePermission('emr:write'), intParam, wrap(async (req, res) => {
    res.json(await emr.completeVisit(req.params.id, req.user));
  }));
  app.get('/api/patients/:id/emr', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await emr.getPatientRecord(req.params.id, req.user, req.query.limit));
  }));

  app.get('/api/audit', authenticate, requirePermission('audit:read'), wrap(async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const before = parseInt(req.query.before, 10) || null;
    const { rows } = await getPool().query(
      'SELECT * FROM audit_log WHERE ($1::bigint IS NULL OR id < $1) ORDER BY id DESC LIMIT $2', [before, limit]);
    res.json(rows);
  }));
>>>>>>> Stashed changes

  // Web screens
  app.use(express.static(path.join(__dirname, '../../web')));
  app.get('/', (req, res) => res.redirect('/screens/login/'));

  app.use(errorHandler);
  return app;
}

module.exports = { createApp, buildApiRouter };
