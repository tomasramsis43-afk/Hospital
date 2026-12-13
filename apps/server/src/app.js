/**
 * Express app — HTTP layer for the Hospital System
 * Auth (JWT + 2FA) + RBAC + Patients + Visits/Queue + Billing + static screens.
 * Routes are defined in ./routes
 */
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('./core/errors/AppError');
const { isDatabaseMock, getPool } = require('./core/db/pool');
const { requestIdMiddleware } = require('./middleware/requestId');
const { gatewayGuard } = require('./middleware/gatewayGuard');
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
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null
      }
    },
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts: { maxAge: 31536000, includeSubDomains: true }
  }));
  // Browser features the system never uses stay off, even if a script is injected
  app.use((req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    next();
  });
  app.use(['/api', '/api/v1'], (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // When the machine is published through the Render gateway, only the gateway and the
  // hospital LAN may reach the API (see middleware/gatewayGuard.js). Disabled without GATEWAY_TOKEN.
  app.use(['/api', '/api/v1', '/health'], gatewayGuard());
  // Per-IP; a hospital LAN usually shares one public IP, so the default must cover a whole floor of staff (override with API_RATE_LIMIT)
  const apiLimited = (req, res, next) => next(new AppError(ErrorCodes.FORBIDDEN, 'محاولات كثيرة، حاول لاحقاً', 429));
  app.use('/api', rateLimit({ windowMs: 60000, limit: Number(process.env.API_RATE_LIMIT) || 1500, handler: apiLimited, standardHeaders: true, legacyHeaders: false }));
  app.use(express.json({ limit: '1mb' }));

  // Health
  // Liveness probe used by Render in both data modes. It never touches the database, so a
  // sleeping Neon compute (or a stopped hospital machine) cannot make Render restart a
  // healthy process. Readiness, including the database, is /health/ready.
  app.get('/healthz', (req, res) => {
    res.json({ status: 'ok', mode: String(process.env.DATA_MODE || 'standalone').toLowerCase() });
  });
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

  // Temporary Sentry smoke test: only exists while SENTRY_DEBUG=true is set on the server. Remove the env var afterwards.
  if (process.env.SENTRY_DEBUG === 'true') {
    app.get('/debug-sentry', () => { throw new Error('Sentry test error from Hospital API'); });
  }

  const api = buildApiRouter();
  app.use('/api', api);
  app.use('/api/v1', api);

  // API contract
  // The API contract is not public in production (set OPENAPI_PUBLIC=true to expose it)
  app.get('/openapi.yaml', (req, res, next) => {
    if (process.env.NODE_ENV === 'production' && process.env.OPENAPI_PUBLIC !== 'true') {
      return next(new AppError(ErrorCodes.NOT_FOUND, 'Route not found', 404));
    }
    return res.type('text/yaml').sendFile(path.join(__dirname, '../../../docs/api/openapi.yaml'));
  });

  // Web screens are the React build (apps/web-react/dist, from `npm run build:web`) at /screens/<name>/.
  // The shared page shell they load (assets, i18n, sw.js) comes from apps/web. The old plain-HTML
  // screens were archived in archive/legacy-screens and are no longer served.
  // Caching: files under /react-assets/ carry a content hash in their name, so they never change and are kept
  // for a year. Everything else (screens' index.html, assets/css, assets/js, i18n, sw.js) keeps its name across
  // deploys, so the browser must revalidate it every time (a cheap 304 via ETag) and a deploy shows on reload.
  const staticCache = (res, file) => {
    res.setHeader('Cache-Control', /[\\/]react-assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache');
  };
  app.use(express.static(path.join(__dirname, '../../web-react/dist'), { index: 'index.html', setHeaders: staticCache }));
  app.use(express.static(path.join(__dirname, '../../web'), { setHeaders: staticCache }));
  app.get('/', (req, res) => res.redirect('/screens/login/'));

  app.use(errorHandler);
  return app;
}

module.exports = { createApp, buildApiRouter: require('./routes').buildApiRouter };
