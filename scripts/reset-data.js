/**
 * يمسح كل البيانات التشغيلية والافتراضية (مرضى، زيارات، فواتير، خدمات، أسرّة،
 * أدوية، مخزون، موظفين، حسابات تشغيلية...) تمهيدًا لاستيراد البيانات الحقيقية من Excel.
 *
 * يُبقي على: schema_migrations, branches, settings, departments, job_titles,
 * role_catalog, permission_catalog, role_permissions, chart_of_accounts,
 * drug_interactions + مستخدم admin فقط (عشان تقدر تدخل).
 *
 * التشغيل (مدمر ولا يمكن التراجع عنه — خد backup الأول):
 *   RESET_CONFIRM=DELETE_ALL_DATA node scripts/reset-data.js
 */
require('dotenv').config();
const { Client } = require('pg');

const KEEP = new Set([
  'schema_migrations', 'branches', 'settings', 'departments', 'job_titles',
  'role_catalog', 'permission_catalog', 'role_permissions', 'chart_of_accounts',
  'drug_interactions', 'users'
]);
const KEEP_USERNAME = process.env.KEEP_ADMIN_USERNAME || 'admin';

async function main() {
  if (process.env.RESET_CONFIRM !== 'DELETE_ALL_DATA') {
    console.error('Refusing to run. Set RESET_CONFIRM=DELETE_ALL_DATA to confirm.');
    process.exit(1);
  }
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL required'); process.exit(1); }
  const sslDisabled = /[?&]sslmode=disable/.test(url) || process.env.DATABASE_SSL === 'false';
  const client = new Client({ connectionString: url, ssl: sslDisabled ? false : { rejectUnauthorized: false } });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`);
    const tables = rows.map((r) => r.tablename).filter((t) => !KEEP.has(t));

    await client.query('BEGIN');
    if (tables.length) {
      await client.query(
        `TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
    }
    const del = await client.query('DELETE FROM users WHERE username <> $1', [KEEP_USERNAME]);
    await client.query('COMMIT');

    console.log(`Truncated ${tables.length} tables:`, tables.join(', '));
    console.log(`Deleted ${del.rowCount} users (kept "${KEEP_USERNAME}")`);
    console.log('Done. Kept reference tables:', [...KEEP].join(', '));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
