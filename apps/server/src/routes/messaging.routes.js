/**
 * Patient messages (SMS / WhatsApp): the outbox, the gateway status, and messages staff write by hand.
 */
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const messaging = require('../modules/messaging/messaging.service');
const { checkPermission } = require('../modules/auth/auth.service');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { intParam, wrap, limitOf } = require('./helpers');

// The outbox shows phone numbers and message text: the people who run the system settings see it all,
// reception sees one patient's messages when it opens that patient.
const ADMIN = ['settings:prices', 'user:manage'];

function registerMessagingRoutes(r) {
  r.get('/messages/status', authenticate, requireAnyPermission(...ADMIN, 'appointment:create'), wrap(async (req, res) => {
    res.json(await messaging.status());
  }));
  r.get('/messages', authenticate, requireAnyPermission(...ADMIN, 'appointment:create'), wrap(async (req, res) => {
    const patientId = parseInt(req.query.patientId, 10) || undefined;
    const admin = ADMIN.some((p) => { try { checkPermission(req.user, p); return true; } catch { return false; } });
    if (!admin && !patientId) throw new AppError(ErrorCodes.FORBIDDEN, 'اختر مريضاً لعرض رسائله', 403);
    const status = ['queued', 'sent', 'failed', 'cancelled'].includes(req.query.status) ? req.query.status : undefined;
    res.json(await messaging.list({ status, patientId, limit: limitOf(req.query.limit, 100, 500) }, req.user));
  }));
  r.post('/messages', authenticate, requirePermission('appointment:create'), validate('patientMessage'), wrap(async (req, res) => {
    res.status(201).json(await messaging.sendManual(req.body, req.user));
  }));
  r.post('/messages/:id/retry', authenticate, requireAnyPermission(...ADMIN), intParam, wrap(async (req, res) => {
    res.json(await messaging.setState(Number(req.params.id), 'retry', req.user));
  }));
  r.post('/messages/:id/cancel', authenticate, requireAnyPermission(...ADMIN, 'appointment:create'), intParam, wrap(async (req, res) => {
    res.json(await messaging.setState(Number(req.params.id), 'cancel', req.user));
  }));
}

module.exports = { registerMessagingRoutes };
