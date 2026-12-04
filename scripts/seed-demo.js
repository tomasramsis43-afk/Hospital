/**
 * Seeds demo users after migrations (idempotent).
 * Run: npm run db:seed
 */
require('dotenv').config();
const { Client } = require('pg');
const { hashPassword } = require('../apps/server/src/core/auth/password');

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL required');
    process.exit(1);
  }
  const sslDisabled = /[?&]sslmode=disable/.test(url) || process.env.DATABASE_SSL === 'false';
  const client = new Client({
    connectionString: url,
    ssl: sslDisabled ? false : { rejectUnauthorized: false }
  });
  await client.connect();
  try {
    const adminPass = process.env.ADMIN_PASSWORD || 'Admin12345678';
    const staff = [
      ['admin', adminPass, 'مدير النظام', ['super_admin']],
      ['reception', 'Reception1234', 'موظف استقبال', ['reception']],
      ['cashier', 'Cashier123456', 'موظف خزنة', ['cashier']],
      ['doctor', 'Doctor1234567', 'طبيب باطنة', ['doctor']]
    ];
    for (const [username, password, fullName, roles] of staff) {
      const { rows } = await client.query('SELECT id FROM users WHERE username = $1', [username]);
      if (rows[0]) {
        console.log('Exists', username);
        continue;
      }
      const hash = await hashPassword(password);
      await client.query(
        `INSERT INTO users (username, password_hash, full_name, roles, branch_id)
         VALUES ($1,$2,$3,$4::text[],1)`,
        [username, hash, fullName, roles]
      );
      console.log('Created', username, '/', password);
    }
    console.log('Seed complete — login at /screens/login/');
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
