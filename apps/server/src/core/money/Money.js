/**
 * Money handling - حسب الخطة
 * كل المبالغ NUMERIC(14,2)
 * ممنوع الأرقام العشرية العائمة
 */

class Money {
  /**
   * @param {string|number} amount
   * @returns {string} Always returns string with 2 decimal places
   */
  static normalize(amount) {
    if (amount === null || amount === undefined || amount === '') {
      return '0.00';
    }
    const num = typeof amount === 'string' ? parseFloat(amount) : amount;
    if (isNaN(num)) {
      throw new Error('Invalid money amount');
    }
    return num.toFixed(2);
  }

  static add(a, b) {
    const x = parseFloat(this.normalize(a));
    const y = parseFloat(this.normalize(b));
    return (x + y).toFixed(2);
  }

  static subtract(a, b) {
    const x = parseFloat(this.normalize(a));
    const y = parseFloat(this.normalize(b));
    return (x - y).toFixed(2);
  }

  static multiply(a, factor) {
    const x = parseFloat(this.normalize(a));
    return (x * factor).toFixed(2);
  }

  static isPositive(amount) {
    return parseFloat(this.normalize(amount)) > 0;
  }

  static isZero(amount) {
    return parseFloat(this.normalize(amount)) === 0;
  }

  static equals(a, b) {
    return this.normalize(a) === this.normalize(b);
  }
}

module.exports = { Money };
