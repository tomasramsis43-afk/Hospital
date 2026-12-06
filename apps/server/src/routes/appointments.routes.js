/**
 * Appointments & Clinic Schedules routes
 */
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const appointments = require('../modules/appointments/appointments.service');
const clinicSchedules = require('../modules/clinics/schedules.service');
const { intParam, employeeParam, ifMatch, wrap, limitOf, ok } = require('./helpers');

function registerAppointmentsRoutes(r) {
  // ---------- Appointments ----------
  r.post('/appointments', authenticate, requirePermission('appointment:create'), validate('appointment'), wrap(async (req, res) => {
    res.status(201).json(await appointments.create(req.body, req.user));
  }));
  r.get('/appointments', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    res.json(await appointments.list(req.query, req.user));
  }));
  r.post('/appointments/:id/arrive', authenticate, requirePermission('appointment:manage'), intParam, wrap(async (req, res) => {
    res.json(await appointments.markArrived(req.params.id, req.user));
  }));
  r.post('/appointments/:id/cancel', authenticate, requirePermission('appointment:manage'), intParam, validate('appointmentCancel'), wrap(async (req, res) => {
    res.json(await appointments.cancel(req.params.id, req.body, req.user));
  }));
  r.get('/appointments/:id', authenticate, requirePermission('appointment:read'), intParam, wrap(async (req, res) => {
    res.json(await appointments.getById(req.params.id, req.user));
  }));

  // Online booking (public-ish)
  const bookingLimit = rateLimit({ windowMs: 15 * 60000, limit: 40, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false });
  r.post('/appointments/online', bookingLimit, validate('onlineBooking'), wrap(async (req, res) => {
    res.status(201).json(await appointments.createOnline(req.body));
  }));
  r.get('/appointments/online', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    res.json(await appointments.listOnline(req.query, req.user));
  }));
  r.post('/appointments/online/:id/decide', authenticate, requirePermission('appointment:manage'), intParam, wrap(async (req, res) => {
    res.json(await appointments.decideOnline(req.params.id, req.body, req.user));
  }));
}

module.exports = { registerAppointmentsRoutes };
