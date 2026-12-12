/**
 * Global Error Handler
 * يطلع الشكل الموحد للأخطاء
 */

const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { logger } = require('../core/logger/logger');
const Sentry = require('@sentry/node');

// PostgreSQL rejections caused by what the client sent, not by a server fault
const dbInputErrors = {
  '22001': 400, '22003': 400, '22007': 400, '22008': 400, '22P02': 400, '2201W': 400, '2201X': 400,
  '23502': 400, '23503': 400, '23514': 400, '23505': 409
};

function errorHandler(err, req, res, next) {
  const requestId = req.requestId || null;

  if (err instanceof AppError) {
    logger.warn(err.message, {
      code: err.code,
      requestId,
      path: req.path
    });
    return res.status(err.statusCode).json(err.toJSON(requestId));
  }

  // The closed-period trigger (migration 0080) stops any journal path the service check missed.
  if (err.code === 'P0001' && err.message === 'الفترة المحاسبية مقفلة') {
    return res.status(409).json({ error: { code: ErrorCodes.CONFLICT, message: err.message, details: null, requestId } });
  }

  // Ledger integrity rules (migration 0083): a refused posting or account change, with its reason.
  if (err.code === 'HL001') {
    logger.warn(err.message, { dbCode: err.code, requestId, path: req.path });
    return res.status(409).json({ error: { code: ErrorCodes.CONFLICT, message: err.message, details: null, requestId } });
  }

  const status = dbInputErrors[err.code];
  if (status) {
    logger.warn('Rejected by database', { dbCode: err.code, detail: err.message, requestId, path: req.path });
    const conflict = status === 409;
    return res.status(status).json({
      error: {
        code: conflict ? ErrorCodes.CONFLICT : ErrorCodes.VALIDATION_ERROR,
        message: conflict ? 'السجل موجود مسبقاً' : 'بيانات غير صحيحة',
        details: null,
        requestId
      }
    });
  }

  // Unexpected errors (only these reach Sentry: expected 4xx/AppError/DB-input rejections are returned above)
  Sentry.captureException(err, { tags: { requestId: requestId || undefined } });
  logger.error('Unhandled error', {
    message: err.message,
    stack: err.stack,
    requestId,
    path: req.path
  });

  res.status(500).json({
    error: {
      code: ErrorCodes.INTERNAL_ERROR,
      message: 'حدث خطأ داخلي',
      details: null,
      requestId
    }
  });
}

module.exports = { errorHandler };
