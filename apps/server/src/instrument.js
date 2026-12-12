/**
 * Sentry bootstrap. Must be the first require in main.js so the SDK can patch express/pg/http.
 * Without SENTRY_DSN it does nothing (local dev, tests).
 * Hospital data is sensitive: no default PII, and request bodies/cookies/auth headers are stripped.
 */
require('dotenv').config();
const Sentry = require('@sentry/node');

const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV || 'development',
    release: process.env.SENTRY_RELEASE || process.env.RENDER_GIT_COMMIT || undefined,
    sendDefaultPii: false,
    tracesSampler: ({ name, attributes }) => {
      const target = String(name || attributes?.['http.target'] || '');
      if (target.includes('/health')) return 0;
      return Number(process.env.SENTRY_TRACES_SAMPLE_RATE) || 0.1;
    },
    beforeSend(event) {
      if (event.request) {
        delete event.request.data;
        delete event.request.cookies;
        delete event.request.query_string;
        if (event.request.headers) {
          delete event.request.headers.authorization;
          delete event.request.headers.cookie;
        }
      }
      if (event.user) event.user = { id: event.user.id };
      return event;
    }
  });
}

module.exports = { Sentry, sentryEnabled: Boolean(dsn) };
