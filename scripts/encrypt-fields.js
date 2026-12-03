/**
 * One-time backfill: move legacy plaintext national IDs into encrypted columns.
 *
 * Safe to run repeatedly: rows already encrypted are skipped, and the plaintext
 * column is only nulled after the encrypted value has been written.
 *
 * Usage: node scripts/encrypt-fields.js
 */
require('dotenv').config();
const { Client } = require('pg');
const { encrypt, blindIndex } = require('../apps/server/src/core/crypto/fieldCrypto');

const BATCH = 500;

async function run() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false }
  });
  await client.connect();
  let total = 0;
  try {
    for (;;) {
      const { rows } = await client.query(
        `SELECT id, national_id FROM patients
          WHERE national_id IS NOT NULL AND national_id <> ''
            AND national_id_enc IS NULL
          ORDER BY id LIMIT $1`, [BATCH]);
      if (!rows.length) break;
      await client.query('BEGIN');
      for (const row of rows) {
        await client.query(
          `UPDATE patients SET national_id_enc = $2, national_id_bidx = $3,
             national_id = NULL WHERE id = $1`,
          [row.id, encrypt(row.national_id), blindIndex(row.national_id)]);
      }
      await client.query('COMMIT');
      total += rows.length;
      console.log(`encrypted ${total} patients`);
    }
    console.log(`done: ${total} patients encrypted`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('backfill failed:', err.message);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

run();
