/**
 * Structured Logger
 * يخفي البيانات الشخصية الحساسة حسب الخطة
 */

const SENSITIVE_KEYS = ['password', 'nationalId', 'cardNumber', 'cvv', 'token', 'secret'];

function redact(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const copy = Array.isArray(obj) ? [...obj] : { ...obj };
  for (const key of Object.keys(copy)) {
    if (SENSITIVE_KEYS.some(s => key.toLowerCase().includes(s.toLowerCase()))) {
      copy[key] = '[REDACTED]';
    } else if (typeof copy[key] === 'object') {
      copy[key] = redact(copy[key]);
    }
  }
  return copy;
}

const logger = {
  info(message, meta = {}) {
    console.log(JSON.stringify({
      level: 'info',
      message,
      ...redact(meta),
      timestamp: new Date().toISOString()
    }));
  },

  error(message, meta = {}) {
    console.error(JSON.stringify({
      level: 'error',
      message,
      ...redact(meta),
      timestamp: new Date().toISOString()
    }));
  },

  warn(message, meta = {}) {
    console.warn(JSON.stringify({
      level: 'warn',
      message,
      ...redact(meta),
      timestamp: new Date().toISOString()
    }));
  },

  debug(message, meta = {}) {
    if (process.env.NODE_ENV === 'development') {
      console.log(JSON.stringify({
        level: 'debug',
        message,
        ...redact(meta),
        timestamp: new Date().toISOString()
      }));
    }
  }
};

module.exports = { logger };
