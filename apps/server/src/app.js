/**
 * Express app factory (no listen) — used by main.js and by tests.
 * All routes live under /api/v1 per the plan.
 */
const express = require('express');
const helmet = require('helmet');
const { requestIdMiddleware } = require('./middleware/requestId');
const { idempotencyMiddleware } = require('./middleware/idempotency');
const { errorHandler } = require('./middleware/errorHandler');
const { AppError, ErrorCodes } = require('./core/errors/AppError');
const { getPool } = require('./core/db/pool');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestIdMiddleware);
  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));
  app.use(idempotencyMiddleware);

  app.get('/health', async (req, res) => {
    try { await getPool().query('SELECT 1'); res.json({ status: 'ok' }); }
    catch (e) { res.status(503).json({ status: 'db_unavailable' }); }
  });

  const v1 = express.Router();
  v1.use('/auth', require('./routes/auth.routes'));
  v1.use('/patients', require('./routes/patients.routes'));
  v1.use('/visits', require('./routes/visits.routes'));
  v1.use('/queue', require('./routes/queue.routes'));
  app.use('/api/v1', v1);

  app.use((req, res, next) => next(new AppError(ErrorCodes.NOT_FOUND, 'المسار غير موجود', 404)));
  app.use((err, req, res, next) => {
    // malformed JSON body etc. -> unified 400 instead of a 500
    if (err.type === 'entity.parse.failed') {
      return next(new AppError(ErrorCodes.VALIDATION_ERROR, 'جسم الطلب ليس JSON صالحاً', 400));
    }
    next(err);
  });
  app.use(errorHandler);
  return app;
}
module.exports = { createApp };
