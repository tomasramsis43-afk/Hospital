/**
 * Central Configuration
 * Phase 0 Foundation
 */

const config = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '3000', 10),

  // Database (PostgreSQL)
  db: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    database: process.env.DB_NAME || 'hospital',
    user: process.env.DB_USER || 'hospital',
    password: process.env.DB_PASSWORD || '',
    ssl: process.env.DB_SSL === 'true'
  },

  // Redis
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined
  },

  // Security
  security: {
    jwtSecret: process.env.JWT_SECRET || 'change-me-in-production-very-long-secret',
    jwtExpiresIn: '8h',
    bcryptRounds: 12,          // We will use Argon2id later
    idempotencyHeader: 'Idempotency-Key'
  },

  // Features
  features: {
    multiBranch: true,
    offlineCashier: true,
    fhir: true
  },

  // Localization
  defaultLocale: 'ar',
  supportedLocales: ['ar', 'en'],
  timezone: 'Africa/Cairo'
};

module.exports = { config };
