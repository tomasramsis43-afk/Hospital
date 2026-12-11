/**
 * Patients & Visits routes
 */
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const patients = require('../modules/patients/patients.service');
const visits = require('../modules/visits/visits.service');
const contracts = require('../modules/contracts/contracts.service');
const emr = require('../modules/emr/emr.service');
const breakGlass = require('../modules/emr/break-glass.service');
const lab = require('../modules/lab/lab.service');
const radiology = require('../modules/radiology/radiology.service');
const { intParam, wrap } = require('./helpers');

// A registration sent again from the offline queue carries the key it was first sent with,
// so a reply lost on the way back cannot create the same patient twice. Online forms may omit it.
const idempotentIfKeyed = (req, res, next) => (req.headers['idempotency-key'] ? idempotent(req, res, next) : next());

function registerPatientsRoutes(r) {
  // ---------- Patients ----------
  r.post('/patients', authenticate, requirePermission('patient:create'), validate('patient'), idempotentIfKeyed, wrap(async (req, res) => {
    res.status(201).json(await patients.registerPatient(req.body, req.user));
  }));
  r.get('/patients', authenticate, requirePermission('patient:read'), wrap(async (req, res) => {
    const { q, mrn, phone, limit } = req.query;
    res.json(await patients.findPatients({ q, mrn, phone, limit }, req.user));
  }));
  r.get('/patients/:id/timeline', authenticate, requirePermission('patient:read'), intParam, wrap(async (req, res) => {
    res.json(await patients.getTimeline(req.params.id, req.user));
  }));
  r.post('/patients/merge', authenticate, requirePermission('patient:merge'), validate('patientMerge'), wrap(async (req, res) => {
    res.json(await patients.mergePatients(req.body, req.user));
  }));
  r.get('/patients/:id/card', authenticate, requirePermission('patient:read'), intParam, wrap(async (req, res) => {
    res.json(await patients.getPatientCard(req.params.id, req.user));
  }));
  r.patch('/patients/:id', authenticate, requirePermission('patient:update'), intParam, validate('patientUpdate'), wrap(async (req, res) => {
    res.json(await patients.updatePatient(req.params.id, req.body, req.user));
  }));
  r.get('/patients/:id', authenticate, requirePermission('patient:read'), intParam, wrap(async (req, res) => {
    res.json(await patients.getPatientById(req.params.id, req.user));
  }));

  // ---------- Visits & queue ----------
  r.post('/visits', authenticate, requirePermission('visit:create'), validate('visit'), wrap(async (req, res) => {
    res.status(201).json(await visits.openVisit(req.body, req.user));
  }));
  r.get('/visits/open', authenticate, requirePermission('visit:read'), wrap(async (req, res) => {
    const { specialty, limit, mine } = req.query;
    res.json(await visits.listOpenVisits({ branchId: req.user.branchId, specialty, limit, mine: mine === '1' || mine === 'true' }, req.user));
  }));
  r.post('/visits/queue/call-next', authenticate, requireAnyPermission('queue:manage', 'emr:write'), validate('callNext'), wrap(async (req, res) => {
    res.json(await visits.callNext(req.body.specialty, req.user));
  }));
  r.post('/visits/:id/complete', authenticate, requireAnyPermission('emr:write', 'visit:create'), intParam, wrap(async (req, res) => {
    res.json(await visits.completeVisit(req.params.id, req.user));
  }));
  r.get('/visits/:id', authenticate, requirePermission('visit:read'), intParam, wrap(async (req, res) => {
    res.json(await visits.getVisitById(req.params.id, req.user));
  }));

  r.get('/patients/:id/notes', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await emr.getPatientNotes(req.params.id, req.query.limit, req.user));
  }));
  r.get('/visits/:id/encounter', authenticate, requireAnyPermission('emr:read', 'visit:read'), intParam, wrap(async (req, res) => {
    res.json(await emr.getEncounter(req.params.id, req.user));
  }));
  r.get('/visits/:id/notes', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await emr.getVisitNotes(req.params.id, req.user));
  }));
  r.get('/visits/:id/orders', authenticate, requireAnyPermission('emr:read', 'lab:result', 'radiology:report'), intParam, wrap(async (req, res) => {
    res.json(await emr.getVisitOrders(req.params.id, req.user));
  }));
  r.get('/patients/:id/lab-results', authenticate, requireAnyPermission('lab:result', 'emr:read'), intParam, wrap(async (req, res) => {
    res.json(await lab.getPatientResults(req.params.id, req.query.limit, req.user));
  }));

  r.get('/patients/:id/radiology-reports', authenticate, requireAnyPermission('radiology:report', 'emr:read'), intParam, wrap(async (req, res) => {
    res.json(await radiology.getPatientReports(req.params.id, req.query.limit, req.user));
  }));

  r.get('/patients/:id/contract', authenticate, requireAnyPermission('contracts:read', 'patient:read', 'invoice:create'), intParam, wrap(async (req, res) => {
    res.json(await contracts.getPatientContract(req.params.id, req.user));
  }));

  r.get('/patients/:id/attachments', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await emr.listAttachments(Number(req.params.id), req.user));
  }));
  r.post('/patients/:id/break-glass', authenticate, requireAnyPermission('emr:read', 'emr:write'), intParam, validate('breakGlass'), wrap(async (req, res) => {
    res.status(201).json(await breakGlass.open(req.params.id, req.body, req.user));
  }));
}

module.exports = { registerPatientsRoutes };
