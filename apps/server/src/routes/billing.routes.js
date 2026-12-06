/**
 * Billing, Invoices, Cashier & Shifts routes
 */
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const billing = require('../modules/billing/billing.service');
const cashier = require('../modules/cashier/cashier.service');
const waitingReceipt = require('../modules/billing/waiting-receipt.service');
const clinicSchedules = require('../modules/clinics/schedules.service');
const { intParam, employeeParam, ifMatch, wrap, limitOf, ok } = require('./helpers');

function registerBillingRoutes(r) {
  // ---------- Invoices and payments ----------
  r.post('/invoices', authenticate, requirePermission('invoice:create'), idempotent, validate('invoice'), wrap(async (req, res) => {
    res.status(201).json(await billing.createInvoice(req.body, req.user));
  }));
  r.get('/invoices', authenticate, requirePermission('invoice:read'), wrap(async (req, res) => {
    res.json(await billing.listInvoices(req.query, req.user));
  }));
  r.get('/invoices/:id', authenticate, requirePermission('invoice:read'), intParam, wrap(async (req, res) => {
    res.json(await billing.getInvoice(req.params.id, req.user));
  }));
  r.post('/invoices/:id/send', authenticate, requirePermission('invoice:create'), intParam, wrap(async (req, res) => {
    res.json(await billing.sendToCashier(req.params.id, req.user));
  }));
  r.post('/invoices/:id/approve', authenticate, requirePermission('invoice:approve'), intParam, wrap(async (req, res) => {
    res.json(await billing.approve(req.params.id, req.body, req.user));
  }));
  r.post('/invoices/:id/return', authenticate, requirePermission('invoice:approve'), intParam, wrap(async (req, res) => {
    res.json(await billing.returnToReception(req.params.id, req.body, req.user));
  }));
  r.post('/invoices/:id/pay', authenticate, requirePermission('invoice:pay'), intParam, idempotent, validate('payment'), wrap(async (req, res) => {
    res.json(await billing.pay(req.params.id, req.body, req.user));
  }));
  r.post('/invoices/:id/cancel-request', authenticate, requirePermission('invoice:cancel_request'), intParam, wrap(async (req, res) => {
    res.json(await billing.requestCancel(req.params.id, req.body, req.user));
  }));
  r.post('/invoices/:id/cancel-decide', authenticate, requirePermission('invoice:cancel_decide'), intParam, wrap(async (req, res) => {
    res.json(await billing.decideCancel(req.params.id, req.body, req.user));
  }));
  r.post('/invoices/:id/refund', authenticate, requirePermission('invoice:refund'), intParam, wrap(async (req, res) => {
    res.json(await billing.refund(req.params.id, req.body, req.user));
  }));

  // Shifts
  r.post('/shifts/open', authenticate, requirePermission('shift:open'), wrap(async (req, res) => {
    res.status(201).json(await cashier.openShift(req.body, req.user));
  }));
  r.post('/shifts/close', authenticate, requirePermission('shift:close'), wrap(async (req, res) => {
    res.json(await cashier.closeShift(req.body, req.user));
  }));
  r.get('/shifts/current', authenticate, requireAnyPermission('shift:open', 'invoice:pay'), wrap(async (req, res) => {
    res.json(await cashier.currentShift(req.user));
  }));

  // Clinic schedules
  r.get('/clinic-schedules', authenticate, requireAnyPermission('schedule:manage', 'appointment:read'), wrap(async (req, res) => {
    res.json(await clinicSchedules.list(req.query, req.user));
  }));
  r.post('/clinic-schedules', authenticate, requirePermission('schedule:manage'), validate('clinicSchedule'), wrap(async (req, res) => {
    res.status(201).json(await clinicSchedules.upsert(req.body, req.user));
  }));
  r.post('/clinic-schedules/override', authenticate, requirePermission('schedule:override'), validate('scheduleOverride'), wrap(async (req, res) => {
    res.json(await clinicSchedules.override(req.body, req.user));
  }));

  // Waiting receipt
  r.get('/waiting-receipts', authenticate, requirePermission('invoice:read'), wrap(async (req, res) => {
    res.json(await waitingReceipt.list(req.query, req.user));
  }));
}

module.exports = { registerBillingRoutes };
