/**
 * Public-access guard for the hospital machine.
 *
 * The database and the API live on the hospital machine, and the machine is reachable from
 * the internet only through the Render gateway and its tunnel. When GATEWAY_TOKEN is set:
 *
 *   - requests that carry the gateway token (the Render gateway adds it) are accepted;
 *   - requests made directly from the hospital LAN (a private Host header) are accepted,
 *     so the local screens at http://192.168.100.156:3000 keep working;
 *   - anything else is refused. A request that reaches the machine through the tunnel
 *     without passing through the gateway therefore cannot use the API.
 *
 * Without GATEWAY_TOKEN the guard is disabled (local development and tests).
 */
const crypto = require('crypto');

// localhost, loopback, and the RFC 1918 ranges used by a hospital LAN, with an optional port.
const PRIVATE_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|\[::1\])(?::\d+)?$/i;

const configuredToken = () => String(process.env.GATEWAY_TOKEN || '').trim();

function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function allowedHosts() {
  return String(process.env.GATEWAY_ALLOWED_HOSTS || '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
}

/** True when this request may reach the API of the hospital machine. */
function allowGatewayRequest(req) {
  const expected = configuredToken();
  if (!expected) return true;
  if (tokenMatches(req.headers['x-gateway-token'], expected)) return true;
  const host = String(req.headers.host || '').trim().toLowerCase();
  if (PRIVATE_HOST.test(host)) return true;
  return allowedHosts().includes(host);
}

/** Express middleware: refuse public requests that did not come through the gateway. */
function gatewayGuard() {
  return (req, res, next) => {
    if (allowGatewayRequest(req)) return next();
    return res.status(403).json({
      error: 'FORBIDDEN',
      message: 'الوصول المباشر إلى خادم المستشفى غير مسموح'
    });
  };
}

module.exports = { allowGatewayRequest, gatewayGuard, PRIVATE_HOST };
