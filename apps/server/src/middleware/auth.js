const { verifyToken } = require('../modules/auth/auth.service');
const { AppError, ErrorCodes } = require('../core/errors/AppError');

function authenticateRequest(req, res, next) {
  const h = req.headers.authorization || '';
  const m = /^Bearer (.+)$/.exec(h);
  if (!m) return next(new AppError(ErrorCodes.UNAUTHORIZED, 'يجب تسجيل الدخول', 401));
  try { req.user = verifyToken(m[1]); next(); } catch (e) { next(e); }
}
module.exports = { authenticateRequest };
