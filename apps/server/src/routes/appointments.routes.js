/**
 * Appointments routes
 */
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const appointments = require('../modules/appointments/appointments.service');
const { intParam, wrap, limited } = require('./helpers');

function registerAppointmentsRoutes(r) {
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
}

module.exports = { registerAppointmentsRoutes };
