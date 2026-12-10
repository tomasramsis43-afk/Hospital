/**
 * Electronic prescriptions, safety checks, pharmacy dispensing and the bedside medication record.
 */
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const rx = require('../modules/prescriptions/prescriptions.service');
const { intParam, wrap } = require('./helpers');

function registerPrescriptionRoutes(r) {
  // Check a draft before saving: the prescriber sees every alert while still writing.
  r.post('/prescriptions/check', authenticate, requirePermission('rx:prescribe'), wrap(async (req, res) => {
    res.json(await rx.check(req.body || {}, req.user));
  }));
  r.get('/prescriptions/formulary', authenticate, requirePermission('rx:prescribe'), wrap(async (req, res) => {
    res.json(await rx.formulary(req.query.q, req.user));
  }));
  r.post('/prescriptions', authenticate, requirePermission('rx:prescribe'), wrap(async (req, res) => {
    res.status(201).json(await rx.createPrescription(req.body || {}, req.user));
  }));
  r.get('/prescriptions', authenticate, requireAnyPermission('rx:read', 'rx:prescribe', 'rx:dispense'), wrap(async (req, res) => {
    res.json(await rx.listPrescriptions(req.query, req.user));
  }));
  r.get('/prescriptions/mar', authenticate, requireAnyPermission('mar:administer', 'rx:read'), wrap(async (req, res) => {
    res.json(await rx.marChart(req.query, req.user));
  }));
  r.post('/prescriptions/mar', authenticate, requirePermission('mar:administer'), wrap(async (req, res) => {
    res.status(201).json(await rx.administer(req.body || {}, req.user));
  }));
  r.get('/prescriptions/:id', authenticate, requireAnyPermission('rx:read', 'rx:prescribe', 'rx:dispense'), intParam, wrap(async (req, res) => {
    res.json(await rx.getPrescription(req.params.id, req.user));
  }));
  r.post('/prescriptions/:id/cancel', authenticate, requirePermission('rx:prescribe'), intParam, wrap(async (req, res) => {
    res.json(await rx.cancelPrescription(req.params.id, req.body?.reason, req.user));
  }));
  r.post('/prescriptions/:id/dispense', authenticate, requirePermission('rx:dispense'), intParam, wrap(async (req, res) => {
    res.json(await rx.dispense(req.params.id, req.body || {}, req.user));
  }));
}

module.exports = { registerPrescriptionRoutes };
