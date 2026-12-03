/**
 * Authentication middleware - Bearer JWT -> req.user
 */
const { verifyToken } = require('../core/auth/token');
const { AppError, ErrorCodes } = require('../core/errors/AppError');

function authenticate(req, res, next) {
  const m = /^Bearer (.+)$/i.exec(req.headers.authorization || '');
  if (!m) return next(new AppError(ErrorCodes.UNAUTHORIZED, 'يجب تسجيل الدخول', 401));
  try {
    const p = verifyToken(m[1]);
    req.user = { id: p.sub, username: p.username, fullName: p.fullName, roles: p.roles || [], branchId: p.branchId || 1 };
    next();
  } catch (e) {
    next(new AppError(ErrorCodes.UNAUTHORIZED, 'الجلسة غير صالحة أو منتهية', 401));
  }
}

module.exports = { authenticate };
