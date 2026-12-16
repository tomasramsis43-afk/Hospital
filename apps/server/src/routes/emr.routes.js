/**
 * EMR, Laboratory & Radiology routes
 */
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const emr = require('../modules/emr/emr.service');
const vitals = require('../modules/emr/vitals.service');
const referrals = require('../modules/emr/referrals.service');
const breakGlass = require('../modules/emr/break-glass.service');
const orders = require('../modules/emr/orders.service');
const lab = require('../modules/lab/lab.service');
const radiology = require('../modules/radiology/radiology.service');
const { intParam, wrap } = require('./helpers');

function registerEmrRoutes(r) {
  // ---------- EMR: clinical notes & orders ----------
  r.post('/emr/notes', authenticate, requirePermission('emr:write'), validate('clinicalNote'), wrap(async (req, res) => {
    res.status(201).json(await emr.createNote(req.body, req.user));
  }));
  r.post('/visits/:id/vitals', authenticate, requireAnyPermission('emr:write', 'nursing:write'), intParam, wrap(async (req, res) => {
    res.status(201).json(await vitals.recordVitals(Number(req.params.id), req.body || {}, req.user, { ensureClinicalAccess: emr.ensureClinicalAccess }));
  }));
  r.get('/patients/:id/vitals', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await vitals.listVitals(Number(req.params.id), req.user, { ensureClinicalAccess: emr.ensureClinicalAccess, limit: req.query.limit }));
  }));
  // ---------- Referrals and informed consent ----------
  const access = { ensureClinicalAccess: emr.ensureClinicalAccess };
  r.post('/referrals', authenticate, requirePermission('emr:write'), validate('referral'), wrap(async (req, res) => {
    res.status(201).json(await referrals.createReferral(req.body, req.user, access));
  }));
  r.get('/referrals', authenticate, requirePermission('emr:read'), wrap(async (req, res) => {
    const { inbox, patientId, specialty } = req.query;
    res.json(await referrals.listReferrals({ inbox: inbox === '1' || inbox === 'true', patientId, specialty }, req.user, access));
  }));
  r.post('/referrals/:id/status', authenticate, requirePermission('emr:write'), intParam, validate('referralStatus'), wrap(async (req, res) => {
    res.json(await referrals.setReferralStatus(Number(req.params.id), req.body, req.user));
  }));
  r.post('/consents', authenticate, requirePermission('emr:write'), validate('consent'), wrap(async (req, res) => {
    res.status(201).json(await referrals.createConsent(req.body, req.user, access));
  }));
  r.get('/patients/:id/consents', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await referrals.listConsents(Number(req.params.id), req.user, access));
  }));
  r.get('/consents/:id', authenticate, requirePermission('emr:read'), intParam, wrap(async (req, res) => {
    res.json(await referrals.getConsent(Number(req.params.id), req.user, access));
  }));
  r.post('/consents/:id/withdraw', authenticate, requirePermission('emr:write'), intParam, wrap(async (req, res) => {
    res.json(await referrals.withdrawConsent(Number(req.params.id), req.body?.reason, req.user, access));
  }));
  // The photo or scan of a consent signed on paper (hospitals that sign by hand, with a fingerprint)
  r.post('/consents/:id/paper-scan', authenticate, requirePermission('emr:write'), intParam, validate('consentPaperScan'), wrap(async (req, res) => {
    res.json(await referrals.attachPaperScan(Number(req.params.id), req.body.scan, req.user, access));
  }));
  r.post('/emr/orders', authenticate, requirePermission('order:create'), validate('clinicalOrder'), wrap(async (req, res) => {
    res.status(201).json(await emr.createOrder(req.body, req.user));
  }));
  r.get('/orders/worklist/:type', authenticate, requireAnyPermission('lab:result', 'radiology:report', 'order:create'), wrap(async (req, res) => {
    const type = String(req.params.type);
    if (!['lab', 'radiology', 'procedure'].includes(type)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نوع الطلب غير معروف', 400);
    }
    const statuses = String(req.query.status || '').split(',').map((s) => s.trim()).filter(Boolean);
    res.json(await emr.getWorklist(type, statuses, req.user));
  }));
  r.post('/orders/:id/send-to-cashier', authenticate, requireAnyPermission('lab:result', 'radiology:report'), intParam, wrap(async (req, res) => {
    res.json(await require('../modules/billing/billing.service').sendHeldToCashier(req.params.id, req.user));
  }));
  r.get('/orders/:id', authenticate, requireAnyPermission('emr:read', 'lab:result', 'radiology:report'), intParam, wrap(async (req, res) => {
    res.json(await orders.getOrder(req.params.id, req.user));
  }));
  r.post('/orders/:id/status', authenticate, requireAnyPermission('order:create', 'lab:result', 'radiology:report'), intParam, validate('orderStatus'), wrap(async (req, res) => {
    res.json(await orders.updateOrderStatus(req.params.id, req.body.status, req.user, req.body.note));
  }));

  // ---------- Laboratory ----------
  r.post('/lab/samples', authenticate, requirePermission('lab:result'), validate('labSample'), wrap(async (req, res) => {
    res.status(201).json(await lab.receiveSample(req.body, req.user));
  }));
  r.get('/lab/samples/pending', authenticate, requirePermission('lab:result'), wrap(async (req, res) => {
    res.json(await lab.getPendingSamples(req.user));
  }));
  r.get('/lab/catalog', authenticate, requirePermission('lab:result'), wrap(async (req, res) => {
    res.json(await require('../modules/lab/catalog.service').listTests());
  }));
  r.post('/lab/catalog', authenticate, requirePermission('lab:result'), validate('labTest'), wrap(async (req, res) => {
    res.status(201).json(await require('../modules/lab/catalog.service').saveTest(req.body, req.user));
  }));
  r.post('/lab/catalog/range', authenticate, requirePermission('lab:result'), validate('labRange'), wrap(async (req, res) => {
    res.status(201).json(await require('../modules/lab/catalog.service').saveRange(req.body, req.user));
  }));
  r.post('/lab/results', authenticate, requirePermission('lab:result'), validate('labResult'), wrap(async (req, res) => {
    res.status(201).json(await lab.enterResult(req.body, req.user));
  }));
  r.post('/lab/results/preview', authenticate, requirePermission('lab:result'), validate('labResult'), wrap(async (req, res) => {
    res.json(await lab.previewFlags(req.body, req.user));
  }));
  r.post('/lab/results/:id/correct', authenticate, requirePermission('lab:result'), intParam, validate('labCorrection'), wrap(async (req, res) => {
    res.status(201).json(await lab.correctResult(req.params.id, req.body, req.user));
  }));
  r.get('/lab/results/:id', authenticate, requireAnyPermission('lab:result', 'emr:read'), intParam, wrap(async (req, res) => {
    res.json(await lab.getResult(req.params.id, req.user));
  }));
  r.post('/lab/results/:id/verify', authenticate, requirePermission('lab:result'), intParam, wrap(async (req, res) => {
    res.json(await lab.verifyResult(req.params.id, req.user));
  }));
  // ---------- Radiology ----------
  r.post('/radiology/reports', authenticate, requirePermission('radiology:report'), validate('radiologyReport'), wrap(async (req, res) => {
    res.status(201).json(await radiology.createReport(req.body, req.user));
  }));
  r.get('/radiology/reports/:id', authenticate, requireAnyPermission('radiology:report', 'emr:read'), intParam, wrap(async (req, res) => {
    res.json(await radiology.getReport(req.params.id, req.user));
  }));
  r.post('/radiology/reports/:id/verify', authenticate, requirePermission('radiology:report'), intParam, wrap(async (req, res) => {
    res.json(await radiology.verifyReport(req.params.id, req.user));
  }));
  r.post('/emr/attachments', authenticate, requirePermission('emr:write'), wrap(async (req, res) => {
    res.status(201).json(await emr.addAttachment(req.body, req.user));
  }));
  r.post('/emr/drug-interactions', authenticate, requireAnyPermission('emr:write', 'order:create'), wrap(async (req, res) => {
    res.json(await emr.checkDrugInteractions(req.body.drugs || []));
  }));
  r.get('/break-glass/events', authenticate, requirePermission('audit:read'), wrap(async (req, res) => {
    res.json(await breakGlass.list(req.user, { pendingOnly: req.query.pending === '1', limit: req.query.limit }));
  }));
  r.post('/break-glass/events/:id/review', authenticate, requirePermission('audit:read'), intParam, validate('breakGlassReview'), wrap(async (req, res) => {
    res.json(await breakGlass.review(req.params.id, req.body, req.user));
  }));
}

module.exports = { registerEmrRoutes };
