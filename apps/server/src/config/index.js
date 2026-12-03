/**
 * Central Configuration
 * Supports Neon via DATABASE_URL
 */

// Try loading dotenv
try { require('dotenv').config(); } catch (e) {}

const config = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '3000', 10),

  db: {
    // Neon prefers DATABASE_URL
    url: process.env.DATABASE_URL || null,
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    database: process.env.DB_NAME || 'hospital',
    user: process.env.DB_USER || 'hospital',
    password: process.env.DB_PASSWORD || '',
    ssl: process.env.DB_SSL === 'true' || !!process.env.DATABASE_URL
  },

  redis: {
    url: process.env.REDIS_URL || null,
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined
  },

  security: {
    jwtSecret: process.env.JWT_SECRET || 'change-me-in-production-very-long-secret',
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
    mfaChallengeExpiresIn: process.env.MFA_CHALLENGE_EXPIRES_IN || '5m',
    // Mandatory 2FA for privileged roles. Off by default so a fresh install
    // can enrol before the policy starts blocking access.
    require2fa: process.env.REQUIRE_2FA === 'true',
    bcryptRounds: 12,
    idempotencyHeader: 'Idempotency-Key',
    fieldEncryptionConfigured: Boolean(process.env.FIELD_ENCRYPTION_KEY)
  },

  features: {
    multiBranch: true,
    offlineCashier: true,
    fhir: true
  },

  defaultLocale: 'ar',
  supportedLocales: ['ar', 'en'],
  timezone: 'Africa/Cairo'
};

module.exports = { config };
