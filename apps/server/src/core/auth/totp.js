/**
 * RFC 6238 TOTP (SHA-1, 6 digits, 30 s) with zero runtime dependencies.
 * Also issues one-time backup codes for lost-authenticator recovery.
 */
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const DIGITS = 6;
const PERIOD = 30;

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

const generateSecret = () => base32Encode(crypto.randomBytes(20));

function hotp(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const code = ((mac[offset] & 0x7f) << 24) | ((mac[offset + 1] & 0xff) << 16)
    | ((mac[offset + 2] & 0xff) << 8) | (mac[offset + 3] & 0xff);
  return String(code % 10 ** DIGITS).padStart(DIGITS, '0');
}

const totp = (secret, at = Date.now()) => hotp(secret, Math.floor(at / 1000 / PERIOD));

/** The time step the code belongs to (within +/- window steps of now), or null when it matches none. */
function matchStep(secret, token, window = 1) {
  const candidate = String(token || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(candidate)) return null;
  const counter = Math.floor(Date.now() / 1000 / PERIOD);
  let step = null;
  for (let i = -window; i <= window; i++) {
    const expected = hotp(secret, counter + i);
    // Every step is compared, so the time taken does not reveal which one matched.
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(candidate))) step = counter + i;
  }
  return step;
}

const verify = (secret, token, window = 1) => matchStep(secret, token, window) !== null;

function otpauthUrl({ secret, account, issuer = 'Specialized Hospital' }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: String(PERIOD)
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

const hashCode = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');

function generateBackupCodes(count = 10) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5, 10)}`);
  }
  return codes;
}

function consumeBackupCode(stored, code) {
  const hashes = Array.isArray(stored) ? stored : [];
  const idx = hashes.indexOf(hashCode(String(code).toUpperCase().trim()));
  if (idx < 0) return null;
  const left = hashes.slice(0, idx).concat(hashes.slice(idx + 1));
  return left;
}

module.exports = {
  generateSecret, totp, verify, matchStep, otpauthUrl,
  generateBackupCodes, hashCode, consumeBackupCode, base32Encode, base32Decode
};
