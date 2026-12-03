/**
 * Bearer JWT -> req.user. Roles and status come from the database so revocation is immediate.
 */
const { verifyToken } = require('../core/auth/token');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { getPool, isDatabaseMock } = require('../core/db/pool');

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
  req.user = { id: p.sub, username: p.username, fullName: p.fullName, roles: p.roles || [], branchId: p.branchId || 1, requestId: req.requestId };
  if (isDatabaseMock()) return next();
  try {
    const { rows } = await getPool().query(
      'SELECT roles, branch_id, is_active, token_version FROM users WHERE id = $1', [p.sub]);
    const row = rows[0];
    if (!row || !row.is_active || row.token_version !== (p.tv || 0)) return invalid();
    req.user.roles = row.roles || [];
    req.user.branchId = row.branch_id || 1;
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { authenticate };
