/**
 * Express app — HTTP layer for the Hospital System
 * Auth (JWT + 2FA) + RBAC + Patients + Visits/Queue + Billing + static screens.
 * Routes are defined in ./routes
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('./core/errors/AppError');
const { isDatabaseMock, getPool } = require('./core/db/pool');
const { requestIdMiddleware } = require('./middleware/requestId');
const { errorHandler } = require('./middleware/errorHandler');
const { buildApiRouter } = require('./routes');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        // Screens still use inline scripts; remove once they move to files
        scriptSrc: ["'self'", "'unsafe-inline'"],
        scriptSrcAttr: ["'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null
      }
    },
    frameguard: { action: 'deny' }
  }));
  app.use(['/api', '/api/v1'], (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Per-IP; a hospital LAN usually shares one public IP, so the default must cover a whole floor of staff (override with API_RATE_LIMIT)
  const apiLimited = (req, res, next) => next(new AppError(ErrorCodes.FORBIDDEN, 'محاولات كثيرة، حاول لاحقاً', 429));
  app.use('/api', rateLimit({ windowMs: 60000, limit: Number(process.env.API_RATE_LIMIT) || 1500, handler: apiLimited, standardHeaders: true, legacyHeaders: false }));
  app.use(express.json({ limit: '1mb' }));

  // Health
  app.get('/health', (req, res) => {
    res.json({ status: 'ok', database: isDatabaseMock() ? 'mock' : 'connected' });
  });
  app.get('/health/ready', async (req, res) => {
    if (isDatabaseMock()) return res.json({ status: 'ready', database: 'mock' });
    try {
      await getPool().query('SELECT 1');
      res.json({ status: 'ready', database: 'connected' });
    } catch (e) {
      res.status(503).json({ status: 'unavailable', database: 'disconnected' });
    }
  });

  const api = buildApiRouter();
  app.use('/api', api);
  app.use('/api/v1', api);

  // API contract
  app.get('/openapi.yaml', (req, res) => res.type('text/yaml').sendFile(path.join(__dirname, '../../../docs/api/openapi.yaml')));

  // React + Vite frontend (web-next), served at /next/ only when it has been built.
  // Same origin as /screens/*, so the sessionStorage login is shared. No-op in the Docker image (dist is not copied).
  const nextDist = path.join(__dirname, '../../../web-next/dist');
  if (fs.existsSync(path.join(nextDist, 'index.html'))) {
    app.use('/next', express.static(nextDist));
    app.get('/next/*', (req, res) => res.sendFile(path.join(nextDist, 'index.html')));
  }

  // Web screens
  app.use(express.static(path.join(__dirname, '../../web')));
  app.get('/', (req, res) => res.redirect('/screens/login/'));

  app.use(errorHandler);
  return app;
}

module.exports = { createApp, buildApiRouter: require('./routes').buildApiRouter };
