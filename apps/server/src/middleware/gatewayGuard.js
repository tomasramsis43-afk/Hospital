/**
 * Public-access guard for the hospital machine.
 *
 * When LOCAL_API_GUARD=true (set only on the hospital machine), the API accepts:
 *   - requests that carry the gateway token (the Render gateway adds it);
 *   - requests made directly from the hospital LAN (a private Host header), so the local
 *     screens at http://192.168.100.156:3000 keep working;
 * and refuses anything else. A request that reaches the machine through the tunnel without
 * passing through the gateway therefore cannot use the API, even if it spoofs a private Host
 * header: any request that carries proxy forwarding headers is treated as external.
 *
 * GATEWAY_TOKEN is the shared secret. It is also set on Render, so the guard is deliberately
 * switched by a separate flag: a normal server started with GATEWAY_TOKEN but without
 * LOCAL_API_GUARD=true (for example during a rollback) stays open exactly as before.
 */
const crypto = require('crypto');

// localhost, loopback, and the RFC 1918 ranges used by a hospital LAN, with an optional port.
const PRIVATE_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|\[::1\])(?::\d+)?$/i;

const guardEnabled = () => String(process.env.LOCAL_API_GUARD || '').trim().toLowerCase() === 'true';
const configuredToken = () => String(process.env.GATEWAY_TOKEN || '').trim();

// A reverse proxy (Tailscale Funnel, the Render gateway, nginx) marks the request with at least
// one of these. The original Host header is not trustworthy: a public visitor could send
// "Host: 192.168.1.10" and pretend to be on the hospital LAN. Forwarding headers are added by
// the proxy itself and cannot be removed by the visitor, so they identify a tunnel request.
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'forwarded'];
const cameThroughProxy = (req) => PROXY_HEADERS.some((name) => Boolean(req.headers[name]));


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
  if (!guardEnabled()) return true;
  const expected = configuredToken();
  if (expected && tokenMatches(req.headers['x-gateway-token'], expected)) return true;
  // Through the tunnel without the token: refuse, even when the visitor spoofs a private Host.
  if (cameThroughProxy(req)) return false;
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
