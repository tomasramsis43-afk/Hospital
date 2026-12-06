/**
 * Inventory Service — Phase 8 (PostgreSQL)
 * Stores, Stock, Expiry. Persistent ledger on inventory_items / inventory_lots / inventory_movements.
 * Rules from plan:
 * - Track quantity + expiry per lot
 * - Low stock & expiring alerts via DomainEvents (Outbox/WebSocket)
 * - No negative stock (RLS + CHECK constraints)
 * - All mutations inside one DB transaction with audit trail
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { Money } = require('../../core/money/Money');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
function requireDb() { if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'إدارة المخازن تحتاج قاعدة بيانات', 503); }

const mapItem = (r) => ({
  id: r.id, sku: r.sku, name: r.name, category: r.category, unit: r.unit, edaCode: r.eda_code || null, barcode: r.barcode || null,
  minStock: Number(r.min_stock), quantity: Number(r.quantity), expiryDate: r.expiry_date,
  unitCost: Number(r.unit_cost || 0), branchId: r.branch_id, updatedAt: r.updated_at
});

async function upsertItem(data, user) {
  requireDb();
  const {
    sku, name, category = 'general', unit = 'piece', minStock = 10,
    quantity = 0, expiryDate = null, unitCost = 0,
    edaCode = null, barcode = null
  } = data;
  const branchId = branchOf(user);
  if (!sku || !name) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكود والاسم مطلوبان', 400);
  return withTransaction(async (client) => {
    const existing = await client.query('SELECT id FROM inventory_items WHERE branch_id = $1 AND sku = $2', [branchId, sku]);
    let item;
    if (existing.rows[0]) {
      const { rows } = await client.query(
        `UPDATE inventory_items SET name=$1,category=$2,unit=$3,min_stock=$4,
          quantity=COALESCE(quantity,0)+$5,unit_cost=$6,updated_by=$7,updated_at=NOW(),
          eda_code=COALESCE($10,eda_code),barcode=COALESCE($11,barcode)
          WHERE branch_id=$8 AND sku=$9 RETURNING *`,
        [name, category, unit, Number(minStock), Number(quantity), Money.normalize(unitCost), user?.id ?? null, branchId, sku, edaCode, barcode]);
      item = mapItem(rows[0]);
      await audit.record(client, { user, action: 'inventory.item_updated', entity: 'inventory_item', entityId: item.id, after: { sku, name, category, quantity: item.quantity } });
    } else {
      const { rows } = await client.query(
        `INSERT INTO inventory_items (sku,name,category,unit,min_stock,quantity,unit_cost,branch_id,created_by,updated_by,eda_code,barcode)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11) RETURNING *`,
        [sku, name, category, unit, Number(minStock), Number(quantity), Money.normalize(unitCost), branchId, user?.id ?? null, edaCode, barcode]);
      item = mapItem(rows[0]);
      await audit.record(client, { user, action: 'inventory.item_created', entity: 'inventory_item', entityId: item.id, after: { sku, name, category, quantity: item.quantity } });
    }
    if (item.quantity <= item.minStock) await eventBus.publish(DomainEvents.STOCK_LOW, { sku: item.sku, name: item.name, quantity: item.quantity, minStock: item.minStock });
    logger.info('Inventory item upserted', { sku, branchId, quantity: item.quantity });
    return item;
  }, user);
}

async function moveStock(data, user) {
  requireDb();
  const { sku, quantity, type = 'in', reason = '', referenceId = null, lotNumber = null } = data;
  const qty = Number(quantity);
  if (qty <= 0) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكمية يجب أن تكون أكبر من صفر', 400);
  return withTransaction(async (client) => {
    const { rows: items } = await client.query(
      'SELECT * FROM inventory_items WHERE branch_id = $1 AND sku = $2 AND is_active = true FOR UPDATE',
      [branchOf(user), sku]);
    const itemRow = items[0];
    if (!itemRow) throw new AppError(ErrorCodes.NOT_FOUND, 'الصنف غير موجود', 404);
    let newQuantity = Number(itemRow.quantity);
    let lotRow = null;
    if (type === 'in') {
      newQuantity += qty;
      if (lotNumber) {
        const { rows: lots } = await client.query('SELECT * FROM inventory_lots WHERE item_id = $1 AND lot_number = $2 FOR UPDATE', [itemRow.id, lotNumber]);
        if (lots[0]) {
          await client.query('UPDATE inventory_lots SET quantity = quantity + $1, received_quantity = received_quantity + $1, updated_at = NOW() WHERE id = $2', [qty, lots[0].id]);
          lotRow = lots[0];
        } else {
          const { rows: inserted } = await client.query(
            `INSERT INTO inventory_lots (item_id, lot_number, expiry_date, received_quantity, quantity, unit_cost, created_by)
             VALUES ($1,$2,$3,$4,$4,$5,$6) RETURNING *`,
            [itemRow.id, lotNumber, null, qty, Money.normalize(data.unitCost || 0), user?.id ?? null]);
          lotRow = inserted[0];
        }
      }
    } else if (type === 'out') {
      if (newQuantity < qty) throw new AppError(ErrorCodes.CONFLICT, 'الكمية غير كافية في المخزن', 409);
      newQuantity -= qty;
    } else if (type === 'adjustment') {
      newQuantity = qty;
    } else {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نوع الحركة غير صحيح', 400);
    }
    const { rows: updated } = await client.query(
      'UPDATE inventory_items SET quantity = $1, updated_by = $2, updated_at = NOW() WHERE id = $3 RETURNING *',
      [newQuantity, user?.id ?? null, itemRow.id]);
    const item = mapItem(updated[0]);
    const { rows: movements } = await client.query(
      `INSERT INTO inventory_movements (item_id, lot_id, movement_type, quantity, balance_after, reason, reference_type, reference_id, branch_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [itemRow.id, lotRow ? lotRow.id : null, type, qty, item.quantity, reason, data.referenceType || null, referenceId, branchOf(user), user?.id ?? null]);
    const movement = movements[0];
    await audit.record(client, { user, action: `inventory.stock_${type}`, entity: 'inventory_item', entityId: item.id, before: { quantity: Number(itemRow.quantity) }, after: { quantity: item.quantity, movementType: type } });
    if (item.quantity <= item.minStock) await eventBus.publish(DomainEvents.STOCK_LOW, { sku: item.sku, name: item.name, quantity: item.quantity, minStock: item.minStock });
    logger.info('Stock movement recorded', { sku, type, quantity: qty, balance: item.quantity });
    return { item, movement };
  }, user);
}

async function getExpiringItems(withinDays = 90, user) {
  requireDb();
  const now = new Date();
  const limit = new Date(now.getTime() + withinDays * 24 * 60 * 60 * 1000);
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT l.id, l.item_id, l.lot_number, l.expiry_date, l.quantity, l.unit_cost,
            i.sku, i.name, i.branch_id
       FROM inventory_lots l
       JOIN inventory_items i ON i.id = l.item_id
      WHERE l.quantity > 0
        AND l.expiry_date IS NOT NULL
        AND l.expiry_date::date >= $1::date
        AND l.expiry_date::date <= $2::date
        AND i.is_active = true
         AND i.branch_id = $3
      ORDER BY l.expiry_date ASC`,
    [now.toISOString().slice(0, 10), limit.toISOString().slice(0, 10), branchOf(user)]);
  const result = rows.map((r) => ({
    id: r.id, sku: r.sku, name: r.name, lotNumber: r.lot_number,
    expiryDate: r.expiry_date, quantity: Number(r.quantity),
    unitCost: Number(r.unit_cost || 0), branchId: r.branch_id
  }));
  for (const item of result) {
    await eventBus.publish(DomainEvents.STOCK_EXPIRING, { sku: item.sku, name: item.name, expiryDate: item.expiryDate, quantity: item.quantity, lotNumber: item.lotNumber });
  }
  return result;
}

async function listItems({ category, lowStockOnly = false, q } = {}, user) {
  requireDb();
  const params = [branchOf(user)];
  let clause = '';
  if (category) { params.push(category); clause = `AND category = $2`; }
  if (lowStockOnly) clause += ` AND quantity <= min_stock`;
  if (q) { params.push(`%${q}%`); clause += ` AND (sku ILIKE $${params.length} OR name ILIKE $${params.length} OR barcode ILIKE $${params.length} OR eda_code ILIKE $${params.length})`; }
  const { rows } = await getPool().query(
    `SELECT * FROM inventory_items WHERE branch_id = $1 AND is_active = true ${clause} ORDER BY name ASC`,
    params);
  return rows.map(mapItem);
}

module.exports = { upsertItem, moveStock, getExpiringItems, listItems };
