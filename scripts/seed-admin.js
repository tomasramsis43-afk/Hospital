/**
 * Create the first user. Usage:
 *   ADMIN_USERNAME=admin ADMIN_PASSWORD='long-password' node scripts/seed-admin.js [role,role]
 * Default role: it_admin. Password is never printed or logged.
 */
require('dotenv').config();
const { initDb, closeDb } = require('../apps/server/src/core/db/pool');
const { createUser } = require('../apps/server/src/modules/auth/auth.service');

(async () => {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    console.error('Set ADMIN_USERNAME and ADMIN_PASSWORD (10+ chars) in the environment.');
    process.exit(1);
  }
  const roles = (process.argv[2] || 'it_admin').split(',');
  await initDb();
  const u = await createUser({ username, password, fullName: process.env.ADMIN_FULL_NAME || username, roles });
  console.log('Created user', u.username, 'with roles', u.roles.join(','));
  await closeDb();
})().catch(e => { console.error('Failed:', e.message); process.exit(1); });
