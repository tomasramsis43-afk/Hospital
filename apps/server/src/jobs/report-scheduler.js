const { getPool, isDatabaseMock } = require('../core/db/pool');
const exportsService = require('../modules/report-exports/report-exports.service');

let timer;
async function tick() {
  if (isDatabaseMock()) return;
  const pool = getPool();
  const { rows } = await pool.query(`SELECT s.*,effective_user_roles(u.id) AS roles,u.branch_id FROM report_schedules s JOIN users u ON u.id=s.owner_id WHERE s.is_active=true AND (s.next_run_at IS NULL OR s.next_run_at<=NOW()) ORDER BY s.next_run_at NULLS FIRST LIMIT 10`);
  for (const row of rows) {
    const user = { id: row.owner_id, roles: row.roles || [], branchId: row.branch_id };
    try {
      await exportsService.createExport(row.report_code, { format: row.format, locale: row.locale, filters: row.filters || {} }, user);
      await pool.query(`UPDATE report_schedules SET last_run_at=NOW(),failure_count=0,next_run_at=CASE frequency WHEN 'daily' THEN NOW()+INTERVAL '1 day' WHEN 'weekly' THEN NOW()+INTERVAL '7 days' ELSE NOW()+INTERVAL '1 month' END,updated_at=NOW() WHERE id=$1`, [row.id]);
    } catch (error) {
      await pool.query(`UPDATE report_schedules SET failure_count=failure_count+1,next_run_at=NOW()+INTERVAL '1 hour',updated_at=NOW() WHERE id=$1`, [row.id]);
    }
  }
}
function start() { if (timer || isDatabaseMock()) return; timer = setInterval(() => tick().catch(() => {}), 60 * 1000); timer.unref(); tick().catch(() => {}); }
function stop() { if (timer) clearInterval(timer); timer = null; }
module.exports = { start, stop, tick };
