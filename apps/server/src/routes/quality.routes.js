/**
 * Quality, Blood Bank, Equipment, Audit & Reports routes
 */
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const quality = require('../modules/quality/quality.service');
const bloodBank = require('../modules/blood-bank/blood-bank.service');
const equipment = require('../modules/equipment/equipment.service');
const reports = require('../modules/reports/reports.service');
const breakGlass = require('../modules/emr/break-glass.service');
const emr = require('../modules/emr/emr.service');
const { intParam, employeeParam, ifMatch, wrap, limitOf, ok } = require('./helpers');

function registerQualityRoutes(r) {
  // ---------- Quality & Accreditation (Phase 10) ----------
  r.get('/quality/indicators', authenticate, requirePermission('quality:read'), wrap(async (req, res) => {
    res.json(await quality.listIndicators(req.query, req.user));
  }));
  r.post('/quality/indicators', authenticate, requirePermission('quality:record'), validate('qualityIndicator'), wrap(async (req, res) => {
    res.status(201).json(await quality.recordIndicator(req.body, req.user));
  }));
  r.get('/quality/incidents', authenticate, requirePermission('quality:read'), wrap(async (req, res) => {
    res.json(await quality.listIncidents(req.query, req.user));
  }));
  r.post('/quality/incidents', authenticate, requirePermission('quality:record'), validate('incident'), wrap(async (req, res) => {
    res.status(201).json(await quality.createIncident(req.body, req.user));
  }));

  // Blood bank
  r.get('/blood/units', authenticate, requirePermission('blood:read'), wrap(async (req, res) => {
    res.json(await bloodBank.listUnits(req.query, req.user));
  }));
  r.post('/blood/units', authenticate, requirePermission('blood:manage'), validate('bloodUnit'), wrap(async (req, res) => {
    res.status(201).json(await bloodBank.createUnit(req.body, req.user));
  }));

  // Equipment
  r.get('/equipment', authenticate, requireAnyPermission('report:operational', 'inventory:read'), wrap(async (req, res) => {
    res.json(await equipment.list(req.query, req.user));
  }));

  // ---------- Audit ----------
  r.get('/audit', authenticate, requirePermission('audit:read'), wrap(async (req, res) => {
    res.json(await reports.auditLog(req.query, req.user));
  }));

  // ---------- Reports ----------
  r.get('/reports/financial', authenticate, requirePermission('report:financial'), wrap(async (req, res) => {
    res.json(await reports.financial(req.query, req.user));
  }));
  r.get('/reports/occupancy', authenticate, requirePermission('report:financial'), wrap(async (req, res) => {
    res.json(await reports.occupancy(req.query, req.user));
  }));
  r.post('/emr/attachments', authenticate, requirePermission('emr:write'), wrap(async (req, res) => {
    res.status(201).json(await emr.addAttachment(req.body, req.user));
  }));
  r.get('/patients/:id/attachments', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await emr.getAttachments(req.params.id, req.user));
  }));
  r.post('/emr/drug-interactions', authenticate, requireAnyPermission('emr:write', 'order:create'), wrap(async (req, res) => {
    res.json(await emr.checkDrugInteractions(req.body, req.user));
  }));
  r.post('/patients/:id/break-glass', authenticate, requireAnyPermission('emr:read', 'emr:write'), intParam, validate('breakGlass'), wrap(async (req, res) => {
    res.json(await breakGlass.request(req.params.id, req.body, req.user));
  }));
  r.get('/break-glass/events', authenticate, requirePermission('audit:read'), wrap(async (req, res) => {
    res.json(await breakGlass.listEvents(req.query, req.user));
  }));
  r.post('/break-glass/events/:id/review', authenticate, requirePermission('audit:read'), intParam, validate('breakGlassReview'), wrap(async (req, res) => {
    res.json(await breakGlass.review(req.params.id, req.body, req.user));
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
}

module.exports = { registerQualityRoutes };
