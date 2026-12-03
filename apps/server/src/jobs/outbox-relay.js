const { getPool, withTransaction } = require('../core/db/pool');
const { eventBus } = require('../core/events/EventBus');
const { logger } = require('../core/logger/logger');

const MAX_ATTEMPTS = 5;
const RETRY_MS = 30000;

let inProcess = false;
let draining = null;
let again = false;
let retryTimer = null;

// Must run on the same client as the data change so both commit or neither does
function enqueue(client, name, payload) {
  return client.query('INSERT INTO outbox (event_name, payload) VALUES ($1, $2)', [name, JSON.stringify(payload)]);
}

function relayOne(skip) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM outbox WHERE status = 'pending' AND NOT (id = ANY($1::int[]))
       ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`, [skip]);
    const row = rows[0];
    if (!row) return null;
    try {
      await eventBus.publish(row.event_name, row.payload, { id: `outbox_${row.id}` });
      await client.query("UPDATE outbox SET status = 'processed', processed_at = NOW() WHERE id = $1", [row.id]);
      logger.info('Event delivered', { event: row.event_name, outboxId: row.id });
      return { id: row.id, ok: true };
    } catch (err) {
      const attempts = row.attempts + 1;
      const status = attempts >= MAX_ATTEMPTS ? 'dead' : 'pending';
      await client.query('UPDATE outbox SET attempts = $2, status = $3, last_error = $4 WHERE id = $1',
        [row.id, attempts, status, String(err.message)]);
      logger.error('Event delivery failed', { event: row.event_name, outboxId: row.id, attempts, error: err.message });
      return { id: row.id, ok: false, retry: status === 'pending' };
    }
  });
}

async function relayPending() {
  const failed = [];
  let retry = false;
  let result;
  while ((result = await relayOne(failed))) {
    if (!result.ok) failed.push(result.id);
    retry = retry || Boolean(result.retry);
  }
  return retry;
}

function drain() {
  if (draining) {
    again = true;
    return draining;
  }
  draining = (async () => {
    let retry = false;
    try {
      do {
        again = false;
        retry = await relayPending();
      } while (again);
    } catch (err) {
      logger.error('Outbox relay error', { error: err.message });
      retry = true;
    }
    draining = null;
    if (retry && !retryTimer) {
      retryTimer = setTimeout(() => { retryTimer = null; drain(); }, RETRY_MS);
      retryTimer.unref();
    }
  })();
  return draining;
}

// No idle polling inside the API process, so Neon can suspend when there is no traffic
function startInProcess() {
  inProcess = true;
  return drain();
}

function notify() {
  if (inProcess) drain();
}

module.exports = { enqueue, drain, notify, startInProcess };
