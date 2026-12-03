/**
 * Global Error Handler
 * يطلع الشكل الموحد للأخطاء
 */

const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { logger } = require('../core/logger/logger');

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

  // Unexpected errors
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
