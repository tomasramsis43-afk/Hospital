const express = require('express');
const svc = require('../modules/patients/patients.service');
const { authenticateRequest } = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const r = express.Router();
r.use(authenticateRequest);

r.post('/', requirePermission('patient:create'), async (req, res, next) => {
  try {
    res.status(201).json({ patient: await svc.registerPatient(req.body, req.user, { requestId: req.requestId }) });
  } catch (e) { next(e); }
});
r.get('/', requirePermission('patient:read'), async (req, res, next) => {
  try { res.json({ patients: await svc.findPatients(req.query, req.user) }); } catch (e) { next(e); }
});
r.get('/:id', requirePermission('patient:read'), async (req, res, next) => {
  try {
    res.json({ patient: await svc.getPatientById(req.params.id, req.user, { requestId: req.requestId }) });
  } catch (e) { next(e); }
});
module.exports = r;
