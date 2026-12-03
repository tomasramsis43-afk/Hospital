/**
 * Money handling. Amounts are decimal strings with two places, calculated in
 * integer piasters (BigInt). No floating point anywhere. The database does the
 * real arithmetic (NUMERIC(14,2)); this class only validates and formats.
 */
const PATTERN = /^-?\d{1,12}(\.\d{1,2})?$/;

function toCents(amount) {
  const s = typeof amount === 'number' ? String(amount) : String(amount ?? '').trim();
  if (s === '') return 0n;
  if (!PATTERN.test(s)) throw new Error('Invalid money amount');
  const neg = s.startsWith('-');
  const [whole, frac = ''] = s.replace('-', '').split('.');
  const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  return neg ? -cents : cents;
}

function fromCents(c) {
  const neg = c < 0n;
  const abs = neg ? -c : c;
  const s = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return neg ? `-${s}` : s;
}

class Money {
  static normalize(amount) { return fromCents(toCents(amount)); }
  static add(a, b) { return fromCents(toCents(a) + toCents(b)); }
  static subtract(a, b) { return fromCents(toCents(a) - toCents(b)); }
  static multiply(a, factor) {
    if (!Number.isInteger(factor)) throw new Error('Factor must be an integer');
    return fromCents(toCents(a) * BigInt(factor));
  }
  static isPositive(a) { return toCents(a) > 0n; }
  static isZero(a) { return toCents(a) === 0n; }
  static equals(a, b) { return toCents(a) === toCents(b); }
  static compare(a, b) { const x = toCents(a); const y = toCents(b); return x < y ? -1 : x > y ? 1 : 0; }
}

module.exports = { Money };
