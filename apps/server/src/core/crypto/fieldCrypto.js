/**
 * Field-level encryption (AES-256-GCM) + deterministic blind index.
 *
 * Why: the plan requires national ID and diagnosis to be encrypted at the
 * application layer, while exact-match duplicate detection must still work.
 * A blind index (HMAC-SHA256) gives us equality search without decrypting rows.
 *
 * Key material:
 *   FIELD_ENCRYPTION_KEY (recommended, 32+ chars / 64 hex / base64)
 *   falls back to a key derived from JWT_SECRET in development only.
 */
const crypto = require('crypto');
const { config } = require('../../config');

const VERSION = 'v1';
const BLIND_CONTEXT = 'hospital-blind-index-v1';
let cachedKey = null;

function keyFromEnv() {
  const raw = process.env.FIELD_ENCRYPTION_KEY;
  if (raw && raw.length >= 16) {
    if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
    try {
      const b = Buffer.from(raw, 'base64');
      if (b.length === 32) return b;
    } catch (e) { /* not base64 */ }
    return crypto.createHash('sha256').update(raw).digest();
  }
  if (config.env === 'production') {
    throw new Error('FIELD_ENCRYPTION_KEY is required in production');
  }
  return crypto.createHash('sha256')
    .update(`${config.security.jwtSecret}:${BLIND_CONTEXT}`).digest();
}

function key() {
  if (!cachedKey) cachedKey = keyFromEnv();
  return cachedKey;
}

function encrypt(plain) {
  if (plain === null || plain === undefined || plain === '') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSION}:${iv.toString('base64url')}:${tag.toString('base64url')}:${data.toString('base64url')}`;
}

function decrypt(value) {
  if (!value) return null;
  const parts = String(value).split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) return value; // legacy plaintext
  const [, iv, tag, data] = parts;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  } catch (e) {
    throw new Error('field decryption failed: wrong FIELD_ENCRYPTION_KEY?');
  }
}

function blindIndex(value) {
  if (value === null || value === undefined || value === '') return null;
  return crypto.createHmac('sha256', key())
    .update(`${BLIND_CONTEXT}:${String(value).trim()}`).digest('base64url');
}

function encryptJson(obj) {
  return obj === null || obj === undefined ? null : encrypt(JSON.stringify(obj));
}

function decryptJson(value) {
  if (!value) return null;
  try { return JSON.parse(decrypt(value)); } catch (e) { return null; }
}

const maskNationalId = (id) => {
  if (!id) return null;
  const s = String(id);
  return s.length <= 4 ? '****' : `${'*'.repeat(Math.max(0, s.length - 4))}${s.slice(-4)}`;
};

module.exports = { encrypt, decrypt, blindIndex, encryptJson, decryptJson, maskNationalId };
