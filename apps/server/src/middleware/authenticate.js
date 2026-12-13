/**
 * Bearer JWT -> req.user. Roles and status come from the database so revocation is immediate.
 */
const { verifyToken } = require('../core/auth/token');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { getPool, isDatabaseMock } = require('../core/db/pool');
const { config } = require('../config');
const { requiresMfa } = require('../modules/auth/auth.service');
const sessions = require('../modules/auth/sessions.service');

async function authenticate(req, res, next) {
  const invalid = () => next(new AppError(ErrorCodes.UNAUTHORIZED, 'الجلسة غير صالحة أو منتهية', 401));
  const m = /^Bearer (.+)$/i.exec(req.headers.authorization || '');
  if (!m) return next(new AppError(ErrorCodes.UNAUTHORIZED, 'يجب تسجيل الدخول', 401));
  let p;
  try {
    p = verifyToken(m[1]);
  } catch (e) {
    return invalid();
  }
  if (p.type && p.type !== 'access') return invalid();
  req.user = { id: p.sub, username: p.username, fullName: p.fullName, roles: p.roles || [], branchId: p.branchId || 1, requestId: req.requestId, sessionId: p.sid || null };
  if (isDatabaseMock()) return next();
  try {
    const { rows } = await getPool().query(
      'SELECT effective_user_roles(id) AS roles, branch_id, is_active, token_version, totp_enabled, mfa_required, must_change_password FROM users WHERE id = $1', [p.sub]);
    const row = rows[0];
    if (!row || !row.is_active || row.token_version !== (p.tv || 0)) return invalid();
    // Enabling 2FA revokes every password-only session.
    if (row.totp_enabled && p.mfa !== true) return invalid();
    // An administrator can end a session at any time. Tokens issued before sessions existed carry
    // no sid and stay valid until they expire.
    if (p.sid && !await sessions.checkSession(p.sid, p.sub)) return invalid();
    req.user.roles = row.roles || [];
    // Time-boxed grants are re-read on every request, so expiry and revocation apply at once.
    const temp = await getPool().query(
      `SELECT p.code FROM temporary_permissions t JOIN permission_catalog p ON p.id = t.permission_id
        WHERE t.user_id = $1 AND t.revoked_at IS NULL AND t.starts_at <= NOW() AND t.ends_at > NOW()`, [p.sub]);
    req.user.tempPermissions = temp.rows.map((r) => r.code);
    req.user.branchId = row.branch_id || 1;
    req.user.twoFactorEnabled = Boolean(row.totp_enabled);
    req.user.mustChangePassword = Boolean(row.must_change_password);
    // After a reset the user may only choose a new password (under /api/auth/).
    if (row.must_change_password && !String(req.originalUrl).startsWith('/api/auth/')) {
      return next(new AppError(ErrorCodes.PASSWORD_CHANGE_REQUIRED, 'غيّر كلمة المرور المؤقتة أولاً', 403));
    }
    // Two-factor is mandatory for this account and not set up yet: /auth/me reports it, so the
    // account screen can ask for 2FA instead of leaving the user on the password form.
    req.user.mfaPending = Boolean(config.security.require2fa && !row.totp_enabled
      && (row.mfa_required || requiresMfa(row.roles)));
    if (req.user.mfaPending && !String(req.originalUrl).startsWith('/api/auth/')) {
      return next(new AppError(ErrorCodes.MFA_REQUIRED,
        'يجب تفعيل التحقق بخطوتين لهذا الحساب قبل استخدام النظام', 403));
    }
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { authenticate };
