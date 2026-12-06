/**
 * Inpatient, Surgery, CSSD & Emergency routes
 */
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const inpatient = require('../modules/inpatient/inpatient.service');
const emergency = require('../modules/emergency/emergency.service');
const charges = require('../modules/charges/charges.service');
const surgery = require('../modules/surgery/surgery.service');
const cssd = require('../modules/cssd/cssd.service');
const { intParam, employeeParam, ifMatch, wrap, limitOf, ok } = require('./helpers');

function registerClinicalRoutes(r) {
  // ---------- Inpatient: beds, admissions, nursing ----------
  r.get('/beds', authenticate, requirePermission('bed:read'), wrap(async (req, res) => {
    res.json(await inpatient.listBeds(req.query, req.user));
  }));
  r.post('/admissions', authenticate, requirePermission('admission:create'), validate('admission'), wrap(async (req, res) => {
    res.status(201).json(await inpatient.admit(req.body, req.user));
  }));
  r.get('/admissions', authenticate, requirePermission('admission:read'), wrap(async (req, res) => {
    res.json(await inpatient.listAdmissions(req.query, req.user));
  }));
  r.post('/admissions/:id/discharge', authenticate, requirePermission('admission:discharge'), intParam, wrap(async (req, res) => {
    res.json(await inpatient.discharge(req.params.id, req.body, req.user));
  }));
  r.post('/nursing/notes', authenticate, requirePermission('nursing:write'), validate('nursingNote'), wrap(async (req, res) => {
    res.status(201).json(await inpatient.addNursingNote(req.body, req.user));
  }));
  r.get('/admissions/:id/nursing', authenticate, requirePermission('nursing:read'), intParam, wrap(async (req, res) => {
    res.json(await inpatient.getNursingNotes(req.params.id, req.user));
  }));

  // ---------- Operating rooms & CSSD ----------
  r.get('/surgeries', authenticate, requirePermission('surgery:read'), wrap(async (req, res) => {
    res.json(await surgery.list(req.query, req.user));
  }));
  r.post('/surgeries', authenticate, requirePermission('surgery:schedule'), validate('surgery'), wrap(async (req, res) => {
    res.status(201).json(await surgery.schedule(req.body, req.user));
  }));
  r.get('/surgeries/:id', authenticate, requirePermission('surgery:read'), intParam, wrap(async (req, res) => {
    res.json(await surgery.getById(req.params.id, req.user));
  }));
  r.post('/surgeries/:id/checklist', authenticate, requirePermission('surgery:checklist'), intParam, validate('surgeryChecklist'), wrap(async (req, res) => {
    res.json(await surgery.checklist(req.params.id, req.body, req.user));
  }));
  r.post('/surgeries/:id/trays', authenticate, requirePermission('surgery:checklist'), intParam, validate('surgeryTray'), wrap(async (req, res) => {
    res.json(await surgery.assignTray(req.params.id, req.body, req.user));
  }));
  r.post('/surgeries/:id/start', authenticate, requirePermission('surgery:manage'), intParam, wrap(async (req, res) => {
    res.json(await surgery.start(req.params.id, req.user));
  }));
  r.post('/surgeries/:id/complete', authenticate, requirePermission('surgery:manage'), intParam, wrap(async (req, res) => {
    res.json(await surgery.complete(req.params.id, req.user));
  }));
  r.post('/surgeries/:id/cancel', authenticate, requirePermission('surgery:schedule'), intParam, validate('surgeryCancel'), wrap(async (req, res) => {
    res.json(await surgery.cancel(req.params.id, req.body, req.user));
  }));
  r.get('/cssd/trays', authenticate, requirePermission('cssd:read'), wrap(async (req, res) => {
    res.json(await cssd.listTrays(req.query, req.user));
  }));
  r.post('/cssd/trays', authenticate, requirePermission('cssd:sterilize'), validate('tray'), wrap(async (req, res) => {
    res.status(201).json(await cssd.createTray(req.body, req.user));
  }));
  r.post('/cssd/trays/:id/cycles', authenticate, requirePermission('cssd:sterilize'), intParam, validate('sterilization'), wrap(async (req, res) => {
    res.json(await cssd.addCycle(req.params.id, req.body, req.user));
  }));

  // ---------- Emergency ----------
  r.post('/er/tickets', authenticate, requirePermission('er:create'), validate('erTicket'), wrap(async (req, res) => {
    res.status(201).json(await emergency.createTicket(req.body, req.user));
  }));
  r.get('/er/tickets', authenticate, requirePermission('er:read'), wrap(async (req, res) => {
    res.json(await emergency.listTickets(req.query, req.user));
  }));
  r.get('/er/tickets/:id', authenticate, requirePermission('er:read'), intParam, wrap(async (req, res) => {
    res.json(await emergency.getTicket(req.params.id, req.user));
  }));
  r.patch('/er/tickets/:id', authenticate, requirePermission('er:create'), intParam, validate('erTicketUpdate'), wrap(async (req, res) => {
    res.json(await emergency.updateTicket(req.params.id, req.body, req.user));
  }));
  r.post('/er/tickets/:id/triage', authenticate, requirePermission('er:triage'), intParam, validate('erTriage'), wrap(async (req, res) => {
    res.json(await emergency.triage(req.params.id, req.body, req.user));
  }));
  r.get('/er/tickets/:id/charges', authenticate, requirePermission('er:read'), intParam, wrap(async (req, res) => {
    res.json(await charges.listForEr(req.params.id, req.user));
  }));
  r.post('/er/tickets/:id/charges', authenticate, requirePermission('er:create'), intParam, validate('charge'), wrap(async (req, res) => {
    res.status(201).json(await charges.addErCharge(req.params.id, req.body, req.user));
  }));
  r.post('/er/tickets/:id/payment-request', authenticate, requirePermission('er:create'), intParam, wrap(async (req, res) => {
    res.status(201).json(await charges.requestPayment({ erTicketId: Number(req.params.id) }, req.user));
  }));
  r.post('/er/tickets/:id/start', authenticate, requirePermission('er:manage'), intParam, validate('erStart'), wrap(async (req, res) => {
    res.json(await emergency.startTreatment(req.params.id, req.body.doctorId, req.user));
  }));
  r.post('/er/tickets/:id/close', authenticate, requirePermission('er:manage'), intParam, validate('erClose'), wrap(async (req, res) => {
    res.json(await emergency.closeTicket(req.params.id, req.body, req.user));
  }));
}

module.exports = { registerClinicalRoutes };
