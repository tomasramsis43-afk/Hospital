/**
 * Render gateway — the public entry point while the database stays on the hospital machine.
 *
 * This process has no database connection and stores no patient data. It serves the built
 * screens from the deployment and forwards every API call, event stream and socket upgrade
 * to LOCAL_ORIGIN, an HTTPS tunnel to apps/server/src/main.js on the hospital machine:
 *
 *   browser → https://<service>.onrender.com (this gateway) → Cloudflare Tunnel → hospital machine
 *
 * Environment:
 *   LOCAL_ORIGIN   required, e.g. https://hospital.example.com (no trailing slash)
 *   GATEWAY_TOKEN  shared secret added to every forwarded request; the local server refuses
 *                  public requests that do not carry it (see middleware/gatewayGuard.js)
 *   PORT           defaults to 10000 (Render sets it)
 */
require('dotenv').config();
const http = require('http');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const httpProxy = require('http-proxy');

const PORT = parseInt(process.env.PORT || '10000', 10);
const LOCAL_ORIGIN = String(process.env.LOCAL_ORIGIN || '').trim().replace(/\/+$/, '');
const GATEWAY_TOKEN = String(process.env.GATEWAY_TOKEN || '').trim();

if (!LOCAL_ORIGIN) {
  console.error('[gateway] LOCAL_ORIGIN is required (the HTTPS tunnel URL of the hospital machine)');
  process.exit(1);
}

let target;
try {
  target = new URL(LOCAL_ORIGIN);
} catch (e) {
  console.error('[gateway] LOCAL_ORIGIN is not a valid URL');
  process.exit(1);
}
if (!['http:', 'https:'].includes(target.protocol)) {
  console.error('[gateway] LOCAL_ORIGIN must start with https:// (or http:// for local testing)');
  process.exit(1);
}
if (process.env.NODE_ENV === 'production' && target.protocol !== 'https:') {
  console.error('[gateway] LOCAL_ORIGIN must be https:// in production');
  process.exit(1);
}

// Requests that belong to the API server on the hospital machine. Everything else in this
// deployment is a static file (the screens) and is served from here.
const PROXY_PREFIXES = ['/api', '/socket.io', '/health', '/openapi.yaml'];
const isProxied = (pathname) => PROXY_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'));

const proxy = httpProxy.createProxyServer({
  target: LOCAL_ORIGIN,
  // Cloudflare routes a tunnel request by its Host header, so it must be the tunnel hostname
  // (e.g. hospital.example.com), not the onrender.com address the browser used. The gateway
  // token — not the Host header — is what lets the hospital machine accept the request.
  changeOrigin: true,
  xfwd: false,
  secure: true,
  ws: true,
  proxyTimeout: 0,
  timeout: 0
});

// Forward the real visitor identity and the token. Render already terminated TLS, so the
// hospital machine must not see the gateway's address as the client for every request.
function forwardHeaders(proxyReq, req) {
  if (GATEWAY_TOKEN) proxyReq.setHeader('x-gateway-token', GATEWAY_TOKEN);
  const firstForwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = firstForwarded || req.socket.remoteAddress || '';
  if (ip) {
    proxyReq.setHeader('x-forwarded-for', ip);
    proxyReq.setHeader('x-real-ip', ip);
  }
  proxyReq.setHeader('x-forwarded-proto', 'https');
  proxyReq.setHeader('x-forwarded-host', req.headers.host || '');
}
proxy.on('proxyReq', forwardHeaders);
proxy.on('proxyReqWs', forwardHeaders);

const OFFLINE_MESSAGE = 'جهاز المستشفى غير متصل الآن. تأكد من تشغيل الخادم والاتصال بالإنترنت ثم حاول مرة أخرى.';

proxy.on('error', (err, req, res) => {
  // A websocket error arrives with a raw socket rather than an Express response.
  if (!res || typeof res.writeHead !== 'function') {
    if (res && typeof res.destroy === 'function') res.destroy();
    console.error('[gateway] local server unreachable (socket):', err.message);
    return;
  }
  console.error('[gateway] local server unreachable:', err.message);
  if (res.headersSent) {
    res.end();
    return;
  }
  const pathname = String(req.url || '').split('?')[0];
  if (isProxied(pathname) && pathname !== '/health') {
    res.writeHead(503, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify({ error: 'LOCAL_SERVER_OFFLINE', message: OFFLINE_MESSAGE }));
    return;
  }
  res.writeHead(502, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
<title>جهاز المستشفى غير متصل</title>
<body style="font:16px system-ui;padding:40px;max-width:640px;margin:auto;line-height:1.7">
<h1 style="font-size:22px">جهاز المستشفى غير متصل</h1>
<p>${OFFLINE_MESSAGE}</p>
<p style="color:#666">The hospital machine is offline. Data is never stored on this gateway.</p>
</body></html>`);
});

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

// Same headers as the hospital API (apps/server/src/app.js).
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      scriptSrc: ["'self'", "'unsafe-inline'"],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null
    }
  },
  frameguard: { action: 'deny' },
  referrerPolicy: { policy: 'no-referrer' },
  hsts: { maxAge: 31536000, includeSubDomains: true }
}));
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  next();
});

// Render health check: answers even while the hospital machine is offline, so Render can
// start this service independently. The screens themselves show the offline message.
app.get('/healthz', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ status: 'ok', gateway: 'render', local: 'configured' });
});

// Everything the API owns goes to the hospital machine. This is a prefix check, not an
// app.use('/api') mount, because Express would strip the mount path before forwarding.
app.use((req, res, next) => {
  const pathname = String(req.url || '').split('?')[0];
  if (!isProxied(pathname)) return next();
  return proxy.web(req, res);
});

// Screens are built into apps/web-react/dist; apps/web holds the shared shell assets.
const staticCache = (res, file) => {
  res.setHeader('Cache-Control', /[\\/]react-assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache');
};
app.use(express.static(path.join(__dirname, '../../web-react/dist'), { index: 'index.html', setHeaders: staticCache }));
app.use(express.static(path.join(__dirname, '../../web'), { setHeaders: staticCache }));
app.get('/', (req, res) => res.redirect('/screens/login/'));
app.use((req, res) => res.status(404).type('text/plain; charset=utf-8').send('Not found'));

const server = http.createServer(app);
// Event streams live for hours; heartbeats are sent every 20s. Do not let Node time them out.
server.requestTimeout = 0;
server.timeout = 0;
server.headersTimeout = 66000;
server.keepAliveTimeout = 75000;

server.on('upgrade', (req, socket, head) => {
  const pathname = String(req.url || '').split('?')[0];
  if (pathname !== '/socket.io' && !pathname.startsWith('/socket.io/')) {
    socket.destroy();
    return;
  }
  proxy.ws(req, socket, head);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[gateway] listening on ${PORT}; forwarding /api to ${target.origin}`);
});

const shutdown = () => {
  proxy.close();
  server.close(() => process.exit(0));
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
