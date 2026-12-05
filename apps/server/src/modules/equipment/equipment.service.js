/**
 * Equipment maintenance — Phase 8 remainder
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'صيانة الأجهزة تحتاج قاعدة بيانات', 503);
}

async function upsertAsset(data, user) {
  requireDb();
  const { code, name, category = 'general', location = null, nextMaintenanceDate = null } = data;
  if (!code || !name) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكود والاسم مطلوبان', 400);
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO equipment_assets (code, name, category, location, next_maintenance_date, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (branch_id, code) DO UPDATE SET
         name = EXCLUDED.name, category = EXCLUDED.category, location = EXCLUDED.location,
         next_maintenance_date = COALESCE(EXCLUDED.next_maintenance_date, equipment_assets.next_maintenance_date)
       RETURNING *`,
      [code, name, category, location, nextMaintenanceDate, branchOf(user)]);
    const a = rows[0];
    await audit.record(client, { user, action: 'equipment.upsert', entity: 'equipment_asset', entityId: a.id, after: { code, name } });
    return { id: a.id, code: a.code, name: a.name, category: a.category, location: a.location,
      status: a.status, nextMaintenanceDate: a.next_maintenance_date };
  }, user);
}

async function listAssets(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT * FROM equipment_assets WHERE branch_id = $1 ORDER BY name`, [branchOf(user)]);
  return rows.map((a) => ({
    id: a.id, code: a.code, name: a.name, category: a.category, location: a.location,
    status: a.status, nextMaintenanceDate: a.next_maintenance_date
  }));
}

async function recordMaintenance(data, user) {
  requireDb();
  const { assetId, maintenanceType = 'routine', notes = '', nextDue = null } = data;
  return withTransaction(async (client) => {
    const { rows: assets } = await client.query(
      'SELECT id FROM equipment_assets WHERE id = $1 AND branch_id = $2', [assetId, branchOf(user)]);
    if (!assets[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الجهاز غير موجود', 404);
    const { rows } = await client.query(
      `INSERT INTO equipment_maintenance (asset_id, maintenance_type, notes, next_due, performed_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [assetId, maintenanceType, notes, nextDue, user?.id ?? null, branchOf(user)]);
    if (nextDue) {
      await client.query(
        `UPDATE equipment_assets SET next_maintenance_date = $1, status = 'active' WHERE id = $2`,
        [nextDue, assetId]);
    }
    await audit.record(client, { user, action: 'equipment.maintenance', entity: 'equipment_maintenance',
      entityId: rows[0].id, after: { assetId, maintenanceType } });
    return { id: rows[0].id, assetId, maintenanceType, notes, nextDue, performedAt: rows[0].performed_at };
  }, user);
}

async function getAsset(id, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT * FROM equipment_assets WHERE id = $1 AND branch_id = $2`,
    [id, branchOf(user)]
  );
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الجهاز غير موجود', 404);
  const a = rows[0];
  return {
    id: a.id, code: a.code, name: a.name, category: a.category, location: a.location,
    status: a.status, nextMaintenanceDate: a.next_maintenance_date
  };
}

async function deleteAsset(id, user) {
  requireDb();
  const { rows } = await getPool().query(
    `DELETE FROM equipment_assets WHERE id = $1 AND branch_id = $2 RETURNING id`,
    [id, branchOf(user)]
  );
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الجهاز غير موجود', 404);
  await audit.record(getPool(), { user, action: 'equipment.delete', entity: 'equipment_asset', entityId: id });
  return { id };
}

async function listMaintenance(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT m.*, a.code AS asset_code, a.name AS asset_name
       FROM equipment_maintenance m
       JOIN equipment_assets a ON a.id = m.asset_id
      WHERE m.branch_id = $1
      ORDER BY m.performed_at DESC LIMIT 100`,
    [branchOf(user)]
  );
  return rows.map((m) => ({
    id: m.id, assetId: m.asset_id, assetCode: m.asset_code, assetName: m.asset_name,
    maintenanceType: m.maintenance_type, notes: m.notes, nextDue: m.next_due,
    performedBy: m.performed_by, performedAt: m.performed_at
  }));
}

module.exports = { upsertAsset, listAssets, getAsset, deleteAsset, recordMaintenance, listMaintenance };
