const express = require('express');
const svc = require('../modules/queue/queue.service');
const { authenticateRequest } = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const r = express.Router();
r.use(authenticateRequest);

r.get('/', requirePermission('visit:read'), async (req, res, next) => {
  try { res.json({ queue: await svc.getQueue(req.query.specialty, req.user) }); } catch (e) { next(e); }
});
r.post('/call-next', requirePermission('queue:manage'), async (req, res, next) => {
  try { res.json({ visit: await svc.callNextPatient(req.body?.specialty, req.user) }); } catch (e) { next(e); }
});
module.exports = r;
