/**
 * Where patient messages go. One provider per deployment, chosen by MESSAGING_PROVIDER:
 *
 *   log      (default) writes the message to the server log and marks it sent. Nothing leaves
 *            the server, so a fresh install or a demo never texts a real patient.
 *   webhook  POSTs {channel, to, body, reference} as JSON to MESSAGING_WEBHOOK_URL, with
 *            "Authorization: Bearer MESSAGING_WEBHOOK_TOKEN" when a token is set. Any SMS or
 *            WhatsApp gateway can sit behind it (a small adapter at the hospital, or a gateway
 *            that accepts this shape). A 2xx answer is success; {"id": "..."} in the body is kept
 *            as the provider's reference.
 *
 * Each provider is { name, live, send({ channel, to, body, reference }) -> { ref } } and throws on failure.
 */
const { logger } = require('../logger/logger');

const TIMEOUT_MS = 10000;

const logProvider = {
  name: 'log',
  live: false,
  async send({ channel, to, body, reference }) {
    logger.info('Patient message (log provider, not sent)', { channel, to: mask(to), reference, length: body.length });
    return { ref: `log-${reference}` };
  }
};

function webhookProvider(url, token) {
  return {
    name: 'webhook',
    live: true,
    async send({ channel, to, body, reference }) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
        body: JSON.stringify({ channel, to, body, reference }),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      const text = await res.text().catch(() => '');
      if (!res.ok) throw new Error(`gateway ${res.status}: ${text.slice(0, 200)}`);
      let ref = null;
      try { ref = JSON.parse(text)?.id ?? null; } catch { /* a plain-text answer is fine */ }
      return { ref: ref == null ? null : String(ref).slice(0, 200) };
    }
  };
}

/** Phone numbers are personal data: logs keep only the last three digits. */
const mask = (phone) => `${'*'.repeat(Math.max(0, String(phone).length - 3))}${String(phone).slice(-3)}`;

let override = null;
function provider() {
  if (override) return override;
  const kind = (process.env.MESSAGING_PROVIDER || 'log').toLowerCase();
  if (kind === 'webhook' && process.env.MESSAGING_WEBHOOK_URL) {
    return webhookProvider(process.env.MESSAGING_WEBHOOK_URL, process.env.MESSAGING_WEBHOOK_TOKEN);
  }
  return logProvider;
}

/** Tests swap in a fake provider; pass null to go back to the configured one. */
function setProvider(p) { override = p; }

module.exports = { provider, setProvider, mask };
