/**
 * Hospital System - API Server Entry Point
 * Phase 0 Foundation
 */

const { config } = require('./config');
const { logger } = require('./core/logger/logger');
const { eventBus, DomainEvents } = require('./core/events/EventBus');
const { Money } = require('./core/money/Money');
const { AppError, ErrorCodes } = require('./core/errors/AppError');

logger.info('Hospital System starting', {
  env: config.env,
  port: config.port,
  design: 'Luxury Minimal'
});

// Test money handling (NUMERIC style)
logger.debug('Money utilities ready', {
  exampleSum: Money.add('150.50', '49.50')
});

// Domain events ready
eventBus.subscribe(DomainEvents.INVOICE_PAID, (event) => {
  logger.info('Domain event received', { name: event.name, id: event.id });
});

logger.info('Phase 0 Foundation core loaded');
logger.info('Core ready: Config, Logger, Errors, Money, EventBus + Outbox pattern');
logger.info('Next: Database layer + Auth + first modules');
