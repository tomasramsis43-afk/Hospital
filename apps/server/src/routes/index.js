/**
 * API Router - Hospital System
 * Routes are registered in parts for maintainability.
 * Future: convert each part into domain routers (auth.routes.js, patients.routes.js, ...)
 */
const express = require('express');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { registerPart1 } = require('./part1');
const { registerPart2 } = require('./part2');
const { registerPart3 } = require('./part3');

function buildApiRouter() {
  const r = express.Router();
  registerPart1(r);
  registerPart2(r);
  registerPart3(r);
  r.use((req, res, next) => next(new AppError(ErrorCodes.NOT_FOUND, 'Route not found', 404)));
  return r;
}

module.exports = { buildApiRouter };
