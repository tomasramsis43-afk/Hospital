/**
 * RBAC Middleware
 * حسب الخطة: الصلاحية تتحقق في كل طلب API
 */

const { checkPermission } = require('../modules/auth/auth.service');
const { AppError, ErrorCodes } = require('../core/errors/AppError');

/**
 * Require specific permission
 * Usage: requirePermission('invoice:pay')
 */
function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError(ErrorCodes.UNAUTHORIZED, 'يجب تسجيل الدخول', 401));
    }
    try {
      checkPermission(req.user, permission);
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Require any of the given roles
 */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError(ErrorCodes.UNAUTHORIZED, 'يجب تسجيل الدخول', 401));
    }
    const hasRole = (req.user.roles || []).some(r => roles.includes(r));
    if (!hasRole) {
      return next(new AppError(ErrorCodes.FORBIDDEN, 'الدور غير مصرح', 403));
    }
    next();
  };
}

// Pass if the user holds at least one of the listed permissions.
function requireAnyPermission(...permissions) {
  return (req, res, next) => {
    if (!req.user) return next(new AppError(ErrorCodes.UNAUTHORIZED, 'يجب تسجيل الدخول', 401));
    try {
      const ok = permissions.some((p) => {
        try { checkPermission(req.user, p); return true; } catch (e) { return false; }
      });
      if (!ok) throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'ليس لديك صلاحية لتنفيذ هذا الإجراء', 403);
      next();
    } catch (err) { next(err); }
  };
}

module.exports = { requirePermission, requireAnyPermission, requireRole };
