/**
 * Hospital System - API Server Entry Point
 * Connected to Neon PostgreSQL
 */

require('dotenv').config();
const { config } = require('./config');
const { logger } = require('./core/logger/logger');
const { eventBus, DomainEvents } = require('./core/events/EventBus');
const { initDb, isDatabaseMock, getPool } = require('./core/db/pool');
const { createApp } = require('./app');
const { assertSecret } = require('./core/auth/token');
const outbox = require('./jobs/outbox-relay');
const { ensureBootstrapAdmin } = require('./modules/auth/auth.service');
const { initCache, closeCache } = require('./core/cache/cache');
const { initRealtime, closeRealtime } = require('./realtime/gateway');
const reportScheduler = require('./jobs/report-scheduler');

async function bootstrap() {
  logger.info('Hospital System starting', {
    env: config.env,
    port: config.port,
    design: 'Luxury Minimal — Quiet Elegance'
  });

  assertSecret();
  if (config.env === 'production' && !process.env.FIELD_ENCRYPTION_KEY) {
    throw new Error('FIELD_ENCRYPTION_KEY is required in production');
  }
  if (config.env === 'production' && !process.env.DATABASE_URL) {
    logger.error('DATABASE_URL is required in production');
    process.exit(1);
  }
  if (config.env === 'production' && !config.security.require2fa) {
    logger.warn('REQUIRE_2FA is off: privileged roles are not forced to enrol two-factor authentication');
  }
  await initDb(config.db);
  await initCache();

  if (isDatabaseMock()) {
    logger.warn('Running with MOCK database');
  } else {
    const pool = getPool();
    const res = await pool.query('SELECT COUNT(*) as tables FROM information_schema.tables WHERE table_schema = \'public\'');
    logger.info('Connected to Neon PostgreSQL', {
      tables: res.rows[0].tables
    });
  }

  await ensureBootstrapAdmin();

  eventBus.subscribe(DomainEvents.INVOICE_PAID, (event) => {
    logger.info('Domain event', { name: event.name, id: event.id });
  });

  // Relay committed events in this process (event-driven, no polling) unless a separate worker is configured.
  // Without it, nothing hears domain events in a single-service deployment and live screens never update.
  if (!isDatabaseMock() && process.env.RUN_WORKER !== 'false') outbox.startInProcess();
  // Patient SMS / WhatsApp: queued from domain events, sent by the dispatcher (provider from MESSAGING_PROVIDER).
  if (!isDatabaseMock() && process.env.RUN_WORKER !== 'false') {
    const messaging = require('./modules/messaging/messaging.service');
    messaging.listen(eventBus);
    messaging.start();
  }
  require('./core/audit/seal').startSealer();
  if (!isDatabaseMock()) {
    const expire = () => require('./modules/organization/organization.service').expireDueAssignments()
      .catch((e) => console.error('assignment expiry failed', e.message));
    expire();
    setInterval(expire, 15 * 60 * 1000).unref();
    reportScheduler.start();
  }

  logger.info('System ready');
  logger.info('Phases 0-10 foundation loaded + Neon connected');

  const app = createApp();
  const server = app.listen(config.port, '0.0.0.0', () => {
    logger.info('HTTP server listening', { port: config.port });
  });
  initRealtime(server);

  const shutdown = () => {
    server.close(async () => {
      await closeRealtime();
      await closeCache();
      if (!isDatabaseMock()) {
        reportScheduler.stop();
        await outbox.drain();
        await getPool().end();
      }
      process.exit(0);
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

bootstrap().catch((err) => {
  logger.error('Failed to start', { message: err.message });
  process.exit(1);
});
