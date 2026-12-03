/**
 * Express app - HTTP layer for the Hospital System
 * Auth (JWT) + RBAC + Patients + Visits/Queue, static screens, health checks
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
const { requirePermission } = require('./middleware/rbac');
const { validate } = require('./middleware/validate');
const auth = require('./modules/auth/auth.service');
const patients = require('./modules/patients/patients.service');
const visits = require('./modules/visits/visits.service');
const appointments = require('./modules/appointments/appointments.service');
const billing = require('./modules/billing/billing.service');
const cashier = require('./modules/cashier/cashier.service');
const catalog = require('./modules/catalog/catalog.service');
const receipts = require('./modules/receipts/receipts.service');
const intake = require('./modules/intake/intake.service');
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
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const limited = (req, res, next) => next(new AppError(ErrorCodes.FORBIDDEN, 'محاولات كثيرة، حاول لاحقاً', 429));
  app.use('/api', rateLimit({ windowMs: 60000, limit: 600, handler: limited, standardHeaders: true, legacyHeaders: false }));
  const loginLimit = rateLimit({ windowMs: 15 * 60000, limit: 30, skipSuccessfulRequests: true, handler: limited, standardHeaders: true, legacyHeaders: false });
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

  // Auth
  app.post('/api/auth/login', loginLimit, validate('login'), wrap(async (req, res) => {
    res.json(await auth.login(req.body.username, req.body.password, req.requestId));
  }));
  app.get('/api/auth/me', authenticate, (req, res) => res.json({ user: req.user }));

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

  // Reception intake: doctor/department + management-priced service + discount snapshot.
  app.get('/api/doctors', authenticate, requirePermission('doctor:read'), wrap(async (req, res) => {
    const { rows } = await getPool().query(
      `SELECT id, full_name AS "fullName" FROM users
       WHERE is_active=true AND branch_id=$1 AND roles @> ARRAY['doctor']::text[]
       ORDER BY full_name`, [req.user.branchId || 1]);
    res.json(rows);
  }));
  app.post('/api/intake', authenticate, requirePermission('visit:create'),
    requirePermission('invoice:create'), idempotent, validate('intake'), wrap(async (req, res) => {
      res.status(201).json(await intake.createIntake(req.body, req.user));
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

  // Management-owned service catalogue and discount policies
  app.get('/api/services', authenticate, requirePermission('service:read'), wrap(async (req, res) => {
    res.json(await catalog.listServices({ department: req.query.department }, req.user));
  }));
  app.post('/api/services', authenticate, requirePermission('service:manage'), validate('service'), wrap(async (req, res) => {
    res.status(201).json(await catalog.createService(req.body, req.user));
  }));
  app.patch('/api/services/:id', authenticate, requirePermission('service:manage'), intParam, validate('serviceUpdate'), wrap(async (req, res) => {
    res.json(await catalog.updateService(req.params.id, req.body, req.user));
  }));
  app.get('/api/discount-policies', authenticate, requirePermission('discount:read'), wrap(async (req, res) => {
    res.json(await catalog.listDiscountPolicies(req.user));
  }));
  app.post('/api/discount-policies', authenticate, requirePermission('discount:manage'), validate('discountPolicy'), wrap(async (req, res) => {
    res.status(201).json(await catalog.createDiscountPolicy(req.body, req.user));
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

  // Receipt cancellation is a two-step workflow: reception requests, Treasury decides.
  app.post('/api/receipts/:id/cancellation-request', authenticate,
    requirePermission('receipt:cancel:request'), intParam, idempotent,
    validate('receiptCancellationRequest'), wrap(async (req, res) => {
      res.status(201).json(await receipts.requestCancellation(req.params.id, req.body.reason, req.user));
    }));
  app.get('/api/receipt-cancellation-requests', authenticate,
    requirePermission('receipt:cancel:approve'), wrap(async (req, res) => {
      res.json(await receipts.listCancellationRequests({ status: req.query.status || 'pending', limit: req.query.limit }, req.user));
    }));
  app.post('/api/receipt-cancellation-requests/:id/decision', authenticate,
    requirePermission('receipt:cancel:approve'), intParam, idempotent,
    validate('receiptCancellationDecision'), wrap(async (req, res) => {
      res.json(await receipts.decideCancellation(req.params.id, req.body.decision, req.body.reason, req.user));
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

  app.get('/api/audit', authenticate, requirePermission('audit:read'), wrap(async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const before = parseInt(req.query.before, 10) || null;
    const { rows } = await getPool().query(
      'SELECT * FROM audit_log WHERE ($1::bigint IS NULL OR id < $1) ORDER BY id DESC LIMIT $2', [before, limit]);
    res.json(rows);
  }));

  // Web screens
  app.use(express.static(path.join(__dirname, '../../web')));
  app.get('/', (req, res) => res.redirect('/screens/login/'));

  app.use('/api', (req, res, next) => next(new AppError(ErrorCodes.NOT_FOUND, 'Route not found', 404)));
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
