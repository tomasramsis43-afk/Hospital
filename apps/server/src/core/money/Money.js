/**
 * Money handling — per the plan: amounts are exact (NUMERIC(14,2) in the DB),
 * never floating point. All arithmetic here is on integer cents (BigInt).
 * Values travel as strings with exactly 2 decimals.
 */
const { AppError, ErrorCodes } = require('../errors/AppError');

const STRICT = /^-?\d{1,12}(\.\d{1,2})?$/;
const MAX_CENTS = 99999999999999n; // NUMERIC(14,2) upper bound

function toCents(amount) {
  if (amount === null || amount === undefined || amount === '') return 0n;
  let c;
  if (typeof amount === 'number') {
    if (!Number.isFinite(amount)) throw new Error('Invalid money amount');
    c = BigInt(Math.round(amount * 100)); // numbers: round once at the boundary
  } else if (typeof amount === 'string' && STRICT.test(amount.trim())) {
    const s = amount.trim();
    const neg = s.startsWith('-');
    const [i, f = ''] = s.replace('-', '').split('.');
    c = BigInt(i) * 100n + BigInt(f.padEnd(2, '0'));
    if (neg) c = -c;
  } else {
    throw new Error('Invalid money amount');
  }
  if (c > MAX_CENTS || c < -MAX_CENTS) throw new Error('Invalid money amount');
  return c;
}

function fromCents(c) {
  const neg = c < 0n;
  const a = neg ? -c : c;
  const s = `${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
  return neg ? `-${s}` : s;
}

class Money {
  static normalize(amount) { return fromCents(toCents(amount)); }
  static add(a, b) { return fromCents(toCents(a) + toCents(b)); }
  static subtract(a, b) { return fromCents(toCents(a) - toCents(b)); }
  /** factor may be fractional (e.g. 0.2); result rounded half-up to the cent. */
  static multiply(a, factor) {
    const f = BigInt(Math.round(Number(factor) * 1e6));
    const p = toCents(a) * f;
    const half = p < 0n ? -500000n : 500000n;
    return fromCents((p + half) / 1000000n);
  }
  static isPositive(a) { return toCents(a) > 0n; }
  static isZero(a) { return toCents(a) === 0n; }
  static equals(a, b) { return toCents(a) === toCents(b); }
  static compare(a, b) { const x = toCents(a), y = toCents(b); return x < y ? -1 : x > y ? 1 : 0; }

  /**
   * Strict parser for API input: must be a plain decimal string/number,
   * max 2 decimals, no exponent. field = name for the error message.
   * opts.allowZero for balances; otherwise the amount must be > 0.
   */
  static parseInput(value, field = 'المبلغ', { allowZero = false } = {}) {
    const bad = () => new AppError(ErrorCodes.VALIDATION_ERROR, `${field} غير صحيح`, 400);
    if (typeof value !== 'string' && typeof value !== 'number') throw bad();
    const s = String(value).trim();
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) throw bad(); // also rejects negatives and exponents
    const c = toCents(s);
    if (c === 0n && !allowZero) throw bad();
    return fromCents(c);
  }
}

module.exports = { Money };
