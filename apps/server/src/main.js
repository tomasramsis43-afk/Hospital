/**
 * Hospital System - API Server Entry Point
 */
require('dotenv').config();
const { config } = require('./config');
const { logger } = require('./core/logger/logger');
const { eventBus, DomainEvents } = require('./core/events/EventBus');
const { initDb, closeDb } = require('./core/db/pool');
const { createApp } = require('./app');

async function bootstrap() {
  logger.info('Hospital System starting', { env: config.env, port: config.port });
  await initDb();

  eventBus.subscribe(DomainEvents.INVOICE_PAID, (event) => {
    logger.info('Domain event', { name: event.name, id: event.id });
  });

  const server = createApp().listen(config.port, () => {
    logger.info('API listening', { port: config.port });
  });

  const shutdown = (sig) => {
    logger.info('Shutting down', { signal: sig });
    server.close(async () => { await closeDb(); process.exit(0); });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  logger.error('Failed to start', { message: err.message });
  process.exit(1);
});
