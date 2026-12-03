/**
 * Minimal HS256 JWT (no external deps)
 */
const crypto = require('crypto');
const { config } = require('../../config');

const DEFAULT_SECRET = 'change-me-in-production-very-long-secret';

function getSecret() {
  const secret = config.security.jwtSecret;
  if (config.env === 'production' && (!secret || secret === DEFAULT_SECRET || secret.length < 32)) {
    throw new Error('JWT_SECRET must be set to a strong value in production');
  }
  return secret;
}

const b64u = (input) => Buffer.from(input).toString('base64url');

function parseExpiry(exp) {
  if (typeof exp === 'number') return exp;
  const m = /^(\d+)([smhd])$/.exec(exp || '8h');
  if (!m) return 8 * 3600;
  const n = parseInt(m[1], 10);
  return n * { s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
}

function signToken(payload, expiresIn = config.security.jwtExpiresIn) {
  const now = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: now, exp: now + parseExpiry(expiresIn) };
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const data = `${head}.${b64u(JSON.stringify(body))}`;
  const sig = crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const [h, p, s] = parts;
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  if (header.alg !== 'HS256') throw new Error('bad alg');
  const expected = crypto.createHmac('sha256', getSecret()).update(`${h}.${p}`).digest();
  const given = Buffer.from(s, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    throw new Error('bad signature');
  }
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) throw new Error('expired');
  return payload;
}

module.exports = { signToken, verifyToken, assertSecret: getSecret };
