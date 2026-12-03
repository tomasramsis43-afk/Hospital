/**
 * CSSD — sterile tray tracking. Cycles are append-only; a tray is usable only if its latest cycle
 * passed, has not expired by the surgery time, and has not been used in another surgery since.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التعقيم يحتاج قاعدة بيانات', 503);
}

const conflict = (message) => new AppError(ErrorCodes.CONFLICT, message, 409);

async function listTrays(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT t.id, t.code, t.name, c.method, c.result, c.cycled_at AS "cycledAt", c.expires_at AS "expiresAt",
       CASE
         WHEN c.id IS NULL OR c.result = 'failed' THEN 'not_sterile'
         WHEN EXISTS (SELECT 1 FROM surgery_trays st JOIN surgeries s ON s.id = st.surgery_id
                       WHERE st.cycle_id = c.id AND s.status IN ('in_progress', 'completed')) THEN 'used'
         WHEN c.expires_at <= NOW() THEN 'expired'
         ELSE 'sterile'
       END AS status
     FROM sterile_trays t
     LEFT JOIN LATERAL (SELECT * FROM sterilization_cycles WHERE tray_id = t.id ORDER BY id DESC LIMIT 1) c ON true
     WHERE t.branch_id = $1 ORDER BY t.code`, [user.branchId]);
  return rows;
}

async function createTray({ code, name }, user) {
  requireDb();
  try {
    return await withTransaction(async (client) => {
      const { rows } = await client.query(
        'INSERT INTO sterile_trays (code, name, branch_id) VALUES ($1,$2,$3) RETURNING id, code, name',
        [code, name, user.branchId]);
      await audit.record(client, { user, action: 'cssd.tray.create', entity: 'tray', entityId: rows[0].id, after: { code } });
      return rows[0];
    }, user);
  } catch (err) {
    if (err.code === '23505') throw conflict('كود الطقم مستخدم');
    throw err;
  }
}

async function lockTray(client, trayId, user) {
  const { rows } = await client.query(
    'SELECT id FROM sterile_trays WHERE id = $1 AND branch_id = $2 FOR UPDATE', [trayId, user.branchId]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الطقم غير موجود', 404);
}

async function recordCycle(trayId, { method, result, validDays }, user) {
  requireDb();
  return withTransaction(async (client) => {
    await lockTray(client, trayId, user);
    const { rows } = await client.query(
      `INSERT INTO sterilization_cycles (tray_id, method, result, expires_at, operator_id)
       VALUES ($1,$2,$3, NOW() + make_interval(days => $4), $5)
       RETURNING id, method, result, expires_at AS "expiresAt"`,
      [trayId, method, result, validDays, user.id]);
    await audit.record(client, { user, action: 'cssd.cycle', entity: 'tray', entityId: trayId, after: { method, result } });
    return rows[0];
  }, user);
}

async function usableCycle(client, trayId, surgery, user) {
  await lockTray(client, trayId, user);
  const { rows } = await client.query(
    'SELECT * FROM sterilization_cycles WHERE tray_id = $1 ORDER BY id DESC LIMIT 1', [trayId]);
  const cycle = rows[0];
  if (!cycle || cycle.result !== 'passed') throw conflict('الطقم غير معقم');
  const needed = Math.max(Date.now(), new Date(surgery.scheduled_at).getTime());
  if (new Date(cycle.expires_at).getTime() <= needed) throw conflict('تنتهي صلاحية التعقيم قبل موعد العملية');
  const used = await client.query(
    `SELECT 1 FROM surgery_trays st JOIN surgeries s ON s.id = st.surgery_id
      WHERE st.cycle_id = $1 AND s.id <> $2 AND s.status IN ('in_progress', 'completed')`, [cycle.id, surgery.id]);
  if (used.rows[0]) throw conflict('الطقم استُخدم ويحتاج إعادة تعقيم');
  return cycle;
}

module.exports = { listTrays, createTray, recordCycle, usableCycle };
