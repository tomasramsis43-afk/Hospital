/**
 * Hospital System - API Server Entry Point
 * Phase 0 Foundation
 */

const { config } = require('./config');
const { logger } = require('./core/logger/logger');
const { eventBus, DomainEvents } = require('./core/events/EventBus');
const { Money } = require('./core/money/Money');
const { initDb } = require('./core/db/pool');

async function bootstrap() {
  logger.info('Hospital System starting', {
    env: config.env,
    port: config.port,
    design: 'Luxury Minimal — Quiet Elegance'
  });

  await initDb(config.db);

  eventBus.subscribe(DomainEvents.INVOICE_PAID, (event) => {
    logger.info('Domain event', { name: event.name, id: event.id });
  });

  logger.info('Phase 0.3 Foundation complete');
  logger.info('Loaded: Config • Logger • Errors • Money • EventBus • DB Pool • Middleware');
  logger.info('Next: Auth module + Patients + Reception screen');
}

bootstrap().catch((err) => {
  logger.error('Failed to start', { message: err.message });
  process.exit(1);
});
