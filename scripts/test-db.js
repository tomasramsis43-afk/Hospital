/**
 * Test Neon / PostgreSQL connection
 * Usage: node scripts/test-db.js
 * Make sure .env has DATABASE_URL
 */

try { require('dotenv').config(); } catch (e) {}

async function test() {
  console.log('Testing database connection...\n');

  if (!process.env.DATABASE_URL && !process.env.DB_HOST) {
    console.log('❌ No DATABASE_URL or DB_HOST found in environment.');
    console.log('');
    console.log('Steps:');
    console.log('1. Create a free project on https://neon.tech');
    console.log('2. Copy the connection string');
    console.log('3. Create a file named .env in the project root:');
    console.log('   DATABASE_URL=postgresql://user:pass@ep-xxxx.region.aws.neon.tech/neondb?sslmode=require');
    console.log('4. Run: npm install pg dotenv');
    console.log('5. Run this script again');
    process.exit(1);
  }

  try {
    const { Pool } = require('pg');
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false }
    });

    const res = await pool.query('SELECT NOW() as now, current_database() as db, version() as version');
    console.log('✅ Connected successfully to Neon!');
    console.log('Database:', res.rows[0].db);
    console.log('Time:', res.rows[0].now);
    console.log('Version:', res.rows[0].version.split(',')[0]);
    await pool.end();
  } catch (err) {
    console.error('❌ Connection failed:', err.message);
    process.exit(1);
  }
}

test();
