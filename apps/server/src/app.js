/**
 * Express app - HTTP layer for the Hospital System
 * Auth (JWT) + RBAC + Patients + Visits/Queue, static screens, health checks
 */
const path = require('path');
const express = require('express');
const { AppError, ErrorCodes } = require('./core/errors/AppError');
const { isDatabaseMock, getPool } = require('./core/db/pool');
const { requestIdMiddleware } = require('./middleware/requestId');
const { errorHandler } = require('./middleware/errorHandler');
const { authenticate } = require('./middleware/authenticate');
const { requirePermission } = require('./middleware/rbac');
const auth = require('./modules/auth/auth.service');
const patients = require('./modules/patients/patients.service');
const visits = require('./modules/visits/visits.service');

function wrap(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

// Simple login throttle: 10 failed attempts / 15 min per ip+username
const attempts = new Map();
function loginThrottle(req, res, next) {
  const key = `${req.ip}|${String((req.body && req.body.username) || '').toLowerCase()}`;
  const now = Date.now();
  const rec = attempts.get(key);
  if (rec && rec.resetAt > now && rec.count >= 10) {
    return next(new AppError(ErrorCodes.FORBIDDEN, 'محاولات كثيرة، حاول لاحقاً', 429));
  }
  res.on('finish', () => {
    if (res.statusCode === 401) {
      const r = attempts.get(key);
      if (!r || r.resetAt <= Date.now()) attempts.set(key, { count: 1, resetAt: Date.now() + 15 * 60 * 1000 });
      else r.count += 1;
    } else if (res.statusCode === 200) attempts.delete(key);
  });
  next();
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.path.startsWith('/api')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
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
  app.post('/api/auth/login', loginThrottle, wrap(async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اسم المستخدم وكلمة المرور مطلوبان', 400);
    }
    res.json(await auth.login(username, password));
  }));
  app.get('/api/auth/me', authenticate, (req, res) => res.json({ user: req.user }));

  // Users (admin)
  app.post('/api/users', authenticate, requirePermission('user:manage'), wrap(async (req, res) => {
    res.status(201).json(await auth.createUser(req.body || {}));
  }));

  // Patients
  app.post('/api/patients', authenticate, requirePermission('patient:create'), wrap(async (req, res) => {
    res.status(201).json(await patients.registerPatient(req.body || {}, req.user));
  }));
  app.get('/api/patients', authenticate, requirePermission('patient:read'), wrap(async (req, res) => {
    const { q, mrn, phone, limit } = req.query;
    res.json(await patients.findPatients({ q, mrn, phone, limit }));
  }));
  app.get('/api/patients/:id', authenticate, requirePermission('patient:read'), wrap(async (req, res) => {
    res.json(await patients.getPatientById(req.params.id));
  }));

  // Visits & queue
  app.post('/api/visits', authenticate, requirePermission('visit:create'), wrap(async (req, res) => {
    res.status(201).json(await visits.openVisit(req.body || {}, req.user));
  }));
  app.get('/api/visits/open', authenticate, requirePermission('visit:read'), wrap(async (req, res) => {
    const { specialty, limit } = req.query;
    res.json(await visits.listOpenVisits({ branchId: req.user.branchId, specialty, limit }));
  }));
  app.post('/api/visits/queue/call-next', authenticate, requirePermission('queue:manage'), wrap(async (req, res) => {
    const { specialty } = req.body || {};
    if (!specialty) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'التخصص مطلوب', 400);
    res.json(await visits.callNext(specialty, req.user));
  }));
  app.get('/api/visits/:id', authenticate, requirePermission('visit:read'), wrap(async (req, res) => {
    res.json(await visits.getVisitById(req.params.id));
  }));

  // Web screens
  app.use(express.static(path.join(__dirname, '../../web')));
  app.get('/', (req, res) => res.redirect('/screens/login/'));

  app.use('/api', (req, res, next) => next(new AppError(ErrorCodes.NOT_FOUND, 'Route not found', 404)));
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
