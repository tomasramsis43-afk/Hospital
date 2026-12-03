/**
 * Request ID Middleware
 * حسب الخطة: requestId يتتبع الطلب من الواجهة حتى اللوج
 */

const { randomUUID } = require('crypto');

function requestIdMiddleware(req, res, next) {
  const requestId = req.headers['x-request-id'] || randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}

module.exports = { requestIdMiddleware };
