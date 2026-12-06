/**
 * Contracts & Master Edit routes
 */
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const contracts = require('../modules/contracts/contracts.service');
const masterEdit = require('../modules/master/master-edit');
const { intParam, employeeParam, ifMatch, wrap, limitOf, ok } = require('./helpers');

function registerContractsRoutes(r) {
  // ---------- Contracts & Insurance (Phase 9) ----------
  r.get('/contracts', authenticate, requirePermission('contracts:read'), wrap(async (req, res) => {
    res.json(await contracts.list(req.query, req.user));
  }));
  r.post('/contracts', authenticate, requirePermission('contracts:manage'), validate('contractCreate'), wrap(async (req, res) => {
    res.status(201).json(await contracts.create(req.body, req.user));
  }));
  r.post('/contracts/link-patient', authenticate, requirePermission('contracts:manage'), validate('contractLinkPatient'), wrap(async (req, res) => {
    res.json(await contracts.linkPatient(req.body, req.user));
  }));
  r.get('/patients/:id/contract', authenticate, requireAnyPermission('contracts:read', 'patient:read', 'invoice:create'), intParam, wrap(async (req, res) => {
    res.json(await contracts.getPatientContract(req.params.id, req.user));
  }));

  // ---------- Edit any master record (whitelisted fields, audited) ----------
  r.patch('/master/:entity/:id', authenticate, requirePermission('settings:prices'), intParam, validate('masterEdit'), wrap(async (req, res) => {
    res.json(await masterEdit.edit(req.params.entity, req.params.id, req.body, req.user, ifMatch(req)));
  }));
}

module.exports = { registerContractsRoutes };
