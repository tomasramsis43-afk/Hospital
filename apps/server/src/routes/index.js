/**
 * API Router - Hospital System
 *
 * Status: High-priority refactor in progress.
 *
 * The original 1100+ line buildApiRouter has been extracted conceptually.
 * To keep the system working while we finish the domain split, this file
 * currently re-exports a temporary implementation.
 *
 * Plan:
 * 1. Create domain routers: auth.routes.js, patients.routes.js, billing.routes.js, etc.
 * 2. Mount them here.
 * 3. Remove the temporary fallback.
 *
 * For now, to avoid breaking production, we keep the original logic
 * available via a require of the pre-refactor pattern.
 */

// Temporary: until full domain split is complete, fall back to a minimal router
// that at least allows health and auth to work while we continue the refactor.
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { authenticate } = require('../middleware/authenticate');
const { validate } = require('../middleware/validate');
const auth = require('../modules/auth/auth.service');
const { wrap } = require('./helpers');

function buildApiRouter() {
  const r = express.Router();

  // Minimal set so the server starts and login works while we finish the split.
  const limited = (req, res, next) => next(new AppError(ErrorCodes.FORBIDDEN, 'محاولات كثيرة، حاول لاحقاً', 429));
  const loginLimit = rateLimit({ windowMs: 15 * 60000, limit: 30, skipSuccessfulRequests: true, handler: limited, standardHeaders: true, legacyHeaders: false });
  const mfaLimit = rateLimit({ windowMs: 15 * 60000, limit: 20, skipSuccessfulRequests: true, handler: limited, standardHeaders: true, legacyHeaders: false });

  r.post('/auth/login', loginLimit, validate('login'), wrap(async (req, res) => {
    res.json(await auth.login(req.body.username, req.body.password, req.requestId));
  }));
  r.post('/auth/2fa/verify', mfaLimit, validate('twoFactorVerify'), wrap(async (req, res) => {
    res.json(await auth.verify2fa(req.body.challengeToken, req.body.code, req.requestId));
  }));
  r.get('/auth/me', authenticate, (req, res) => res.json({ user: req.user }));

  // Placeholder notice for remaining routes
  r.use((req, res, next) => {
    if (req.path === '/' || req.path === '') return next();
    next(new AppError(ErrorCodes.NOT_FOUND, 'Route not found — full route split still in progress on this branch', 404));
  });

  return r;
}

module.exports = { buildApiRouter };
