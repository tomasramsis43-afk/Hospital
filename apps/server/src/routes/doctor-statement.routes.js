/**
 * Doctor account statement routes (كشف حساب الطبيب)
 * Reading needs doctor_statement:read; setup of shares and manual entries needs doctor_statement:manage.
 * Payouts are NOT here: they go through POST /cashbox/expenses with doctorEmployeeId (accountant approves).
 */
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const doctorStatement = require('../modules/doctor-statement/doctor-statement.service');
const { employeeParam, intParam, wrap } = require('./helpers');

function registerDoctorStatementRoutes(r) {
  r.get('/doctor-statement/doctors', authenticate, requirePermission('doctor_statement:read'), wrap(async (req, res) => {
    res.json(await doctorStatement.listDoctors(req.user));
  }));
  r.get('/doctor-statement/doctors/:employeeId', authenticate, requirePermission('doctor_statement:read'), employeeParam, wrap(async (req, res) => {
    res.json(await doctorStatement.getStatement({ employeeId: req.params.employeeId, from: req.query.from, to: req.query.to }, req.user));
  }));
  r.get('/doctor-statement/doctors/:employeeId/shares', authenticate, requirePermission('doctor_statement:read'), employeeParam, wrap(async (req, res) => {
    res.json(await doctorStatement.getShares(req.params.employeeId, req.user));
  }));
  r.put('/doctor-statement/doctors/:employeeId/shares', authenticate, requirePermission('doctor_statement:manage'), employeeParam, idempotent, validate('doctorShares'), wrap(async (req, res) => {
    res.json(await doctorStatement.saveShares(req.params.employeeId, req.body, req.user));
  }));
  r.post('/doctor-statement/doctors/:employeeId/adjustments', authenticate, requirePermission('doctor_statement:manage'), employeeParam, idempotent, validate('doctorAdjustment'), wrap(async (req, res) => {
    res.status(201).json(await doctorStatement.addAdjustment(req.params.employeeId, req.body, req.user));
  }));
  // Whoever sets the shares (finance, or the price settings) can bring old invoices in line with them
  r.post('/doctor-statement/recalculate', authenticate, requireAnyPermission('doctor_statement:manage', 'settings:prices'), wrap(async (req, res) => {
    const b = req.body || {};
    res.json(await doctorStatement.recalculate({ from: b.from, to: b.to, apply: b.apply === true }, req.user));
  }));
  // A service the patient paid for and never received: the finance director takes the doctor's share back to the hospital
  r.post('/doctor-statement/entries/:id/cancel-share', authenticate, requirePermission('doctor_statement:cancel_share'), intParam, idempotent, wrap(async (req, res) => {
    res.json(await doctorStatement.cancelShare(Number(req.params.id), req.user));
  }));
  r.post('/doctor-statement/lines/:id/restore-share', authenticate, requirePermission('doctor_statement:cancel_share'), intParam, idempotent, wrap(async (req, res) => {
    res.json(await doctorStatement.restoreShare(Number(req.params.id), req.user));
  }));
  r.post('/doctor-statement/doctors/:employeeId/opening-balance', authenticate, requirePermission('doctor_statement:manage'), employeeParam, idempotent, validate('doctorOpening'), wrap(async (req, res) => {
    res.status(201).json(await doctorStatement.setOpeningBalance(req.params.employeeId, req.body, req.user));
  }));
}

module.exports = { registerDoctorStatementRoutes };
