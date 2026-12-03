/**
 * Idempotency-Key Middleware
 * حسب الخطة: إجباري في كل عملية مالية
 */

const { AppError, ErrorCodes } = require('../core/errors/AppError');

// Simple in-memory store for foundation stage
// Later: Redis or dedicated table
const processedKeys = new Map();

function idempotencyMiddleware(req, res, next) {
  const key = req.headers['idempotency-key'];

  // Only enforce on mutating financial methods
  if (!['POST', 'PUT', 'PATCH'].includes(req.method)) {
    return next();
  }

  if (!key) {
    // For non-financial routes we can skip, but financial modules will require it
    return next();
  }

  if (processedKeys.has(key)) {
    const cached = processedKeys.get(key);
    return res.status(cached.status).json(cached.body);
  }

  // Capture the response
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    processedKeys.set(key, {
      status: res.statusCode,
      body
    });
    // Keep only last 1000 keys in memory for now
    if (processedKeys.size > 1000) {
      const firstKey = processedKeys.keys().next().value;
      processedKeys.delete(firstKey);
    }
    return originalJson(body);
  };

  next();
}

function requireIdempotencyKey(req, res, next) {
  const key = req.headers['idempotency-key'];
  if (!key) {
    return next(new AppError(
      ErrorCodes.VALIDATION_ERROR,
      'Idempotency-Key header is required for this operation',
      400
    ));
  }
  next();
}

module.exports = { idempotencyMiddleware, requireIdempotencyKey };
