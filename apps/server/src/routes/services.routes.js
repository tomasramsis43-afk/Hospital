/**
 * Services & Settings routes
 */
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const serviceCatalog = require('../modules/services/services.service');
const clinicsCatalog = require('../modules/clinics/clinics.service');
const { intParam, employeeParam, ifMatch, wrap, limitOf, ok } = require('./helpers');

function registerServicesRoutes(r) {
  // ---------- Services & settings ----------
  r.get('/services', authenticate, requireAnyPermission('invoice:create', 'settings:prices'), wrap(async (req, res) => {
    res.json(await serviceCatalog.list(req.query, req.user));
  }));
  r.post('/services', authenticate, requirePermission('settings:prices'), validate('service'), wrap(async (req, res) => {
    res.status(201).json(await serviceCatalog.create(req.body, req.user));
  }));
  r.patch('/services/:id', authenticate, requirePermission('settings:prices'), intParam, validate('serviceUpdate'), wrap(async (req, res) => {
    res.json(await serviceCatalog.update(req.params.id, req.body, req.user));
  }));
  r.get('/clinics', authenticate, wrap(async (req, res) => {
    res.json(await clinicsCatalog.list(req.user));
  }));
  r.post('/clinics', authenticate, requirePermission('settings:prices'), validate('clinic'), wrap(async (req, res) => {
    res.status(201).json(await clinicsCatalog.create(req.body, req.user));
  }));
}

module.exports = { registerServicesRoutes };
