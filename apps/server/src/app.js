/**
 * Express app - HTTP layer for the Hospital System
 * Foundation: health checks, static screens, patients API
 */
const path = require('path');
const express = require('express');
const { logger } = require('./core/logger/logger');
const { AppError, ErrorCodes } = require('./core/errors/AppError');
const { isDatabaseMock } = require('./core/db/pool');
const patients = require('./modules/patients/patients.service');

function wrap(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (req, res) => res.json({ status: 'ok' }));
  app.get('/health/ready', (req, res) =>
    res.json({ status: 'ready', database: isDatabaseMock() ? 'mock' : 'connected' })
  );

  app.post('/api/patients', wrap(async (req, res) => {
    res.status(201).json(await patients.registerPatient(req.body || {}, null));
  }));
  app.get('/api/patients', wrap(async (req, res) => {
    const { q, mrn, phone, limit } = req.query;
    res.json(await patients.findPatients({ q, mrn, phone, limit: limit ? parseInt(limit, 10) : 20 }));
  }));
  app.get('/api/patients/:id', wrap(async (req, res) => {
    res.json(await patients.getPatientById(req.params.id));
  }));

  app.use(express.static(path.join(__dirname, '../../web')));
  app.get('/', (req, res) => res.redirect('/screens/dashboard/'));

  app.use('/api', (req, res) => {
    res.status(404).json(new AppError(ErrorCodes.NOT_FOUND, 'Route not found', 404).toJSON());
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) return res.status(err.statusCode).json(err.toJSON());
    logger.error('Unhandled error', { message: err.message });
    res.status(500).json(new AppError(ErrorCodes.INTERNAL_ERROR, 'Internal error', 500).toJSON());
  });

  return app;
}

module.exports = { createApp };
