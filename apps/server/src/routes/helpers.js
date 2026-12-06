/**
 * Shared route helpers for the Hospital System API
 */
const { AppError, ErrorCodes } = require('../core/errors/AppError');

// Route ids must be plain positive integers
function intParam(req, res, next) {
  if (!/^[1-9][0-9]{0,9}$/.test(req.params.id) || Number(req.params.id) > 2147483647) {
    return next(new AppError(ErrorCodes.NOT_FOUND, 'غير موجود', 404));
  }
  req.params.id = Number(req.params.id);
  next();
}

function employeeParam(req, res, next) {
  if (!/^[1-9][0-9]{0,9}$/.test(req.params.employeeId) || Number(req.params.employeeId) > 2147483647) {
    return next(new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404));
  }
  req.params.employeeId = Number(req.params.employeeId);
  next();
}

// If-Match: "3" or 3 -> version number for optimistic locking (optional)
function ifMatch(req) {
  const raw = req.headers['if-match'];
  if (raw == null) return undefined;
  const n = Number(String(raw).replace(/"/g, ''));
  if (!Number.isInteger(n)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'If-Match غير صحيح', 400);
  return n;
}

function wrap(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

const limitOf = (value, def, max) => Math.min(Math.max(parseInt(value, 10) || def, 1), max);

function ok(data) {
  return data;
}

// Rate-limit handler shared by the login, 2FA and public booking limiters
const limited = (req, res, next) => next(new AppError(ErrorCodes.FORBIDDEN, 'محاولات كثيرة، حاول لاحقاً', 429));

// YYYY-MM-DD only; anything else is a validation error
const isoDate = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات غير صحيحة: التاريخ', 400, { fields: ['date'] });
  }
  return String(v);
};

module.exports = {
  intParam,
  employeeParam,
  ifMatch,
  wrap,
  limitOf,
  ok,
  limited,
  isoDate
};
