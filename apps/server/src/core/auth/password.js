/**
 * Argon2id hashing. scrypt hashes from earlier releases still verify and are upgraded at login.
 */
const crypto = require('crypto');
const argon2 = require('argon2');

const hashPassword = (password) => argon2.hash(password, { type: argon2.argon2id });

function verifyScrypt(password, stored) {
  const [, n, salt, hash] = stored.split('$');
  const expected = Buffer.from(hash, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'base64'), expected.length, { N: parseInt(n, 10), r: 8, p: 1 });
  return crypto.timingSafeEqual(actual, expected);
}

async function verifyPassword(password, stored) {
  if (String(stored).startsWith('scrypt$')) return verifyScrypt(password, stored);
  return argon2.verify(stored, password);
}

const needsRehash = (stored) => !String(stored).startsWith('$argon2id$');

module.exports = { hashPassword, verifyPassword, needsRehash };
