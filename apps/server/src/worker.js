/**
 * Standalone outbox worker. Set RUN_WORKER=false on the API service when deploying it.
 */
require('dotenv').config();
const { config } = require('./config');
const { logger } = require('./core/logger/logger');
const { initDb, getPool, isDatabaseMock } = require('./core/db/pool');
const { drain } = require('./jobs/outbox-relay');

const POLL_MS = 5000;

async function start() {
  await initDb(config.db);
  if (isDatabaseMock()) throw new Error('Worker requires a database');

  let stopping = false;
  let timer;
  const tick = async () => {
    await drain();
    if (!stopping) timer = setTimeout(tick, POLL_MS);
  };
  process.once('SIGTERM', async () => {
    stopping = true;
    clearTimeout(timer);
    await drain();
    await getPool().end();
    process.exit(0);
  });

  logger.info('Worker started');
  await tick();
}

start().catch((err) => {
  logger.error('Worker failed to start', { error: err.message });
  process.exit(1);
});
