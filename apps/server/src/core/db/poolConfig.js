/**
 * Shared pg Pool config. SSL is enabled only for remote hosts (Neon),
 * and certificate verification stays ON unless DB_SSL_INSECURE=true.
 */
function buildPoolConfig() {
  const url = process.env.DATABASE_URL;
  if (url) {
    const isLocal = /@(localhost|127\.0\.0\.1)(:|\/)/.test(url);
    const ssl = isLocal ? false : { rejectUnauthorized: process.env.DB_SSL_INSECURE !== 'true' };
    return { connectionString: url, ssl, max: 10, idleTimeoutMillis: 30000 };
  }
  return {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    database: process.env.DB_NAME || 'hospital',
    user: process.env.DB_USER || 'hospital',
    password: process.env.DB_PASSWORD || '',
    ssl: process.env.DB_SSL === 'true'
      ? { rejectUnauthorized: process.env.DB_SSL_INSECURE !== 'true' } : false,
    max: 10
  };
}
module.exports = { buildPoolConfig };
