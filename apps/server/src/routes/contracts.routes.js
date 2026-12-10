/**
 * Contracts, insurance & master-record edit routes
 */
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const contracts = require('../modules/contracts/contracts.service');
const masterEdit = require('../modules/master/master-edit');
const { intParam, wrap } = require('./helpers');

function registerContractsRoutes(r) {
  // ---------- Contracts & Insurance (Phase 9) ----------
  r.get('/contracts', authenticate, requireAnyPermission('contracts:read', 'contracts:link'), wrap(async (req, res) => {
    res.json(await contracts.listContracts(req.user));
  }));
  r.post('/contracts', authenticate, requirePermission('contracts:manage'), validate('contractCreate'), wrap(async (req, res) => {
    res.status(201).json(await contracts.createContract(req.body, req.user));
  }));
  r.post('/contracts/link-patient', authenticate, requireAnyPermission('contracts:manage', 'contracts:link'), validate('contractLinkPatient'), wrap(async (req, res) => {
    res.json(await contracts.linkPatientToContract(req.body.patientId, req.body.contractId, req.body.membershipNumber, req.user));
  }));
  r.post('/contracts/:id/prices', authenticate, requirePermission('contracts:manage'), intParam, wrap(async (req, res) => {
    res.status(201).json(await contracts.setServicePrice(Number(req.params.id), Number(req.body.serviceId), req.body.price, req.user));
  }));
  // Company % / hospital % per department; departments left out use the contract's own rates
  r.put('/contracts/:id/category-rates', authenticate, requirePermission('contracts:manage'), intParam, wrap(async (req, res) => {
    res.json(await contracts.setCategoryRates(Number(req.params.id), req.body?.rates, req.user));
  }));
  // Statement for the contracted party: every patient billed under the contract in a period, line by line
  r.get('/contracts/:id/statement', authenticate, requirePermission('contracts:read'), intParam, wrap(async (req, res) => {
    res.json(await contracts.getContractStatement(Number(req.params.id), { from: req.query.from, to: req.query.to }, req.user));
  }));
  r.get('/contracts/:id/prices', authenticate, requireAnyPermission('contracts:read', 'contracts:link'), intParam, wrap(async (req, res) => {
    res.json(await contracts.listServicePrices(Number(req.params.id), req.user));
  }));
  r.post('/contracts/:id/claims', authenticate, requirePermission('contracts:manage'), intParam, wrap(async (req, res) => {
    res.status(201).json(await contracts.generateMonthlyClaim(Number(req.params.id), req.body.year, req.body.month, req.user));
  }));
  r.get('/contracts/claims', authenticate, requirePermission('contracts:read'), wrap(async (req, res) => {
    res.json(await contracts.listClaims(req.user));
  }));
  r.post('/contracts/claims/:id/status', authenticate, requirePermission('contracts:manage'), intParam, validate('claimStatus'), wrap(async (req, res) => {
    res.json(await contracts.updateClaimStatus(req.params.id, req.body.status, req.user,
      { receivedAmount: req.body.receivedAmount, reason: req.body.reason }));
  }));

  // ---------- Edit any master record (whitelisted fields, audited) ----------
  [
    ['services', 'services', 'settings:prices'],
    ['pharmacy/suppliers', 'suppliers', 'inventory:manage'],
    ['inventory/items', 'inventoryItems', 'inventory:manage'],
    ['equipment', 'equipment', 'inventory:manage'],
    ['contracts', 'contracts', 'contracts:manage']
  ].forEach(([path, key, perm]) => {
    r.patch(`/${path}/:id`, authenticate, requirePermission(perm), intParam, wrap(async (req, res) => {
      res.json(await masterEdit.updateEntity(key, req.params.id, req.body || {}, req.user));
    }));
  });
  [
    ['organization/departments', 'departments', requireAnyPermission('user:manage', 'hr:manage', 'department:manage')],
    ['quality/indicators', 'qualityIndicators', requirePermission('quality:record')],
    ['quality/incidents', 'qualityIncidents', requirePermission('quality:record')],
    ['blood/units', 'bloodUnits', requirePermission('blood:manage')],
    ['radiology/reports', 'radiologyReports', requirePermission('radiology:report')],
    ['emr/notes', 'emrNotes', requirePermission('emr:write')],
    ['admissions', 'admissions', requirePermission('admission:create')]
  ].forEach(([path, key, guard]) => {
    r.patch(`/${path}/:id`, authenticate, guard, intParam, wrap(async (req, res) => {
      res.json(await masterEdit.updateEntity(key, req.params.id, req.body || {}, req.user));
    }));
  });
}

module.exports = { registerContractsRoutes };
