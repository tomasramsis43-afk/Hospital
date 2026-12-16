/**
 * Data repair, NOT run automatically: close clinic visits left open in the queue from earlier days.
 *
 * Before the queue was limited to today, open clinic visits were never closed and kept filling the queue.
 * The queue now shows only today's visits, so these rows no longer show; this script closes them so the
 * data matches. A visit is stale when its queue day (queued_at, else opened_at, Cairo time) is before today,
 * it is still open, and it is a clinic or follow-up visit (ER and inpatient stays are left alone) in
 * waiting, called or in_service. Visits awaiting payment are left alone: they join the queue when paid.
 * Each closed visit gets status 'completed', queue_status 'done', closed_at now, and one audit row.
 *
 * Usage:
 *   node scripts/repair/close-stale-queue-visits.js            # dry run: counts by branch and clinic
 *   node scripts/repair/close-stale-queue-visits.js --apply    # close them (one transaction)
 */
require('dotenv').config();
const { Client } = require('pg');
const { BUSINESS_TIME_ZONE } = require('../../apps/server/src/core/time/businessDay');

const STALE = `status = 'open'
  AND COALESCE(visit_type, 'clinic') IN ('clinic', 'followup')
  AND queue_status IN ('waiting', 'called', 'in_service')
  AND (COALESCE(queued_at, opened_at) AT TIME ZONE '${BUSINESS_TIME_ZONE}')::date
      < (NOW() AT TIME ZONE '${BUSINESS_TIME_ZONE}')::date`;

async function run() {
  const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const apply = process.argv.includes('--apply');
  const sslDisabled = /[?&]sslmode=disable/.test(url) || process.env.DATABASE_SSL === 'false';
  const client = new Client({ connectionString: url, ssl: sslDisabled ? false : { rejectUnauthorized: true } });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT branch_id, COALESCE(specialty, '—') AS specialty, queue_status, COUNT(*)::int AS n
         FROM visits WHERE ${STALE} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`);
    console.table(rows);
    const total = rows.reduce((s, r) => s + r.n, 0);
    if (!apply) {
      console.log(`${total} stale open visit(s). Dry run: nothing changed. Re-run with --apply to close them.`);
      return;
    }
    await client.query('BEGIN');
    const closed = await client.query(
      `UPDATE visits SET status = 'completed', queue_status = 'done', closed_at = NOW()
        WHERE ${STALE} RETURNING id, branch_id, queue_status`);
    await client.query(
      `INSERT INTO audit_log (actor_id, actor_name, action, entity, entity_id, after_data, branch_id)
       SELECT NULL, 'repair script', 'visit.close_stale', 'visit', id::text, '{"status":"completed","reason":"stale queue"}'::jsonb, branch_id
         FROM unnest($1::int[], $2::int[]) AS t(id, branch_id)`,
      [closed.rows.map((r) => r.id), closed.rows.map((r) => r.branch_id)]);
    await client.query('COMMIT');
    console.log(`Closed ${closed.rowCount} stale open visit(s).`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

run().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
