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
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined
  },

  security: {
    jwtSecret: process.env.JWT_SECRET || 'dev-only-insecure-secret-change-me',
    jwtExpiresIn: '8h',
    bcryptRounds: 12,
    idempotencyHeader: 'Idempotency-Key'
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

if (config.env === 'production' &&
    (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
  throw new Error('JWT_SECRET must be set (32+ chars) in production');
}

module.exports = { config };
