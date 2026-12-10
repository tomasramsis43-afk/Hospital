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
const stock = require('./stock');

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
    const existing = await client.query('SELECT id FROM inventory_items WHERE branch_id = $1 AND sku = $2 FOR UPDATE', [branchId, sku]);
    let row;
    if (existing.rows[0]) {
      // The item card no longer changes the quantity by itself: added stock is a receipt below.
      const { rows } = await client.query(
        `UPDATE inventory_items SET name=$1,category=$2,unit=$3,min_stock=$4,
          unit_cost=CASE WHEN $5::numeric > 0 THEN $5::numeric ELSE unit_cost END,updated_by=$6,updated_at=NOW(),
          eda_code=COALESCE($9,eda_code),barcode=COALESCE($10,barcode)
          WHERE branch_id=$7 AND sku=$8 RETURNING *`,
        [name, category, unit, Number(minStock), Money.normalize(unitCost), user?.id ?? null, branchId, sku, edaCode, barcode]);
      row = rows[0];
      await audit.record(client, { user, action: 'inventory.item_updated', entity: 'inventory_item', entityId: row.id, after: { sku, name, category } });
    } else {
      const { rows } = await client.query(
        `INSERT INTO inventory_items (sku,name,category,unit,min_stock,quantity,unit_cost,branch_id,created_by,updated_by,eda_code,barcode)
         VALUES ($1,$2,$3,$4,$5,0,$6,$7,$8,$8,$9,$10) RETURNING *`,
        [sku, name, category, unit, Number(minStock), Money.normalize(unitCost), branchId, user?.id ?? null, edaCode, barcode]);
      row = rows[0];
      await audit.record(client, { user, action: 'inventory.item_created', entity: 'inventory_item', entityId: row.id, after: { sku, name, category } });
    }
    // Stock entered with the card is a receipt without a supplier invoice: it gets a lot and a journal (F-INV-04).
    if (Number(quantity) > 0) {
      await receiveInto(client, { item: row, quantity, unitCost, lotNumber: 'NO-LOT', expiryDate, reason: 'رصيد مضاف مع بطاقة الصنف', user });
      row = (await client.query('SELECT * FROM inventory_items WHERE id = $1', [row.id])).rows[0];
    }
    const item = mapItem(row);
    if (item.quantity <= item.minStock) await eventBus.publish(DomainEvents.STOCK_LOW, { sku: item.sku, name: item.name, quantity: item.quantity, minStock: item.minStock });
    logger.info('Inventory item upserted', { sku, branchId, quantity: item.quantity });
    return item;
  }, user);
}

/** Receipt without a supplier invoice: Dr inventory / Cr goods received not invoiced. */
async function receiveInto(client, { item, quantity, unitCost, lotNumber, expiryDate = null, reason, referenceType = null, referenceId = null, user }) {
  const added = await stock.addToLot(client, { item, lotNumber, expiryDate, quantity, unitCost: Number(unitCost) > 0 ? unitCost : null, userId: user?.id });
  const movement = await stock.recordMovement(client, {
    itemId: item.id, lotId: added.lotId, type: 'in', quantity: added.quantity, balanceAfter: added.balanceAfter,
    reason, referenceType, referenceId, branchId: branchOf(user), userId: user?.id
  });
  await stock.postStock(client, {
    amount: added.value, debit: stock.StockAccounts.INVENTORY, credit: stock.StockAccounts.GOODS_NOT_INVOICED,
    description: `استلام مخزن ${item.name}`, memo: 'بضاعة مستلمة لم ترد فاتورتها',
    branchId: branchOf(user), userId: user?.id, referenceType: 'stock_receipt', referenceId: movement.id
  });
  return movement;
}

/**
 * Store movements (F-INV-04). Every type moves the lots and the books with the quantity:
 *   in          a receipt without a supplier invoice (Dr 1400 / Cr 2150)
 *   out         an issue to a department, earliest expiry first (Dr 5150 / Cr 1400)
 *   adjustment  a count to the given quantity (difference to 5160)
 */
async function moveStock(data, user) {
  requireDb();
  const { sku, quantity, type = 'in', reason = '', referenceId = null, lotNumber = null } = data;
  const qty = Number(quantity);
  if (!['in', 'out', 'adjustment'].includes(type)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نوع الحركة غير صحيح', 400);
  if (!(qty > 0) && !(type === 'adjustment' && qty === 0)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكمية يجب أن تكون أكبر من صفر', 400);
  return withTransaction(async (client) => {
    const { rows: items } = await client.query(
      'SELECT * FROM inventory_items WHERE branch_id = $1 AND sku = $2 AND is_active = true FOR UPDATE',
      [branchOf(user), sku]);
    const itemRow = items[0];
    if (!itemRow) throw new AppError(ErrorCodes.NOT_FOUND, 'الصنف غير موجود', 404);
    let movement;
    if (type === 'in') {
      movement = await receiveInto(client, {
        item: itemRow, quantity: qty, unitCost: data.unitCost, lotNumber, reason,
        referenceType: data.referenceType || null, referenceId, user
      });
    } else if (type === 'out') {
      if (Number(itemRow.quantity) < qty) throw new AppError(ErrorCodes.CONFLICT, 'الكمية غير كافية في المخزن', 409);
      const out = await stock.takeFromLots(client, { item: itemRow, quantity: qty, allowUnlotted: true });
      movement = await stock.recordMovement(client, {
        itemId: itemRow.id, lotId: out.takes.length === 1 ? out.takes[0].lotId : null, type: 'out', quantity: qty,
        balanceAfter: out.balanceAfter, reason, referenceType: data.referenceType || null, referenceId,
        branchId: branchOf(user), userId: user?.id
      });
      await stock.postStock(client, {
        amount: out.value, debit: stock.StockAccounts.SUPPLIES_CONSUMED, credit: stock.StockAccounts.INVENTORY,
        description: `صرف مخزن ${itemRow.name}${reason ? ' — ' + reason : ''}`,
        branchId: branchOf(user), userId: user?.id, referenceType: 'stock_issue', referenceId: movement.id
      });
    } else {
      const res = await stock.countTo(client, { item: itemRow, countedQty: qty, lotNumber: lotNumber || 'ADJ', userId: user?.id });
      if (res.variance === 0 && Money.isZero(res.value)) {
        return { item: mapItem(itemRow), movement: null };
      }
      movement = await stock.recordMovement(client, {
        itemId: itemRow.id, type: 'adjustment', quantity: Math.abs(res.variance) || qty, balanceAfter: res.balanceAfter,
        reason, referenceType: data.referenceType || null, referenceId, branchId: branchOf(user), userId: user?.id
      });
      const shortage = Money.compare(res.value, 0) < 0;
      await stock.postStock(client, {
        amount: shortage ? Money.subtract('0', res.value) : res.value,
        debit: shortage ? stock.StockAccounts.COUNT_DIFFERENCE : stock.StockAccounts.INVENTORY,
        credit: shortage ? stock.StockAccounts.INVENTORY : stock.StockAccounts.COUNT_DIFFERENCE,
        description: `تسوية مخزن ${itemRow.name}`, branchId: branchOf(user), userId: user?.id,
        referenceType: 'stock_count', referenceId: movement.id
      });
    }
    const { rows: [updated] } = await client.query('SELECT * FROM inventory_items WHERE id = $1', [itemRow.id]);
    const item = mapItem(updated);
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
