const express = require('express');
const svc = require('../modules/visits/visits.service');
const { authenticateRequest } = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const r = express.Router();
r.use(authenticateRequest);
const ctx = (req) => ({ requestId: req.requestId });
const wrap = (fn) => async (req, res, next) => { try { res.json(await fn(req)); } catch (e) { next(e); } };

r.post('/', requirePermission('visit:create'), async (req, res, next) => {
  try { res.status(201).json({ visit: await svc.openVisit(req.body, req.user, ctx(req)) }); }
  catch (e) { next(e); }
});
r.get('/', requirePermission('visit:read'),
  wrap(async (req) => ({ visits: await svc.listOpenVisits(req.query, req.user) })));
r.get('/:id', requirePermission('visit:read'),
  wrap(async (req) => ({ visit: await svc.getVisitById(req.params.id, req.user) })));
r.post('/:id/start', requirePermission('queue:manage'),
  wrap(async (req) => ({ visit: await svc.startService(req.params.id, req.user, ctx(req)) })));
r.post('/:id/complete', requirePermission('queue:manage'),
  wrap(async (req) => ({ visit: await svc.completeVisit(req.params.id, req.user, ctx(req)) })));
r.post('/:id/cancel', requirePermission('queue:manage'),
  wrap(async (req) => ({ visit: await svc.cancelVisit(req.params.id, req.body?.reason, req.user, ctx(req)) })));
module.exports = r;
