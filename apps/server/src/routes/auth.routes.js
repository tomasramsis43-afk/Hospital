/**
 * Auth & Users routes
 */
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const auth = require('../modules/auth/auth.service');
const { intParam, wrap } = require('./helpers');

function registerAuthRoutes(r) {
  // ---------- Auth ----------
  const limited = (req, res, next) => next(new AppError(ErrorCodes.FORBIDDEN, 'محاولات كثيرة، حاول لاحقاً', 429));
  const loginLimit = rateLimit({ windowMs: 15 * 60000, limit: 30, skipSuccessfulRequests: true, handler: limited, standardHeaders: true, legacyHeaders: false });
  const mfaLimit = rateLimit({ windowMs: 15 * 60000, limit: 20, skipSuccessfulRequests: true, handler: limited, standardHeaders: true, legacyHeaders: false });

  r.post('/auth/login', loginLimit, validate('login'), wrap(async (req, res) => {
    res.json(await auth.login(req.body.username, req.body.password, req.requestId));
  }));
  r.post('/auth/2fa/verify', mfaLimit, validate('twoFactorVerify'), wrap(async (req, res) => {
    res.json(await auth.verify2fa(req.body.challengeToken, req.body.code, req.requestId));
  }));
  r.get('/auth/me', authenticate, (req, res) => res.json({ user: req.user }));
  // Ops diagnostic: counts by invoice status for the caller's branch (proves transfer pipeline)
  r.get('/debug/billing-pipeline', authenticate, requireAnyPermission('invoice:read', 'invoice:create'), wrap(async (req, res) => {
    if (isDatabaseMock()) return res.json({ mock: true, byStatus: {}, message: 'قاعدة البيانات غير متصلة (mock)' });
    const branchId = req.user.branchId || 1;
    const { rows } = await getPool().query(
      `SELECT status, COUNT(*)::int AS n, COALESCE(SUM(total),0) AS total
         FROM invoices WHERE branch_id = $1 GROUP BY status ORDER BY status`, [branchId]);
    const recent = await getPool().query(
      `SELECT id, invoice_number, status, total, patient_id, created_at, sent_at
         FROM invoices WHERE branch_id = $1 ORDER BY id DESC LIMIT 10`, [branchId]);
    res.json({
      branchId,
      mock: false,
      byStatus: Object.fromEntries(rows.map((r) => [r.status, { count: r.n, total: r.total }])),
      recent: recent.rows.map((r) => ({
        id: r.id, number: r.invoice_number, status: r.status, total: r.total,
        patientId: r.patient_id, createdAt: r.created_at, sentAt: r.sent_at
      }))
    });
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
    const params = [];
    let clause = '';
    if (specialty) { params.push(specialty); clause = 'AND $1 = ANY(COALESCE(specialties, ARRAY[]::text[]))'; }
    const { rows } = await getPool().query(
      `SELECT id, full_name, username, roles, specialties FROM users
        WHERE is_active = true AND 'doctor' = ANY(roles) ${clause} ORDER BY full_name`, params);
    res.json(rows.map((u) => ({ id: u.id, fullName: u.full_name, username: u.username,
      specialties: u.specialties || [] })));
  }));
}

module.exports = { registerAuthRoutes };
