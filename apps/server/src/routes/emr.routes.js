/**
 * EMR, Lab & Radiology routes
 */
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const emr = require('../modules/emr/emr.service');
const breakGlass = require('../modules/emr/break-glass.service');
const orders = require('../modules/emr/orders.service');
const lab = require('../modules/lab/lab.service');
const radiology = require('../modules/radiology/radiology.service');
const { intParam, employeeParam, ifMatch, wrap, limitOf, ok } = require('./helpers');

function registerEmrRoutes(r) {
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
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نوع قائمة العمل غير صحيح', 400);
    }
    res.json(await orders.worklist(type, req.query, req.user));
  }));

  // ---------- Laboratory ----------
  r.get('/lab/samples', authenticate, requirePermission('lab:result'), wrap(async (req, res) => {
    res.json(await lab.listSamples(req.query, req.user));
  }));
  r.post('/lab/samples', authenticate, requirePermission('lab:result'), validate('labSample'), wrap(async (req, res) => {
    res.status(201).json(await lab.createSample(req.body, req.user));
  }));
  r.post('/lab/results', authenticate, requirePermission('lab:result'), validate('labResult'), wrap(async (req, res) => {
    res.status(201).json(await lab.submitResult(req.body, req.user));
  }));
  r.post('/lab/results/:id/approve', authenticate, requirePermission('lab:result'), intParam, wrap(async (req, res) => {
    res.json(await lab.approveResult(req.params.id, req.user));
  }));

  // ---------- Radiology ----------
  r.get('/radiology/worklist', authenticate, requirePermission('radiology:report'), wrap(async (req, res) => {
    res.json(await radiology.worklist(req.query, req.user));
  }));
  r.post('/radiology/reports', authenticate, requirePermission('radiology:report'), validate('radiologyReport'), wrap(async (req, res) => {
    res.status(201).json(await radiology.createReport(req.body, req.user));
  }));
  r.post('/radiology/reports/:id/finalize', authenticate, requirePermission('radiology:report'), intParam, wrap(async (req, res) => {
    res.json(await radiology.finalizeReport(req.params.id, req.user));
  }));
}

module.exports = { registerEmrRoutes };
