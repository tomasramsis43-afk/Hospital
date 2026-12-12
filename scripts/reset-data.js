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

async function resetAll(client) {
  const { rows } = await client.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`);
  const tables = rows.map((r) => r.tablename).filter((t) => !KEEP.has(t));
  // Audit/payment/ledger tables are protected by append-only triggers (forbid_change),
  // which also block TRUNCATE. Lift them for this transaction only, then restore them.
  const guards = (await client.query(
    `SELECT c.relname AS tbl, t.tgname FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE NOT t.tgisinternal AND p.proname = 'forbid_change'`)).rows;
  for (const g of guards) await client.query(`ALTER TABLE "${g.tbl}" DISABLE TRIGGER "${g.tgname}"`);
  if (tables.length) {
    await client.query(
      `TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
  }
  for (const g of guards) await client.query(`ALTER TABLE "${g.tbl}" ENABLE TRIGGER "${g.tgname}"`);
  // Standalone sequences (MRN, invoice, visit numbers...) are not owned by a column,
  // so RESTART IDENTITY does not reset them.
  const seqs = await client.query(
    `SELECT s.relname FROM pg_class s
       JOIN pg_namespace n ON n.oid = s.relnamespace AND n.nspname = 'public'
      WHERE s.relkind = 'S'
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = s.oid AND d.deptype IN ('a','i'))`);
  for (const r of seqs.rows) await client.query(`ALTER SEQUENCE "${r.relname}" RESTART`);
  const del = await client.query('DELETE FROM users WHERE username <> $1', [KEEP_USERNAME]);
  return { tables, sequences: seqs.rows.map((r) => r.relname), deletedUsers: del.rowCount };
}

async function main() {
  if (process.env.RESET_CONFIRM !== 'DELETE_ALL_DATA') {
    console.error('Refusing to run. Set RESET_CONFIRM=DELETE_ALL_DATA to confirm.');
    process.exit(1);
  }
  // Disables triggers and restarts sequences, so it needs the owner (see init-schema.js).
  const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL required'); process.exit(1); }
  const sslDisabled = /[?&]sslmode=disable/.test(url) || process.env.DATABASE_SSL === 'false';
  const client = new Client({ connectionString: url, ssl: sslDisabled ? false : { rejectUnauthorized: true } });
  await client.connect();
  try {
    await client.query('BEGIN');
    const r = await resetAll(client);
    await client.query('COMMIT');

    console.log(`Truncated ${r.tables.length} tables:`, r.tables.join(', '));
    console.log('Reset sequences:', r.sequences.join(', '));
    console.log(`Deleted ${r.deletedUsers} users (kept "${KEEP_USERNAME}")`);
    console.log('Done. Kept reference tables:', [...KEEP].join(', '));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

module.exports = { resetAll, KEEP };
if (require.main === module) main().catch((e) => { console.error(e.message || e); process.exit(1); });
