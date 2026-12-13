/**
 * Security primitives that must work without a database.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
process.env.FIELD_ENCRYPTION_KEY = process.env.FIELD_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString('base64');

const fc = require('../src/core/crypto/fieldCrypto');
const totp = require('../src/core/auth/totp');

test('field encryption round-trips and hides plaintext', () => {
  const nationalId = '29801011234567';
  const sealed = fc.encrypt(nationalId);
  assert.ok(sealed.startsWith('v1:'));
  assert.ok(!sealed.includes(nationalId));
  assert.strictEqual(fc.decrypt(sealed), nationalId);
  assert.strictEqual(fc.decrypt(null), null);
  // Legacy plaintext values are returned unchanged
  assert.strictEqual(fc.decrypt('12345'), '12345');
});

test('blind index is deterministic, keyed and case-trimmed', () => {
  const a = fc.blindIndex('  ABC-123  ');
  const b = fc.blindIndex('ABC-123');
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, fc.blindIndex('ABC-124'));
  assert.ok(!a.includes('ABC'));
  assert.strictEqual(fc.blindIndex(''), null);
});

test('JSON fields and national-id masking', () => {
  const box = fc.encryptJson({ diagnosis: ['سكري', 'ضغط'] });
  assert.deepStrictEqual(fc.decryptJson(box), { diagnosis: ['سكري', 'ضغط'] });
  assert.strictEqual(fc.maskNationalId('29801011234567'), '**********4567');
  assert.strictEqual(fc.maskNationalId('12'), '****');
});

test('TOTP matches RFC 6238 test vector (SHA-1, 6 digits)', () => {
  // Secret for "12345678901234567890", T = 59s -> 94287082 (8 digits) -> 287082
  const secret = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.strictEqual(totp.totp(secret, 59_000), '287082');
  assert.strictEqual(totp.verify(secret, '287082', 0), false, 'counter is time-based, not T=59');
});

test('backup codes are single-use', () => {
  const codes = totp.generateBackupCodes(3);
  const hashes = codes.map(totp.hashCode);
  const left = totp.consumeBackupCode(hashes, codes[1]);
  assert.strictEqual(left.length, 2);
  assert.strictEqual(totp.consumeBackupCode(left, codes[1]), null);
  assert.ok(totp.consumeBackupCode(left, codes[0]));
});

test('otpauth URL is scannable', () => {
  const url = totp.otpauthUrl({ secret: 'JBSWY3DPEHPK3PXP', account: 'admin' });
  assert.ok(url.startsWith('otpauth://totp/'));
  assert.ok(url.includes('secret=JBSWY3DPEHPK3PXP'));
  assert.ok(url.includes('period=30'));
});

test('screens carry no inline scripts, which the CSP would block', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const web = path.join(__dirname, '../../web-react');
  const pages = fs.readdirSync(path.join(web, 'screens')).map((n) => path.join(web, 'screens', n, 'index.html'))
    .concat(path.join(web, 'scripts/shell.html'), path.join(web, 'scripts/public-shell.html'));
  const offenders = pages.filter((p) => fs.existsSync(p)
    && /<script(?![^>]*\ssrc=)[^>]*>|\son[a-z]+=["']/i.test(fs.readFileSync(p, 'utf8')));
  assert.deepStrictEqual(offenders, []);
});
