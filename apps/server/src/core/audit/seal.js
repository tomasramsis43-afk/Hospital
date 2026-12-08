const { getPool, isDatabaseMock } = require('../db/pool');
const { logger } = require('../logger/logger');

const INTERVAL_MS = 60 * 1000;

// Seals new audit_log and access_log rows into the hash chain (see migration 0063).
async function sealPending({ full = false } = {}) {
  const { rows } = await getPool().query('SELECT seal_audit_log(5000, $1) AS sealed', [full]);
  return rows[0].sealed;
}

// Seals everything pending (a full pass when asked), then walks the whole chain.
async function verifyChain({ full = false } = {}) {
  let sealed = 0;
  for (let n = await sealPending({ full }); n > 0; n = await sealPending({ full })) {
    sealed += n;
    if (n < 5000) break;
  }
  const { rows } = await getPool().query('SELECT * FROM verify_audit_chain(0)');
  const r = rows[0];
  return {
    ok: r.ok,
    checked: Number(r.checked),
    brokenSeq: r.broken_seq == null ? null : Number(r.broken_seq),
    reason: r.reason,
    headSeq: r.head_seq == null ? null : Number(r.head_seq),
    // Copy this value somewhere the database admin cannot edit (print it, email it).
    // Comparing it later proves the chain was not rewritten from the start.
    headHash: r.head_hash,
    sealedNow: sealed
  };
}

function startSealer() {
  if (isDatabaseMock()) return;
  const tick = () => sealPending().catch((e) => logger.error('audit sealing failed', { error: e.message }));
  tick();
  setInterval(tick, INTERVAL_MS).unref();
}

module.exports = { sealPending, verifyChain, startSealer };
