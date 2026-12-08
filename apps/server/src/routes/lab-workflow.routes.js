/**
 * Lab workflow routes: panels, sample rejection, critical acknowledgement,
 * history search, trend and verified-only printable reports.
 */
const { z } = require('zod');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const svc = require('../modules/lab/workflow.service');
const addons = require('../modules/lab/addons.service');
const { intParam, wrap } = require('./helpers');

const text = (max) => z.string().trim().min(1).max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const schemas = {
  panel: z.object({
    name: text(200),
    testIds: z.array(z.coerce.number().int().positive()).min(1).max(60),
    active: z.boolean().optional()
  }),
  reject: z.object({ reason: text(300) }),
  ack: z.object({ notifiedName: text(150), note: z.string().trim().max(500).optional() }),
  search: z.object({
    patient: z.string().trim().max(100).optional(), from: day.optional(), to: day.optional(),
    barcode: z.string().trim().max(40).optional(), status: z.enum(['final', 'verified', 'corrected']).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional()
  }),
  addTests: z.object({
    items: z.array(z.object({ serviceId: z.coerce.number().int().positive(), quantity: z.coerce.number().int().min(1).max(20).default(1) })).min(1).max(30)
  }),
  trend: z.object({ patientId: z.coerce.number().int().positive(), test: text(200) })
};

function parse(name, source) {
  return (req, res, next) => {
    const result = schemas[name].safeParse(req[source] || {});
    if (!result.success) {
      const fields = [...new Set(result.error.issues.map((i) => i.path[0]))];
      return next(new AppError(ErrorCodes.VALIDATION_ERROR, `بيانات غير صحيحة: ${fields.join('، ')}`, 400, { fields }));
    }
    req[source] = result.data;
    next();
  };
}

function registerLabWorkflowRoutes(r) {
  r.get('/lab/panels', authenticate, requirePermission('lab:result'), wrap(async (req, res) => {
    res.json(await svc.listPanels());
  }));
  r.post('/lab/panels', authenticate, requirePermission('lab:result'), parse('panel', 'body'), wrap(async (req, res) => {
    res.status(201).json(await svc.savePanel(req.body, req.user));
  }));

  r.post('/lab/samples/:id/reject', authenticate, requirePermission('lab:result'), intParam, parse('reject', 'body'), wrap(async (req, res) => {
    res.json(await svc.rejectSample(req.params.id, req.body.reason, req.user));
  }));

  r.get('/lab/critical/pending', authenticate, requirePermission('lab:result'), wrap(async (req, res) => {
    res.json(await svc.listCriticalPending(req.user));
  }));
  r.post('/lab/critical/:id/ack', authenticate, requirePermission('lab:result'), intParam, parse('ack', 'body'), wrap(async (req, res) => {
    res.status(201).json(await svc.ackCritical(req.params.id, req.body, req.user));
  }));

  r.get('/lab/results', authenticate, requireAnyPermission('lab:result', 'emr:read'), parse('search', 'query'), wrap(async (req, res) => {
    res.json(await svc.searchResults(req.query, req.user));
  }));
  r.get('/lab/trend', authenticate, requireAnyPermission('lab:result', 'emr:read'), parse('trend', 'query'), wrap(async (req, res) => {
    res.json(await svc.trend(req.query.patientId, req.query.test, req.user));
  }));

  // A test added after payment is a new invoice for the treasury; the paid invoice is never edited.
  r.post('/lab/orders/:id/add-tests', authenticate, requirePermission('invoice:create'), intParam, parse('addTests', 'body'), wrap(async (req, res) => {
    res.status(201).json(await addons.addTests(req.params.id, req.body.items, req.user));
  }));
  r.get('/lab/awaiting-payment', authenticate, requireAnyPermission('lab:result', 'emr:read'), wrap(async (req, res) => {
    res.json(await addons.listAwaitingPayment(req.user));
  }));

  r.get('/lab/results/:id/report', authenticate, requireAnyPermission('lab:result', 'emr:read'), intParam, wrap(async (req, res) => {
    res.json(await svc.printableResult(req.params.id, req.user));
  }));
  r.get('/lab/visits/:id/report', authenticate, requireAnyPermission('lab:result', 'emr:read'), intParam, wrap(async (req, res) => {
    res.json(await svc.printableVisit(req.params.id, req.user));
  }));
}

module.exports = { registerLabWorkflowRoutes };
