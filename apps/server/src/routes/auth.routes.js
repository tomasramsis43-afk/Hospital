/**
 * Auth & Users routes
 */
const { rateLimit } = require('express-rate-limit');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission } = require('../middleware/rbac');
const { permissionsFor } = require('../../../../packages/shared/roles');
const { validate } = require('../middleware/validate');
const auth = require('../modules/auth/auth.service');
const sessions = require('../modules/auth/sessions.service');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { intParam, wrap, limited } = require('./helpers');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const client = (req) => ({ ip: req.ip, userAgent: req.get('user-agent') || null });

function registerAuthRoutes(r) {
  // ---------- Auth ----------
  const loginLimit = rateLimit({ windowMs: 15 * 60000, limit: 30, skipSuccessfulRequests: true, handler: limited, standardHeaders: true, legacyHeaders: false });
  const mfaLimit = rateLimit({ windowMs: 15 * 60000, limit: 20, skipSuccessfulRequests: true, handler: limited, standardHeaders: true, legacyHeaders: false });

  r.post('/auth/login', loginLimit, validate('login'), wrap(async (req, res) => {
    res.json(await auth.login(req.body.username, req.body.password, req.requestId, client(req)));
  }));
  r.post('/auth/2fa/verify', mfaLimit, validate('twoFactorVerify'), wrap(async (req, res) => {
    res.json(await auth.verify2fa(req.body.challengeToken, req.body.code, req.requestId, client(req)));
  }));
  r.post('/auth/logout', authenticate, wrap(async (req, res) => {
    res.json(await sessions.logout(req.user));
  }));
  // Wrong current passwords count against the same limit as wrong sign-ins.
  r.post('/auth/password', loginLimit, authenticate, validate('changePassword'), wrap(async (req, res) => {
    res.json(await sessions.changePassword(req.user, req.body, client(req)));
  }));
  r.get('/auth/sessions', authenticate, wrap(async (req, res) => {
    res.json(await sessions.mySessions(req.user));
  }));
  r.post('/auth/sessions/end-others', authenticate, wrap(async (req, res) => {
    res.json(await sessions.endMyOtherSessions(req.user));
  }));
  r.get('/auth/me', authenticate, (req, res) => res.json({
    user: { ...req.user, permissions: [...permissionsFor(req.user.roles), ...(req.user.tempPermissions || [])] }
  }));
  r.post('/auth/2fa/setup', authenticate, wrap(async (req, res) => {
    res.json(await auth.setup2fa(req.user));
  }));
  r.post('/auth/2fa/enable', authenticate, validate('twoFactorCode'), wrap(async (req, res) => {
    res.json(await auth.enable2fa(req.user, req.body.code));
  }));
  r.post('/auth/2fa/disable', authenticate, validate('twoFactorDisable'), wrap(async (req, res) => {
    res.json(await auth.disable2fa(req.user, req.body));
  }));
  r.post('/auth/2fa/backup-codes', authenticate, validate('twoFactorCode'), wrap(async (req, res) => {
    res.json(await auth.regenerateBackupCodes(req.user, req.body.code));
  }));

  // ---------- Open sessions (administrator) ----------
  r.get('/sessions', authenticate, requirePermission('user:manage'), wrap(async (req, res) => {
    const userId = req.query.userId ? Number(req.query.userId) : null;
    res.json(await sessions.listSessions(req.user, { userId: Number.isInteger(userId) && userId > 0 ? userId : null }));
  }));
  r.post('/sessions/:sid/end', authenticate, requirePermission('user:manage'), wrap(async (req, res) => {
    if (!UUID.test(req.params.sid)) throw new AppError(ErrorCodes.NOT_FOUND, 'الجلسة غير موجودة', 404);
    res.json(await sessions.endSession(req.params.sid, req.user));
  }));
  r.post('/users/:id/sessions/end', authenticate, requirePermission('user:manage'), intParam, wrap(async (req, res) => {
    res.json(await sessions.endAllForUser(req.params.id, req.user));
  }));
  r.post('/users/:id/reset-password', authenticate, requirePermission('user:manage'), intParam, wrap(async (req, res) => {
    res.json(await sessions.resetPassword(req.params.id, req.user, auth.assertCanResetPassword));
  }));

  // ---------- Users / staff directory ----------
  r.post('/users', authenticate, requirePermission('user:manage'), validate('user'), wrap(async (req, res) => {
    res.status(201).json(await auth.createUser(req.body, req.user));
  }));
  r.get('/users', authenticate, requirePermission('user:manage'), wrap(async (req, res) => {
    res.json(await auth.listUsers({
      role: req.query.role, q: req.query.q, active: req.query.active, limit: req.query.limit
    }, req.user));
  }));
  r.patch('/users/:id', authenticate, requirePermission('user:manage'), intParam, validate('userUpdate'), wrap(async (req, res) => {
    res.json(await auth.updateUser(req.params.id, req.body, req.user));
  }));
  r.post('/users/:id/activate', authenticate, requirePermission('user:manage'), intParam, wrap(async (req, res) => {
    res.json(await auth.setUserActive(req.params.id, true, req.user));
  }));
  r.post('/users/:id/deactivate', authenticate, requirePermission('user:manage'), intParam, wrap(async (req, res) => {
    res.json(await auth.setUserActive(req.params.id, false, req.user));
  }));
  r.get('/roles', authenticate, requirePermission('user:manage'), wrap(async (req, res) => {
    const { Roles: R, RolePermissions } = require('../../../packages/shared/roles');
    res.json(Object.values(R).map((role) => ({
      id: role,
      permissions: RolePermissions[role] || []
    })));
  }));
  r.put('/users/:id/mfa', authenticate, requirePermission('user:manage'), intParam, validate('mfaPolicy'), wrap(async (req, res) => {
    res.json(await auth.setMfaRequired(req.params.id, req.body.required, req.user));
  }));
  r.get('/users/doctors', authenticate, wrap(async (req, res) => {
    if (isDatabaseMock()) return res.json([]);
    const { specialty } = req.query;
    // Doctors of the caller's own hospital.
    const params = [Number(req.user.branchId || 1)];
    let clause = '';
    if (specialty) { params.push(specialty); clause = 'AND $2 = ANY(COALESCE(specialties, ARRAY[]::text[]))'; }
    const { rows } = await getPool().query(
      `SELECT id, full_name, username, roles, specialties FROM users
        WHERE is_active = true AND 'doctor' = ANY(roles) AND branch_id = $1 ${clause} ORDER BY full_name`, params);
    res.json(rows.map((u) => ({ id: u.id, fullName: u.full_name, username: u.username,
      specialties: u.specialties || [] })));
  }));
}

module.exports = { registerAuthRoutes };
