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
const clinicsCatalog = require('./modules/clinics/clinics.service');
const clinicSchedules = require('./modules/clinics/schedules.service');
const inventory = require('./modules/inventory/inventory.service');
const pharmacy = require('./modules/pharmacy/pharmacy.service');
const ledger = require('./modules/ledger/ledger.service');
const contracts = require('./modules/contracts/contracts.service');
const hr = require('./modules/hr/hr.service');
const employeeFiles = require('./modules/hr/employee-files.service');
const leaves = require('./modules/hr/leaves.service');
const organization = require('./modules/organization/organization.service');
const approvals = require('./modules/approvals/approval.service');
const quality = require('./modules/quality/quality.service');
const bloodBank = require('./modules/blood-bank/blood-bank.service');
const equipment = require('./modules/equipment/equipment.service');
const masterEdit = require('./modules/master/master-edit');
const waitingReceipt = require('./modules/billing/waiting-receipt.service');
const cashier = require('./modules/cashier/cashier.service');
const reports = require('./modules/reports/reports.service');
const emr = require('./modules/emr/emr.service');
const breakGlass = require('./modules/emr/break-glass.service');
const orders = require('./modules/emr/orders.service');
const lab = require('./modules/lab/lab.service');
const radiology = require('./modules/radiology/radiology.service');
const inpatient = require('./modules/inpatient/inpatient.service');
const emergency = require('./modules/emergency/emergency.service');
const charges = require('./modules/charges/charges.service');
const surgery = require('./modules/surgery/surgery.service');
const cssd = require('./modules/cssd/cssd.service');
const { idempotent } = require('./middleware/idempotency');

// Route ids must be plain positive integers
function intParam(req, res, next) {
  if (!/^[1-9][0-9]{0,9}$/.test(req.params.id) || Number(req.params.id) > 2147483647) {
    return next(new AppError(ErrorCodes.NOT_FOUND, 'غير موجود', 404));
  }
  req.params.id = Number(req.params.id);
  next();
}

function employeeParam(req, res, next) {
  if (!/^[1-9][0-9]{0,9}$/.test(req.params.employeeId) || Number(req.params.employeeId) > 2147483647) {
    return next(new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404));
  }
  req.params.employeeId = Number(req.params.employeeId);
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

// Helper to send a clean JSON success response (avoids ReferenceError on undefined helpers)
function ok(data) {
  return data;
}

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
  // Ops diagnostic: counts by invoice status for the caller's branch (proves transfer pipeline)
  r.get('/debug/billing-pipeline', authenticate, requireAnyPermission('invoice:read', 'invoice:create'), wrap(async (req, res) => {
    if (isDatabaseMock()) return res.json({ mock: true, byStatus: {}, message: 'قاعدة البيانات غير متصلة (mock)' });
    const branchId = req.user.branchId || 1;
    const { rows } = await getPool().query(
      `SELECT status, COUNT(*)::int AS n, COALESCE(SUM(total),0) AS total
         FROM invoices WHERE branch_id = $1 GROUP BY status ORDER BY status`, [branchId]);
    const recent = await getPool().query(
      `SELECT id, invoice_number, status, total, patient_id, created_at, sent_at
         FROM invoices WHERE branch_id = $1 ORDER BY id DESC LIMIT 10`, [branchId]);
    res.json({
      branchId,
      mock: false,
      byStatus: Object.fromEntries(rows.map((r) => [r.status, { count: r.n, total: r.total }])),
      recent: recent.rows.map((r) => ({
        id: r.id, number: r.invoice_number, status: r.status, total: r.total,
        patientId: r.patient_id, createdAt: r.created_at, sentAt: r.sent_at
      }))
    });
  }));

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
  r.get('/users', authenticate, requirePermission('user:manage'), wrap(async (req, res) => {
    res.json(await auth.listUsers({
      role: req.query.role, q: req.query.q, active: req.query.active, limit: req.query.limit
    }, req.user));
  }));
  r.patch('/users/:id', authenticate, requirePermission('user:manage'), intParam, validate('userUpdate'), wrap(async (req, res) => {
    res.json(await auth.updateUser(req.params.id, req.body, req.user));
  }));
  r.post('/users/:id/activate', authenticate, requirePermission('user:manage'), intParam, wrap(async (req, res) => {
    res.json(await auth.setUserActive(req.params.id, true, req.user));
  }));
  r.post('/users/:id/deactivate', authenticate, requirePermission('user:manage'), intParam, wrap(async (req, res) => {
    res.json(await auth.setUserActive(req.params.id, false, req.user));
  }));
  r.get('/roles', authenticate, requirePermission('user:manage'), wrap(async (req, res) => {
    const { Roles: R, RolePermissions } = require('../../../packages/shared/roles');
    res.json(Object.values(R).map((role) => ({
      id: role,
      permissions: RolePermissions[role] || []
    })));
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
  r.patch('/patients/:id', authenticate, requirePermission('patient:update'), intParam, validate('patientUpdate'), wrap(async (req, res) => {
    res.json(await patients.updatePatient(req.params.id, req.body, req.user));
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
  r.post('/visits/queue/call-next', authenticate, requireAnyPermission('queue:manage', 'emr:write'), validate('callNext'), wrap(async (req, res) => {
    res.json(await visits.callNext(req.body.specialty, req.user));
  }));
  r.post('/visits/:id/complete', authenticate, requireAnyPermission('emr:write', 'visit:create'), intParam, wrap(async (req, res) => {
    res.json(await visits.completeVisit(req.params.id, req.user));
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
    res.json(await inpatient.approveDischarge(req.params.id, req.user, req.body.reason, req.body.type));
  }));
  r.get('/admissions/:id/charges', authenticate, requirePermission('admission:read'), intParam, wrap(async (req, res) => {
    await charges.accrueDaily(req.params.id, req.user);
    res.json(await charges.listCharges({ admissionId: req.params.id }, req.user));
  }));
  r.post('/admissions/:id/charges', authenticate, requirePermission('nursing:write'), intParam, validate('charge'), wrap(async (req, res) => {
    res.status(201).json(await charges.addCharge({ admissionId: Number(req.params.id) }, req.body, req.user));
  }));
  r.post('/admissions/:id/final-invoice', authenticate, requirePermission('admission:discharge'), intParam, wrap(async (req, res) => {
    res.status(201).json(await charges.requestPayment({ admissionId: Number(req.params.id) }, req.user));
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
  r.patch('/er/tickets/:id', authenticate, requirePermission('er:create'), intParam, validate('erTicketUpdate'), wrap(async (req, res) => {
    res.json(await emergency.updateTicket(req.params.id, req.body, req.user));
  }));
  r.post('/er/tickets/:id/triage', authenticate, requirePermission('er:triage'), intParam, validate('erTriage'), wrap(async (req, res) => {
    res.json(await emergency.triage(req.params.id, req.body, req.user));
  }));
  r.get('/er/tickets/:id/charges', authenticate, requirePermission('er:read'), intParam, wrap(async (req, res) => {
    res.json(await charges.listCharges({ erTicketId: Number(req.params.id) }, req.user));
  }));
  r.post('/er/tickets/:id/charges', authenticate, requirePermission('er:create'), intParam, validate('charge'), wrap(async (req, res) => {
    res.status(201).json(await charges.addCharge({ erTicketId: Number(req.params.id) }, req.body, req.user));
  }));
  r.post('/er/tickets/:id/payment-request', authenticate, requirePermission('er:create'), intParam, wrap(async (req, res) => {
    res.status(201).json(await charges.requestPayment({ erTicketId: Number(req.params.id) }, req.user));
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
    const { date, doctorId, doctorEmployeeId, specialty, status, patientId, limit } = req.query;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات غير صحيحة: التاريخ', 400, { fields: ['date'] });
    }
    res.json(await appointments.list({ date, doctorId: parseInt(doctorId, 10) || undefined,
      doctorEmployeeId: parseInt(doctorEmployeeId, 10) || undefined, specialty, status,
      patientId: parseInt(patientId, 10) || undefined, limit }, req.user));
  }));
  r.get('/appointments/availability', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    const { doctorId, doctorEmployeeId, specialty, date } = req.query;
    const doctor = parseInt(doctorId, 10) || null;
    const employee = parseInt(doctorEmployeeId, 10) || null;
    if (Boolean(doctor) === Boolean(employee) || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || (employee && !specialty)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر طبيبًا واحدًا والتخصص والتاريخ مطلوبان', 400, { fields: ['doctorId', 'doctorEmployeeId', 'specialty', 'date'] });
    }
    res.json(await appointments.availability({ doctorId: doctor, doctorEmployeeId: employee, specialty, date }, req.user));
  }));
  r.patch('/appointments/:id', authenticate, requirePermission('appointment:manage'), intParam, validate('appointmentUpdate'), wrap(async (req, res) => {
    res.json(await appointments.update(req.params.id, req.body, req.user));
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

  // ---------- Clinic schedules (weekly template, one-day absence and cover) ----------
  const isoDate = (v) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات غير صحيحة: التاريخ', 400, { fields: ['date'] });
    }
    return String(v);
  };
  r.get('/hr/doctors', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    res.json(await hr.listDoctors(req.user));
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

  // ---------- Services & settings ----------
  r.get('/clinics', authenticate, wrap(async (req, res) => {
    res.json(ok(await clinicsCatalog.listClinics(req.user)));
  }));
  r.get('/specialties', authenticate, wrap(async (req, res) => {
    res.json(await clinicsCatalog.listSpecialties(req.user));
  }));
  r.get('/specialties/catalog', authenticate, wrap(async (req, res) => {
    res.json(await clinicsCatalog.listSpecialtyCatalog(req.user));
  }));
  r.get('/specialties/catalog/all', authenticate, requirePermission('schedule:manage'), wrap(async (req, res) => {
    res.json(await clinicsCatalog.listSpecialtyCatalog(req.user, { includeInactive: true }));
  }));
  r.post('/specialties', authenticate, requirePermission('schedule:manage'), validate('specialtyCreate'), wrap(async (req, res) => {
    res.status(201).json(await clinicsCatalog.createSpecialty(req.body, req.user));
  }));
  r.patch('/specialties/:code', authenticate, requirePermission('schedule:manage'), validate('specialtyUpdate'), wrap(async (req, res) => {
    res.json(await clinicsCatalog.updateSpecialty(req.params.code, req.body, req.user));
  }));
  r.post('/specialties/:code/aliases', authenticate, requirePermission('schedule:manage'), validate('specialtyAlias'), wrap(async (req, res) => {
    res.status(201).json(await clinicsCatalog.addAlias(req.params.code, req.body.alias, req.user));
  }));
  r.get('/services', authenticate, wrap(async (req, res) => {
    res.json(await serviceCatalog.listServices(req.query.category, req.user));
  }));
  r.post('/services', authenticate, requirePermission('settings:prices'), validate('serviceCreate'), wrap(async (req, res) => {
    res.status(201).json(await serviceCatalog.createService(req.body, req.user));
  }));
  r.put('/services/:id/price', authenticate, requirePermission('settings:prices'), intParam, validate('servicePrice'), wrap(async (req, res) => {
    res.json(await serviceCatalog.changePrice(req.params.id, req.body, req.user));
  }));
  r.put('/services/:id/vat', authenticate, requirePermission('settings:prices'), intParam, validate('serviceVat'), wrap(async (req, res) => {
    res.json(await serviceCatalog.changeVat(req.params.id, req.body, req.user));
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


  
  // ---------- Accounting ----------

  // ---------- HR ----------
  // ---------- Organization, assignments & dynamic RBAC ----------
  const orgAccess = requireAnyPermission('user:manage', 'hr:manage', 'department:manage');
  r.get('/organization/departments', authenticate, orgAccess, wrap(async (req, res) => {
    res.json(await organization.listDepartments(req.user, { includeInactive: req.query.all === '1' }));
  }));
  r.post('/organization/departments', authenticate, orgAccess, wrap(async (req, res) => {
    res.status(201).json(await organization.upsertDepartment(req.body, req.user));
  }));
  r.get('/organization/roles', authenticate, orgAccess, wrap(async (req, res) => {
    res.json(await organization.listRoles(req.user));
  }));
  r.get('/organization/assignments', authenticate, orgAccess, wrap(async (req, res) => {
    res.json(await organization.listAssignments(req.user, {
      departmentId: req.query.departmentId, userId: req.query.userId
    }));
  }));
  r.post('/organization/assignments', authenticate, orgAccess, wrap(async (req, res) => {
    res.status(201).json(await organization.assignUserDepartment(req.body, req.user));
  }));
  r.post('/organization/assignments/:id/end', authenticate, orgAccess, intParam, wrap(async (req, res) => {
    res.json(await organization.endAssignment(req.params.id, req.user));
  }));
  r.post('/organization/role-assignments', authenticate, requireAnyPermission('user:manage', 'role:assign'), wrap(async (req, res) => {
    res.status(201).json(await organization.assignUserRole(req.body, req.user));
  }));
  r.get('/organization/temporary-permissions', authenticate, requireAnyPermission('user:manage', 'role:assign', 'department:manage'), wrap(async (req, res) => {
    res.json(await organization.listTemporaryPermissions(req.user, { userId: req.query.userId, activeOnly: req.query.all !== '1' }));
  }));
  r.post('/organization/temporary-permissions', authenticate, requireAnyPermission('user:manage', 'role:assign', 'department:manage'), wrap(async (req, res) => {
    res.status(201).json(await organization.grantTemporaryPermission(req.body || {}, req.user));
  }));
  r.post('/organization/temporary-permissions/:id/revoke', authenticate, requireAnyPermission('user:manage', 'role:assign', 'department:manage'), intParam, wrap(async (req, res) => {
    res.json(await organization.revokeTemporaryPermission(req.params.id, req.user));
  }));
  r.post('/organization/role-assignments/:id/end', authenticate, requireAnyPermission('user:manage', 'role:assign'), intParam, wrap(async (req, res) => {
    res.json(await organization.endRoleAssignment(req.params.id, req.user));
  }));
  r.get('/approvals/workflows', authenticate, requireAnyPermission('approval:manage', 'approval:request', 'approval:act'), wrap(async (req, res) => {
    res.json(await approvals.listWorkflows(req.user));
  }));
  r.post('/approvals/workflows', authenticate, requirePermission('approval:manage'), validate('approvalWorkflow'), wrap(async (req, res) => {
    res.status(201).json(await approvals.createWorkflow(req.body, req.user));
  }));
  r.post('/approvals/requests', authenticate, requirePermission('approval:request'), validate('approvalRequest'), wrap(async (req, res) => {
    res.status(201).json(await approvals.createRequest(req.body, req.user));
  }));
  r.get('/approvals/requests', authenticate, requireAnyPermission('approval:act', 'approval:manage'), wrap(async (req, res) => {
    res.json(await approvals.listRequests(req.user, { status: req.query.status, limit: req.query.limit }));
  }));
  r.post('/approvals/requests/:id/resubmit', authenticate, requirePermission('approval:request'), intParam, wrap(async (req, res) => {
    res.json(await approvals.resubmit(req.params.id, req.body || {}, req.user));
  }));
  r.post('/approvals/requests/:id/cancel', authenticate, requirePermission('approval:request'), intParam, wrap(async (req, res) => {
    res.json(await approvals.act(req.params.id, 'cancel', (req.body || {}).note, req.user, { ownerOnly: true }));
  }));
  r.post('/approvals/requests/:id/action', authenticate, requirePermission('approval:act'), intParam, validate('approvalAction'), wrap(async (req, res) => {
    res.json(await approvals.act(req.params.id, req.body.action, req.body.note, req.user));
  }));

  r.get('/hr/employees', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await hr.listEmployees(req.user, { activeOnly: req.query.all !== '1' }));
  }));
  r.post('/hr/employees', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.status(201).json(await hr.upsertEmployee(req.body, req.user));
  }));
  r.patch('/hr/employees/:employeeId', authenticate, requirePermission('hr:manage'), employeeParam, wrap(async (req, res) => {
    const existing = (await hr.listEmployees(req.user, { activeOnly: false })).find((e) => e.id === req.params.employeeId);
    if (!existing) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
    res.json(await hr.upsertEmployee({ ...existing, ...req.body, id: req.params.employeeId }, req.user));
  }));
  r.get('/hr/employees/:employeeId/profile', authenticate, requirePermission('hr:manage'), employeeParam, wrap(async (req, res) => {
    res.json(await hr.getEmployeeProfile(req.params.employeeId, req.user));
  }));
  r.post('/hr/employees/:employeeId/terminate', authenticate, requirePermission('hr:manage'), employeeParam, wrap(async (req, res) => {
    res.json(await hr.terminateEmployee(req.params.employeeId, req.body || {}, req.user));
  }));
  r.get('/hr/employees/:employeeId/contracts', authenticate, requirePermission('hr:read'), employeeParam, wrap(async (req, res) => {
    res.json(await employeeFiles.listContracts(req.params.employeeId, req.user));
  }));
  r.post('/hr/employees/:employeeId/contracts', authenticate, requirePermission('hr:manage'), employeeParam, wrap(async (req, res) => {
    res.status(201).json(await employeeFiles.addContract(req.params.employeeId, req.body || {}, req.user));
  }));
  r.get('/hr/employees/:employeeId/documents', authenticate, requirePermission('hr:read'), employeeParam, wrap(async (req, res) => {
    res.json(await employeeFiles.listDocuments(req.params.employeeId, req.user));
  }));
  r.post('/hr/employees/:employeeId/documents', authenticate, requirePermission('hr:manage'), employeeParam,
    express.raw({ type: ['application/pdf', 'image/png', 'image/jpeg'], limit: '5mb' }), wrap(async (req, res) => {
      let fileName = req.get('x-file-name') || 'document';
      try { fileName = decodeURIComponent(fileName); } catch { /* service sanitizes the raw header */ }
      let description = req.query.description || null;
      try { if (description) description = decodeURIComponent(description); } catch { /* validation truncates the raw value */ }
      const document = await employeeFiles.addDocument(req.params.employeeId, {
        buffer: req.body, fileName, contentType: req.get('content-type'),
        documentType: req.get('x-document-type'), description
      }, req.user);
      res.status(201).json(document);
    }));
  r.get('/hr/employees/:employeeId/documents/:documentId/download', authenticate, requirePermission('hr:read'), employeeParam,
    (req, res, next) => { req.params.id = req.params.documentId; next(); }, intParam, wrap(async (req, res) => {
      const { document, bytes } = await employeeFiles.getDocument(req.params.employeeId, req.params.id, req.user);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', document.contentType);
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(document.fileName)}`);
      res.send(bytes);
    }));
  r.get('/hr/leaves', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await leaves.listLeaves(req.user, {
      status: req.query.status || null, employeeId: parseInt(req.query.employeeId, 10) || null, year: parseInt(req.query.year, 10) || null }));
  }));
  r.get('/hr/leaves/types', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(Object.entries(leaves.LEAVE_TYPES).map(([id, name]) => ({ id, name })));
  }));
  r.get('/hr/leaves/balance/:employeeId', authenticate, requirePermission('hr:read'), employeeParam, wrap(async (req, res) => {
    res.json(await leaves.getBalance(req.params.employeeId, req.query.year, req.user));
  }));
  r.post('/hr/leaves', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.status(201).json(await leaves.requestLeave(req.body || {}, req.user));
  }));
  r.post('/hr/leaves/:id/approve', authenticate, requirePermission('hr:manage'), intParam, wrap(async (req, res) => {
    res.json(await leaves.decide(req.params.id, 'approve', (req.body || {}).note, req.user));
  }));
  r.post('/hr/leaves/:id/reject', authenticate, requirePermission('hr:manage'), intParam, wrap(async (req, res) => {
    res.json(await leaves.decide(req.params.id, 'reject', (req.body || {}).note, req.user));
  }));
  r.post('/hr/leaves/:id/cancel', authenticate, requirePermission('hr:manage'), intParam, wrap(async (req, res) => {
    res.json(await leaves.cancelLeave(req.params.id, req.user));
  }));
  r.get('/hr/attendance', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await hr.listAttendance(req.user, { date: req.query.date }));
  }));
  r.post('/hr/attendance/check-in', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.json(await hr.checkIn(Number(req.body.employeeId), req.user));
  }));
  r.post('/hr/attendance/check-out', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.json(await hr.checkOut(Number(req.body.employeeId), req.user));
  }));
  r.post('/hr/attendance/absent', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.json(await hr.markAbsent(Number(req.body.employeeId), req.user, req.body.notes));
  }));
  r.get('/hr/payroll', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await hr.listPayrollRuns(req.user));
  }));
  r.get('/hr/payroll/:id', authenticate, requirePermission('hr:read'), intParam, wrap(async (req, res) => {
    res.json(await hr.getPayrollRun(req.params.id, req.user));
  }));
  r.post('/hr/payroll/generate', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.status(201).json(await hr.generatePayroll(req.body, req.user));
  }));
  r.post('/hr/payroll/:id/approve', authenticate, requirePermission('hr:manage'), intParam, wrap(async (req, res) => {
    res.json(await hr.approvePayroll(req.params.id, req.user));
  }));
  r.post('/hr/payroll/:id/pay', authenticate, requirePermission('accounting:manage'), intParam, wrap(async (req, res) => {
    res.json(await hr.payPayroll(req.params.id, req.body || {}, req.user));
  }));

  r.get('/accounting/dashboard', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.dashboard(req.user));
  }));
  r.get('/accounting/accounts', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.listAccounts({ includeInactive: req.query.all === '1' }));
  }));
  r.post('/accounting/accounts', authenticate, requirePermission('accounting:manage'), wrap(async (req, res) => {
    res.status(201).json(await ledger.upsertAccount(req.body, req.user));
  }));
  r.post('/accounting/journals', authenticate, requirePermission('accounting:manage'), wrap(async (req, res) => {
    res.status(201).json(await ledger.postJournal(req.body, req.user));
  }));
  r.get('/accounting/journals', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.listJournals({ from: req.query.from, to: req.query.to, limit: req.query.limit }, req.user));
  }));
  r.get('/accounting/journals/:id', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), intParam, wrap(async (req, res) => {
    res.json(await ledger.getJournal(req.params.id, req.user));
  }));
  r.get('/accounting/trial-balance', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.trialBalance({ from: req.query.from, to: req.query.to }, req.user));
  }));
  r.get('/accounting/income-statement', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.incomeStatement({ from: req.query.from, to: req.query.to }, req.user));
  }));
  r.get('/accounting/accounts/:code/statement', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.accountStatement(req.params.code, { from: req.query.from, to: req.query.to }, req.user));
  }));

// ---------- Pharmacy ----------
  r.get('/pharmacy/dashboard', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.dashboard(req.user));
  }));
  r.get('/pharmacy/drugs', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.searchDrugs({ q: req.query.q, barcode: req.query.barcode, includeZero: req.query.includeZero === '1', scheduleClass: req.query.scheduleClass }, req.user));
  }));
  r.post('/pharmacy/drugs', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.upsertDrug(req.body, req.user));
  }));
  r.post('/pharmacy/receive', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.receiveStock(req.body, req.user));
  }));
  r.post('/pharmacy/sales', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.createSale(req.body, req.user));
  }));
  r.get('/pharmacy/sales', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listSales({ from: req.query.from, to: req.query.to, limit: req.query.limit }, req.user));
  }));
  r.get('/pharmacy/sales/:id', authenticate, requirePermission('inventory:read'), intParam, wrap(async (req, res) => {
    res.json(await pharmacy.getSale(req.params.id, req.user));
  }));
  r.post('/pharmacy/sales/:id/void', authenticate, requirePermission('inventory:manage'), intParam, wrap(async (req, res) => {
    res.json(await pharmacy.voidSale(req.params.id, req.body?.reason, req.user));
  }));
  r.get('/pharmacy/expiring', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.expiringReport(req.query.days, req.user));
  }));
  r.get('/pharmacy/drugs/:id/lots', authenticate, requirePermission('inventory:read'), intParam, wrap(async (req, res) => {
    res.json(await pharmacy.listLots(req.params.id, req.user));
  }));
  r.get('/pharmacy/scheduled', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listScheduledDrugs(req.user));
  }));
  r.get('/pharmacy/suppliers', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listSuppliers(req.user));
  }));
  r.post('/pharmacy/suppliers', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.upsertSupplier(req.body, req.user));
  }));
  r.post('/pharmacy/purchases', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.createPurchase(req.body, req.user));
  }));
  r.get('/pharmacy/purchases', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listPurchases({ limit: req.query.limit }, req.user));
  }));
  r.post('/pharmacy/stock-counts', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.createStockCount(req.body, req.user));
  }));
  r.get('/pharmacy/stock-counts', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listStockCounts(req.user));
  }));
  r.get('/pharmacy/tax-report', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.taxReport({ from: req.query.from, to: req.query.to }, req.user));
  }));

  // ---------- Inventory & Stock (Phase 8) ----------
  r.get('/inventory/items', authenticate, requirePermission('inventory:read'), validate('inventoryList'), wrap(async (req, res) => {
    res.json(await inventory.listItems(req.query, req.user));
  }));
  r.post('/inventory/items', authenticate, requirePermission('inventory:manage'), validate('inventoryItemUpsert'), wrap(async (req, res) => {
    res.status(201).json(await inventory.upsertItem(req.body, req.user));
  }));
  r.post('/inventory/move', authenticate, requirePermission('inventory:manage'), validate('stockMove'), wrap(async (req, res) => {
    res.status(201).json(await inventory.moveStock(req.body, req.user));
  }));
  r.get('/inventory/expiring', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    const withinDays = req.query.days ? parseInt(req.query.days, 10) : 90;
    res.json(await inventory.getExpiringItems(withinDays));
  }));

  // ---------- Contracts & Insurance (Phase 9) ----------
  r.get('/contracts', authenticate, requirePermission('contracts:read'), wrap(async (req, res) => {
    res.json(await contracts.listContracts(req.user));
  }));
  r.post('/contracts', authenticate, requirePermission('contracts:manage'), validate('contractCreate'), wrap(async (req, res) => {
    res.status(201).json(await contracts.createContract(req.body, req.user));
  }));
  r.post('/contracts/link-patient', authenticate, requirePermission('contracts:manage'), validate('contractLinkPatient'), wrap(async (req, res) => {
    res.json(await contracts.linkPatientToContract(req.body.patientId, req.body.contractId, req.body.membershipNumber, req.user));
  }));
  r.get('/patients/:id/contract', authenticate, requireAnyPermission('contracts:read', 'patient:read', 'invoice:create'), intParam, wrap(async (req, res) => {
    res.json(await contracts.getPatientContract(req.params.id, req.user));
  }));

  r.post('/contracts/:id/prices', authenticate, requirePermission('contracts:manage'), intParam, wrap(async (req, res) => {
    res.status(201).json(await contracts.setServicePrice(Number(req.params.id), Number(req.body.serviceId), req.body.price, req.user));
  }));
  r.get('/contracts/:id/prices', authenticate, requirePermission('contracts:read'), intParam, wrap(async (req, res) => {
    res.json(await contracts.listServicePrices(Number(req.params.id), req.user));
  }));
  r.post('/contracts/:id/claims', authenticate, requirePermission('contracts:manage'), intParam, wrap(async (req, res) => {
    res.status(201).json(await contracts.generateMonthlyClaim(Number(req.params.id), req.body.year, req.body.month, req.user));
  }));
  r.get('/contracts/claims', authenticate, requirePermission('contracts:read'), wrap(async (req, res) => {
    res.json(await contracts.listClaims(req.user));
  }));
  r.post('/contracts/claims/:id/status', authenticate, requirePermission('contracts:manage'), intParam, wrap(async (req, res) => {
    res.json(await contracts.updateClaimStatus(req.params.id, req.body.status, req.user));
  }));

  // Equipment
  r.get('/equipment', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await equipment.listAssets(req.user));
  }));
  r.get('/equipment/:id', authenticate, requirePermission('inventory:read'), intParam, wrap(async (req, res) => {
    res.json(await equipment.getAsset(req.params.id, req.user));
  }));
  // ---------- Edit any master record (whitelisted fields, audited) ----------
  [
    ['services', 'services', 'settings:prices'],
    ['hr/employees', 'employees', 'hr:manage'],
    ['pharmacy/suppliers', 'suppliers', 'inventory:manage'],
    ['inventory/items', 'inventoryItems', 'inventory:manage'],
    ['equipment', 'equipment', 'inventory:manage'],
    ['contracts', 'contracts', 'contracts:manage']
  ].forEach(([path, key, perm]) => {
    r.patch(`/${path}/:id`, authenticate, requirePermission(perm), intParam, wrap(async (req, res) => {
      res.json(await masterEdit.updateEntity(key, req.params.id, req.body || {}, req.user));
    }));
  });
  [
    ['organization/departments', 'departments', requireAnyPermission('user:manage', 'hr:manage', 'department:manage')],
    ['quality/indicators', 'qualityIndicators', requirePermission('quality:record')],
    ['quality/incidents', 'qualityIncidents', requirePermission('quality:record')],
    ['blood/units', 'bloodUnits', requirePermission('blood:manage')],
    ['radiology/reports', 'radiologyReports', requirePermission('radiology:report')],
    ['emr/notes', 'emrNotes', requirePermission('emr:write')],
    ['admissions', 'admissions', requirePermission('admission:create')]
  ].forEach(([path, key, guard]) => {
    r.patch(`/${path}/:id`, authenticate, guard, intParam, wrap(async (req, res) => {
      res.json(await masterEdit.updateEntity(key, req.params.id, req.body || {}, req.user));
    }));
  });
  r.patch('/accounting/accounts/:code', authenticate, requirePermission('accounting:manage'), wrap(async (req, res) => {
    if (!/^[A-Za-z0-9._-]{1,20}$/.test(req.params.code)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'رمز الحساب غير صحيح' } });
    res.json(await masterEdit.updateEntity('accounts', req.params.code, req.body || {}, req.user));
  }));
  r.delete('/equipment/:id', authenticate, requirePermission('inventory:manage'), intParam, wrap(async (req, res) => {
    res.json(await equipment.deleteAsset(req.params.id, req.user));
  }));
  r.post('/equipment', authenticate, requirePermission('inventory:manage'), validate('equipmentUpsert'), wrap(async (req, res) => {
    res.status(201).json(await equipment.upsertAsset(req.body, req.user));
  }));
  r.post('/equipment/maintenance', authenticate, requirePermission('inventory:manage'), validate('maintenanceRecord'), wrap(async (req, res) => {
    res.status(201).json(await equipment.recordMaintenance(req.body, req.user));
  }));
  r.get('/equipment/maintenance', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await equipment.listMaintenance(req.user));
  }));

  // ---------- Quality & Accreditation (Phase 10) ----------
  r.post('/quality/indicators', authenticate, requirePermission('quality:record'), validate('qualityIndicator'), wrap(async (req, res) => {
    res.status(201).json(await quality.recordIndicator(req.body, req.user));
  }));
  r.get('/quality/indicators', authenticate, requirePermission('quality:read'), wrap(async (req, res) => {
    res.json(await quality.listIndicators(req.query.code || null, req.user));
  }));
  r.get('/quality/summary', authenticate, requirePermission('quality:read'), wrap(async (req, res) => {
    res.json(await quality.getIndicatorSummary(req.user));
  }));

  // Blood bank
  r.get('/blood/units', authenticate, requirePermission('blood:read'), wrap(async (req, res) => {
    res.json(await bloodBank.listUnits(req.query, req.user));
  }));
  r.get('/blood/summary', authenticate, requirePermission('blood:read'), wrap(async (req, res) => {
    res.json(await bloodBank.getStockSummary(req.user));
  }));
  r.get('/blood/available', authenticate, requirePermission('blood:read'), wrap(async (req, res) => {
    res.json(await bloodBank.getAvailableByType(req.query.bloodType || null, req.user));
  }));
  r.post('/blood/units', authenticate, requirePermission('blood:manage'), validate('bloodUnitAdd'), wrap(async (req, res) => {
    res.status(201).json(await bloodBank.addUnit(req.body, req.user));
  }));
  r.post('/blood/issue', authenticate, requirePermission('blood:manage'), validate('bloodIssue'), wrap(async (req, res) => {
    res.json(await bloodBank.issueUnit(req.body.unitId, req.body.patientId, req.user));
  }));

  // Quality incidents
  r.get('/quality/incidents', authenticate, requirePermission('quality:read'), wrap(async (req, res) => {
    res.json(await quality.listIncidents(req.query, req.user));
  }));
  r.post('/quality/incidents', authenticate, requirePermission('quality:record'), validate('qualityIncident'), wrap(async (req, res) => {
    res.status(201).json(await quality.reportIncident(req.body, req.user));
  }));
  r.post('/quality/incidents/:id/resolve', authenticate, requirePermission('quality:record'), intParam, validate('qualityResolve'), wrap(async (req, res) => {
    res.json(await quality.resolveIncident(req.params.id, req.body.resolutionNotes, req.user));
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
  
  r.post('/emr/attachments', authenticate, requirePermission('emr:write'), wrap(async (req, res) => {
    res.status(201).json(await emr.addAttachment(req.body, req.user));
  }));
  r.get('/patients/:id/attachments', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await emr.listAttachments(Number(req.params.id), req.user));
  }));
  r.post('/emr/drug-interactions', authenticate, requireAnyPermission('emr:write', 'order:create'), wrap(async (req, res) => {
    res.json(await emr.checkDrugInteractions(req.body.drugs || []));
  }));
  r.post('/patients/:id/break-glass', authenticate, requireAnyPermission('emr:read', 'emr:write'), intParam, validate('breakGlass'), wrap(async (req, res) => {
    res.status(201).json(await breakGlass.open(req.params.id, req.body, req.user));
  }));
  r.get('/break-glass/events', authenticate, requirePermission('audit:read'), wrap(async (req, res) => {
    res.json(await breakGlass.list(req.user, { pendingOnly: req.query.pending === '1', limit: req.query.limit }));
  }));
  r.post('/break-glass/events/:id/review', authenticate, requirePermission('audit:read'), intParam, validate('breakGlassReview'), wrap(async (req, res) => {
    res.json(await breakGlass.review(req.params.id, req.body, req.user));
  }));


  // Online booking requests (public create; staff list/decide)
  const bookingLimit = rateLimit({ windowMs: 15 * 60000, limit: Number(process.env.BOOKING_RATE_LIMIT) || 10, handler: limited, standardHeaders: true, legacyHeaders: false });
  r.post('/appointments/online', bookingLimit, validate('onlineBooking'), wrap(async (req, res) => {
    res.status(201).json(await appointments.requestOnline(req.body));
  }));
  r.get('/appointments/online', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    res.json(await appointments.listOnlineRequests(req.query.status, req.user));
  }));
  r.post('/appointments/online/:id/decide', authenticate, requirePermission('appointment:manage'), intParam, wrap(async (req, res) => {
    res.json(await appointments.decideOnlineRequest(Number(req.params.id), req.body.decision, req.body.note, req.user));
  }));


  r.get('/reports/stock-alerts', authenticate, requireAnyPermission('report:operational', 'inventory:read'), wrap(async (req, res) => {
    res.json(await reports.stockAlertsReport(req.user));
  }));

  r.get('/reports/kpis', authenticate, requireAnyPermission('report:financial', 'report:operational'), wrap(async (req, res) => {
    res.json(await reports.kpis(req.user));
  }));

  r.get('/reports/dashboard', authenticate, requireAnyPermission('report:financial', 'report:operational'), wrap(async (req, res) => {
    res.json(await reports.dashboard(req.user));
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
  // Per-IP; a hospital LAN usually shares one public IP, so the default must cover a whole floor of staff (override with API_RATE_LIMIT)
  const apiLimited = (req, res, next) => next(new AppError(ErrorCodes.FORBIDDEN, 'محاولات كثيرة، حاول لاحقاً', 429));
  app.use('/api', rateLimit({ windowMs: 60000, limit: Number(process.env.API_RATE_LIMIT) || 1500, handler: apiLimited, standardHeaders: true, legacyHeaders: false }));
  app.use(express.json({ limit: '1mb' }));

  // Health
  app.get('/health', (req, res) => {
    const { isDatabaseMock } = require('./core/db/pool');
    res.json({ status: 'ok', database: isDatabaseMock() ? 'mock' : 'connected' });
  });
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

  // API contract
  app.get('/openapi.yaml', (req, res) => res.type('text/yaml').sendFile(path.join(__dirname, '../../../docs/api/openapi.yaml')));

  // Web screens
  app.use(express.static(path.join(__dirname, '../../web')));
  app.get('/', (req, res) => res.redirect('/screens/login/'));

  app.use(errorHandler);
  return app;
}

module.exports = { createApp, buildApiRouter };
