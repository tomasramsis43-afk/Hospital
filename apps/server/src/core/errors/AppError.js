/**
 * Unified Application Error
 * حسب الخطة: شكل موحد للأخطاء
 * { error: { code, message, details, requestId } }
 */

class AppError extends Error {
  constructor(code, message, statusCode = 400, details = null) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
    this.isOperational = true;
  }

  toJSON(requestId = null) {
    return {
      error: {
        code: this.code,
        message: this.message,
        details: this.details,
        requestId: requestId || null
      }
    };
  }
}

// Common error codes used across the system
const ErrorCodes = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  INSUFFICIENT_PERMISSION: 'INSUFFICIENT_PERMISSION',
  FINANCIAL_LOCK: 'FINANCIAL_LOCK',
  OPTIMISTIC_LOCK: 'OPTIMISTIC_LOCK',
  MFA_REQUIRED: 'MFA_REQUIRED',
  PASSWORD_CHANGE_REQUIRED: 'PASSWORD_CHANGE_REQUIRED',
  MODULE_DISABLED: 'MODULE_DISABLED',
  TOO_MANY_ATTEMPTS: 'TOO_MANY_ATTEMPTS',
  INTERNAL_ERROR: 'INTERNAL_ERROR'
};

module.exports = { AppError, ErrorCodes };
