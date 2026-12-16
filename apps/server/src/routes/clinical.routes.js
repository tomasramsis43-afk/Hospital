/**
 * Inpatient, Surgery, CSSD & Emergency routes
 */
const { authenticate } = require('../middleware/authenticate');
const { requirePermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const inpatient = require('../modules/inpatient/inpatient.service');
const handover = require('../modules/inpatient/handover.service');
const emergency = require('../modules/emergency/emergency.service');
const charges = require('../modules/charges/charges.service');
const { canSeePrices } = require('../../../../packages/shared/roles');
// A payment request answers a nurse with the invoice number only, never its amounts.
const priced = (user, inv) => (canSeePrices(user?.roles) ? inv
  : { id: inv.id, invoiceNumber: inv.invoiceNumber, status: inv.status });
const surgery = require('../modules/surgery/surgery.service');
const cssd = require('../modules/cssd/cssd.service');
const { intParam, wrap } = require('./helpers');

function registerClinicalRoutes(r) {
  // ---------- Inpatient: beds, admissions, nursing ----------
  r.get('/beds', authenticate, requirePermission('bed:read'), wrap(async (req, res) => {
    res.json(await inpatient.getBeds(req.query.ward, req.user));
  }));
  r.post('/beds/:id/status', authenticate, requirePermission('bed:manage'), intParam, validate('bedStatus'), wrap(async (req, res) => {
    res.json(await inpatient.setBedStatus(req.params.id, req.body.status, req.user));
  }));
  r.post('/beds', authenticate, requirePermission('bed:configure'), validate('bedCreate'), wrap(async (req, res) => {
    res.status(201).json(await inpatient.createBed(req.body, req.user));
  }));
  r.patch('/beds/:id', authenticate, requirePermission('bed:configure'), intParam, validate('bedUpdate'), wrap(async (req, res) => {
    res.json(await inpatient.updateBed(req.params.id, req.body, req.user));
  }));
  r.delete('/beds/:id', authenticate, requirePermission('bed:configure'), intParam, wrap(async (req, res) => {
    res.json(await inpatient.deleteBed(req.params.id, req.user));
  }));
  r.get('/admissions', authenticate, requirePermission('admission:read'), wrap(async (req, res) => {
    res.json(await inpatient.listAdmissions(req.user, req.query.status || 'active'));
  }));
  r.post('/admissions', authenticate, requirePermission('admission:create'), validate('admission'), wrap(async (req, res) => {
    res.status(201).json(await inpatient.admitPatient(req.body, req.user));
  }));
  r.get('/admissions/:id', authenticate, requirePermission('admission:read'), intParam, wrap(async (req, res) => {
    res.json(await inpatient.getAdmission(req.params.id, req.user));
  }));
  r.post('/admissions/:id/discharge', authenticate, requirePermission('admission:discharge'), intParam, validate('discharge'), wrap(async (req, res) => {
    const out = await inpatient.approveDischarge(req.params.id, req.user, req.body.reason, req.body.type);
    res.json(out && out.finalInvoice ? { ...out, finalInvoice: priced(req.user, out.finalInvoice) } : out);
  }));
  r.get('/admissions/:id/charges', authenticate, requirePermission('admission:read'), intParam, wrap(async (req, res) => {
    await charges.accrueDaily(req.params.id, req.user);
    res.json(await charges.listCharges({ admissionId: req.params.id }, req.user));
  }));
  r.post('/admissions/:id/charges', authenticate, requirePermission('nursing:write'), intParam, validate('charge'), wrap(async (req, res) => {
    res.status(201).json(await charges.addCharge({ admissionId: Number(req.params.id) }, req.body, req.user));
  }));
  r.post('/admissions/:id/final-invoice', authenticate, requirePermission('admission:discharge'), intParam, wrap(async (req, res) => {
    res.status(201).json(priced(req.user, await charges.requestPayment({ admissionId: Number(req.params.id) }, req.user)));
  }));
  r.post('/admissions/:id/notes', authenticate, requirePermission('nursing:write'), intParam, validate('nursingNote'), wrap(async (req, res) => {
    res.status(201).json(await inpatient.addNursingNote(req.params.id, req.body, req.user));
  }));
  r.get('/admissions/:id/notes', authenticate, requirePermission('nursing:read'), intParam, wrap(async (req, res) => {
    res.json(await inpatient.getNursingNotes(req.params.id, req.user));
  }));

  // ---------- Nursing shift handover ----------
  r.get('/handovers', authenticate, requirePermission('nursing:read'), wrap(async (req, res) => {
    res.json(await handover.listHandovers({ limit: req.query.limit }, req.user));
  }));
  r.post('/handovers', authenticate, requirePermission('nursing:write'), validate('handover'), wrap(async (req, res) => {
    res.status(201).json(await handover.createHandover(req.body, req.user));
  }));
  r.post('/handovers/:id/acknowledge', authenticate, requirePermission('nursing:write'), intParam, wrap(async (req, res) => {
    res.json(await handover.acknowledgeHandover(Number(req.params.id), req.user));
  }));

  // ---------- Operating rooms & CSSD ----------
  r.get('/or/rooms', authenticate, requirePermission('surgery:read'), wrap(async (req, res) => {
    res.json(await surgery.listRooms(req.user));
  }));
  r.get('/or/staff', authenticate, requirePermission('surgery:schedule'), wrap(async (req, res) => {
    res.json(await surgery.listStaff(req.user));
  }));
  r.get('/or/fees', authenticate, requirePermission('settings:prices'), wrap(async (req, res) => {
    res.json(await surgery.getFees());
  }));
  r.put('/or/fees', authenticate, requirePermission('settings:prices'), validate('surgeryFees'), wrap(async (req, res) => {
    res.json(await surgery.setFees(req.body, req.user));
  }));
  r.get('/surgeries', authenticate, requirePermission('surgery:read'), wrap(async (req, res) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : null;
    res.json(await surgery.listSurgeries(req.user, { date }));
  }));
  r.post('/surgeries', authenticate, requirePermission('surgery:schedule'), validate('surgery'), wrap(async (req, res) => {
    res.status(201).json(await surgery.schedule(req.body, req.user));
  }));
  r.get('/surgeries/:id', authenticate, requirePermission('surgery:read'), intParam, wrap(async (req, res) => {
    res.json(await surgery.getSurgery(req.params.id, req.user));
  }));
  r.post('/surgeries/:id/checklist', authenticate, requirePermission('surgery:checklist'), intParam, validate('surgeryChecklist'), wrap(async (req, res) => {
    res.json(await surgery.signStage(req.params.id, req.body, req.user));
  }));
  r.post('/surgeries/:id/trays', authenticate, requirePermission('surgery:checklist'), intParam, validate('surgeryTray'), wrap(async (req, res) => {
    res.json(await surgery.attachTray(req.params.id, req.body.trayId, req.user));
  }));
  r.post('/surgeries/:id/start', authenticate, requirePermission('surgery:manage'), intParam, wrap(async (req, res) => {
    res.json(await surgery.start(req.params.id, req.user));
  }));
  r.post('/surgeries/:id/complete', authenticate, requirePermission('surgery:manage'), intParam, wrap(async (req, res) => {
    res.json(await surgery.complete(req.params.id, req.user));
  }));
  r.post('/surgeries/:id/cancel', authenticate, requirePermission('surgery:schedule'), intParam, validate('surgeryCancel'), wrap(async (req, res) => {
    res.json(await surgery.cancel(req.params.id, req.body.reason, req.user));
  }));
  r.get('/cssd/trays', authenticate, requirePermission('cssd:read'), wrap(async (req, res) => {
    res.json(await cssd.listTrays(req.user));
  }));
  r.post('/cssd/trays', authenticate, requirePermission('cssd:sterilize'), validate('tray'), wrap(async (req, res) => {
    res.status(201).json(await cssd.createTray(req.body, req.user));
  }));
  r.post('/cssd/trays/:id/cycles', authenticate, requirePermission('cssd:sterilize'), intParam, validate('sterilization'), wrap(async (req, res) => {
    res.status(201).json(await cssd.recordCycle(req.params.id, req.body, req.user));
  }));

  // ---------- Emergency ----------
  r.post('/er/tickets', authenticate, requirePermission('er:create'), validate('erTicket'), wrap(async (req, res) => {
    res.status(201).json(await emergency.openTicket(req.body, req.user));
  }));
  r.get('/er/tickets', authenticate, requirePermission('er:read'), wrap(async (req, res) => {
    res.json(await emergency.listTickets(req.user, req.query.status || 'active'));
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
  // The ER team: several doctors (resident, specialist, consultant) following one ticket.
  r.get('/er/doctors', authenticate, requirePermission('er:read'), wrap(async (req, res) => {
    res.json(await emergency.listErDoctors(req.user));
  }));
  r.post('/er/tickets/:id/team', authenticate, requirePermission('er:create'), intParam, validate('erTeamDoctor'), wrap(async (req, res) => {
    res.status(201).json(await emergency.addTeamDoctor(req.params.id, req.body, req.user));
  }));
  r.delete('/er/tickets/:id/team/:memberId', authenticate, requirePermission('er:create'), intParam, wrap(async (req, res) => {
    const memberId = Number(req.params.memberId);
    if (!Number.isInteger(memberId) || memberId < 1) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'غير موجود' } });
    res.json(await emergency.removeTeamDoctor(req.params.id, memberId, req.user));
  }));
  r.get('/er/tickets/:id/charges', authenticate, requirePermission('er:read'), intParam, wrap(async (req, res) => {
    res.json(await charges.listCharges({ erTicketId: Number(req.params.id) }, req.user));
  }));
  r.post('/er/tickets/:id/charges', authenticate, requirePermission('er:create'), intParam, validate('charge'), wrap(async (req, res) => {
    res.status(201).json(await charges.addCharge({ erTicketId: Number(req.params.id) }, req.body, req.user));
  }));
  const chargeIdOf = (req) => {
    const n = Number(req.params.chargeId);
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  r.patch('/er/tickets/:id/charges/:chargeId', authenticate, requirePermission('er:create'), intParam, validate('chargeUpdate'), wrap(async (req, res) => {
    const chargeId = chargeIdOf(req);
    if (!chargeId) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'غير موجود' } });
    res.json(await charges.updateCharge({ erTicketId: Number(req.params.id) }, chargeId, req.body, req.user));
  }));
  r.delete('/er/tickets/:id/charges/:chargeId', authenticate, requirePermission('er:create'), intParam, wrap(async (req, res) => {
    const chargeId = chargeIdOf(req);
    if (!chargeId) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'غير موجود' } });
    res.json(await charges.removeCharge({ erTicketId: Number(req.params.id) }, chargeId, req.user));
  }));
  r.post('/er/tickets/:id/payment-request', authenticate, requirePermission('er:create'), intParam, validate('erPaymentRequest'), wrap(async (req, res) => {
    res.status(201).json(priced(req.user, await charges.requestPayment({ erTicketId: Number(req.params.id) }, req.user, req.body)));
  }));
  r.post('/er/tickets/:id/start', authenticate, requirePermission('er:manage'), intParam, validate('erStart'), wrap(async (req, res) => {
    res.json(await emergency.startTreatment(req.params.id, req.body.doctorId, req.user));
  }));
  r.post('/er/tickets/:id/close', authenticate, requirePermission('er:manage'), intParam, validate('erClose'), wrap(async (req, res) => {
    res.json(await emergency.closeTicket(req.params.id, req.body, req.user));
  }));
}

module.exports = { registerClinicalRoutes };
