/**
 * Accounting, HR, Organization & Approvals routes
 */
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const ledger = require('../modules/ledger/ledger.service');
const hr = require('../modules/hr/hr.service');
const employeeFiles = require('../modules/hr/employee-files.service');
const leaves = require('../modules/hr/leaves.service');
const organization = require('../modules/organization/organization.service');
const approvals = require('../modules/approvals/approval.service');
const { intParam, employeeParam, ifMatch, wrap, limitOf, ok } = require('./helpers');

function registerAdminRoutes(r) {
  // ---------- Accounting ----------
  r.get('/ledger/accounts', authenticate, requirePermission('accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.listAccounts(req.user));
  }));
  r.post('/ledger/entries', authenticate, requirePermission('accounting:manage'), validate('journalEntry'), wrap(async (req, res) => {
    res.status(201).json(await ledger.postEntry(req.body, req.user));
  }));
  r.get('/ledger/trial-balance', authenticate, requirePermission('report:financial'), wrap(async (req, res) => {
    res.json(await ledger.trialBalance(req.query, req.user));
  }));
  r.get('/ledger/income-statement', authenticate, requirePermission('report:financial'), wrap(async (req, res) => {
    res.json(await ledger.incomeStatement(req.query, req.user));
  }));

  // ---------- HR ----------
  r.get('/hr/employees', authenticate, requirePermission('employee:read'), wrap(async (req, res) => {
    res.json(await hr.listEmployees(req.query, req.user));
  }));
  r.post('/hr/employees', authenticate, requirePermission('employee:manage'), validate('employee'), wrap(async (req, res) => {
    res.status(201).json(await hr.createEmployee(req.body, req.user));
  }));
  r.get('/hr/employees/:id', authenticate, requirePermission('employee:read'), intParam, wrap(async (req, res) => {
    res.json(await hr.getEmployee(req.params.id, req.user));
  }));
  r.patch('/hr/employees/:id', authenticate, requirePermission('employee:manage'), intParam, validate('employeeUpdate'), wrap(async (req, res) => {
    res.json(await hr.updateEmployee(req.params.id, req.body, req.user));
  }));
  r.get('/hr/leaves', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await leaves.list(req.query, req.user));
  }));
  r.post('/hr/leaves', authenticate, requirePermission('hr:manage'), validate('leave'), wrap(async (req, res) => {
    res.status(201).json(await leaves.create(req.body, req.user));
  }));

  // ---------- Organization ----------
  r.get('/organization/departments', authenticate, requirePermission('department:manage'), wrap(async (req, res) => {
    res.json(await organization.listDepartments(req.user));
  }));
  r.post('/organization/assignments', authenticate, requirePermission('permission:manage'), validate('assignment'), wrap(async (req, res) => {
    res.status(201).json(await organization.createAssignment(req.body, req.user));
  }));

  // ---------- Approvals ----------
  r.post('/approvals', authenticate, requirePermission('approval:request'), validate('approvalRequest'), wrap(async (req, res) => {
    res.status(201).json(await approvals.create(req.body, req.user));
  }));
  r.get('/approvals', authenticate, requireAnyPermission('approval:act', 'approval:request'), wrap(async (req, res) => {
    res.json(await approvals.list(req.query, req.user));
  }));
  r.post('/approvals/:id/act', authenticate, requirePermission('approval:act'), intParam, validate('approvalAct'), wrap(async (req, res) => {
    res.json(await approvals.act(req.params.id, req.body, req.user));
  }));
}

module.exports = { registerAdminRoutes };
