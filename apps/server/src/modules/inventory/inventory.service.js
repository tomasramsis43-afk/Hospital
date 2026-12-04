/**
 * Inventory Service — Phase 8, persisted.
 * Rules from the plan:
 * - Quantity and expiry are tracked per batch; stock can never go negative (CHECK in the database)
 * - Issues and dispenses consume the earliest-expiring batch first (FEFO); expired batches are never consumed
 * - Every change is an append-only stock movement carrying the balance it produced
 * - Events: stock.low (when usable stock crosses the minimum)
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'المخازن تحتاج قاعدة بيانات', 503);
}

// Quantities carry three decimals; arithmetic is done on integers (thousandths) to avoid float drift.
const milli = (v) => Math.round(Number(v) * 1000);
const fromMilli = (m) => (m / 1000).toFixed(3);

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}
const dateOnly = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d);

const rowToItem = (r) => ({
  id: r.id, sku: r.sku, name: r.name, genericName: r.generic_name, category: r.category,
  unit: r.unit, minStock: r.min_stock, unitCost: r.unit_cost, active: r.active,
  quantity: r.quantity, usable: r.usable,
  low: r.usable === undefined ? undefined : milli(r.min_stock) > 0 && milli(r.usable) <= milli(r.min_stock),
  branchId: r.branch_id, updatedAt: r.updated_at
});

const rowToBatch = (r) => ({
  id: r.id, itemId: r.item_id, batchNo: r.batch_no, expiryDate: dateOnly(r.expiry_date),
  quantity: r.quantity, receivedAt: r.received_at,
  expired: r.expiry_date ? new Date(r.expiry_date) < startOfToday() : false
});

const rowToMovement = (r) => ({
  id: r.id, itemId: r.item_id, batchId: r.batch_id, batchNo: r.batch_no, kind: r.kind,
  quantity: r.quantity, balanceAfter: r.balance_after, reason: r.reason,
  refType: r.ref_type, refId: r.ref_id, createdBy: r.created_by, createdAt: r.created_at
});

const ITEM_WITH_STOCK = `
  SELECT i.*,
         COALESCE(SUM(b.quantity), 0)::text AS quantity,
         COALESCE(SUM(b.quantity) FILTER (WHERE b.expiry_date IS NULL OR b.expiry_date >= CURRENT_DATE), 0)::text AS usable
    FROM inventory_items i
    LEFT JOIN inventory_batches b ON b.item_id = i.id`;

async function lockItem(client, itemId, user) {
  const { rows } = await client.query(
    'SELECT * FROM inventory_items WHERE id = $1 AND branch_id = $2 FOR UPDATE', [itemId, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الصنف غير موجود', 404);
  return rows[0];
}

async function stockTotals(client, itemId) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(quantity), 0)::text AS total,
            COALESCE(SUM(quantity) FILTER (WHERE expiry_date IS NULL OR expiry_date >= CURRENT_DATE), 0)::text AS usable
       FROM inventory_batches WHERE item_id = $1`, [itemId]);
  return { total: milli(rows[0].total), usable: milli(rows[0].usable) };
}

// Fires once, when usable stock crosses the minimum, not on every later movement.
async function maybeLowStock(client, item, usableBefore, usableAfter) {
  const min = milli(item.min_stock);
  if (min > 0 && usableBefore > min && usableAfter <= min) {
    await outbox.enqueue(client, DomainEvents.STOCK_LOW, {
      itemId: item.id, sku: item.sku, name: item.name,
      usable: fromMilli(usableAfter), minStock: item.min_stock
    });
  }
}

/** Create an item, or update its descriptive fields (never its stock) when the SKU already exists. */
async function upsertItem(data, user) {
  requireDb();
  const { sku, name, genericName = null, category = 'supply', unit = 'piece', minStock = '0', unitCost = '0' } = data;
  return withTransaction(async (client) => {
    const { rows: existing } = await client.query(
      'SELECT * FROM inventory_items WHERE sku = $1 AND branch_id = $2 FOR UPDATE', [sku, branchOf(user)]);
    let row;
    if (existing[0]) {
      ({ rows: [row] } = await client.query(
        `UPDATE inventory_items SET name = $2, generic_name = $3, category = $4, unit = $5,
                min_stock = $6, unit_cost = $7, updated_at = NOW()
          WHERE id = $1 RETURNING *`,
        [existing[0].id, name, genericName, category, unit, minStock, unitCost]));
      await audit.record(client, {
        user, action: 'inventory.item_update', entity: 'inventory_item', entityId: row.id,
        before: rowToItem(existing[0]), after: rowToItem(row)
      });
    } else {
      ({ rows: [row] } = await client.query(
        `INSERT INTO inventory_items (sku, name, generic_name, category, unit, min_stock, unit_cost, branch_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [sku, name, genericName, category, unit, minStock, unitCost, branchOf(user)]));
      await audit.record(client, {
        user, action: 'inventory.item_create', entity: 'inventory_item', entityId: row.id, after: rowToItem(row)
      });
    }
    return rowToItem(row);
  }, user);
}

async function setItemActive(itemId, active, user) {
  requireDb();
  return withTransaction(async (client) => {
    const item = await lockItem(client, itemId, user);
    const { rows: [row] } = await client.query(
      'UPDATE inventory_items SET active = $2, updated_at = NOW() WHERE id = $1 RETURNING *', [item.id, active]);
    await audit.record(client, {
      user, action: active ? 'inventory.item_activate' : 'inventory.item_deactivate',
      entity: 'inventory_item', entityId: item.id
    });
    return rowToItem(row);
  }, user);
}

async function listItems({ category, lowStockOnly = false, search, includeInactive = false } = {}, user) {
  requireDb();
  const like = search ? `%${String(search).replace(/[%_\\]/g, '\\$&')}%` : null;
  const { rows } = await getPool().query(
    `SELECT * FROM (${ITEM_WITH_STOCK}
       WHERE i.branch_id = $1
         AND ($2::text IS NULL OR i.category = $2)
         AND ($3::text IS NULL OR i.name ILIKE $3 OR i.sku ILIKE $3 OR i.generic_name ILIKE $3)
         AND ($4::boolean OR i.active)
       GROUP BY i.id) s
      WHERE (NOT $5::boolean) OR (s.min_stock > 0 AND s.usable::numeric <= s.min_stock)
      ORDER BY s.name`,
    [branchOf(user), category || null, like, includeInactive, lowStockOnly]);
  return rows.map(rowToItem);
}

async function getItem(itemId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `${ITEM_WITH_STOCK} WHERE i.id = $1 AND i.branch_id = $2 GROUP BY i.id`, [itemId, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الصنف غير موجود', 404);
  const { rows: batches } = await getPool().query(
    'SELECT * FROM inventory_batches WHERE item_id = $1 ORDER BY expiry_date NULLS LAST, id', [itemId]);
  return { ...rowToItem(rows[0]), batches: batches.map(rowToBatch) };
}

/** Goods receipt into a batch. Receiving into an existing batch number adds to it. */
async function receiveStock(data, user) {
  requireDb();
  const { itemId, batchNo, expiryDate = null, quantity, unitCost, reason = null } = data;
  if (expiryDate && new Date(expiryDate) < startOfToday()) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يمكن استلام دفعة منتهية الصلاحية', 400, { fields: ['expiryDate'] });
  }
  return withTransaction(async (client) => {
    const item = await lockItem(client, itemId, user);
    if (!item.active) throw new AppError(ErrorCodes.CONFLICT, 'الصنف موقوف', 409);
    if (item.category === 'drug' && !expiryDate) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تاريخ الصلاحية مطلوب للأدوية', 400, { fields: ['expiryDate'] });
    }
    const { rows: existing } = await client.query(
      'SELECT * FROM inventory_batches WHERE item_id = $1 AND batch_no = $2 FOR UPDATE', [item.id, batchNo]);
    let batch;
    if (existing[0]) {
      if ((dateOnly(existing[0].expiry_date) || null) !== expiryDate) {
        throw new AppError(ErrorCodes.CONFLICT, 'رقم الدفعة موجود بتاريخ صلاحية مختلف', 409);
      }
      ({ rows: [batch] } = await client.query(
        'UPDATE inventory_batches SET quantity = quantity + $2 WHERE id = $1 RETURNING *', [existing[0].id, quantity]));
    } else {
      ({ rows: [batch] } = await client.query(
        `INSERT INTO inventory_batches (item_id, batch_no, expiry_date, quantity, branch_id)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`, [item.id, batchNo, expiryDate, quantity, branchOf(user)]));
    }
    if (unitCost !== undefined && unitCost !== item.unit_cost) {
      await client.query('UPDATE inventory_items SET unit_cost = $2, updated_at = NOW() WHERE id = $1', [item.id, unitCost]);
    }
    const after = await stockTotals(client, item.id);
    const { rows: [movement] } = await client.query(
      `INSERT INTO stock_movements (item_id, batch_id, kind, quantity, balance_after, reason, created_by, branch_id)
       VALUES ($1,$2,'receive',$3,$4,$5,$6,$7) RETURNING *`,
      [item.id, batch.id, quantity, fromMilli(after.total), reason, userId(user), branchOf(user)]);
    await audit.record(client, {
      user, action: 'inventory.receive', entity: 'inventory_item', entityId: item.id,
      after: { batchNo, expiryDate, quantity, unitCost }
    });
    return {
      batch: rowToBatch(batch),
      movement: rowToMovement({ ...movement, batch_no: batchNo }),
      balance: fromMilli(after.total)
    };
  }, user);
}

/**
 * Take stock out, earliest expiry first. Used by manual issues and by pharmacy dispensing,
 * inside the caller's transaction. The item row must already be locked by the caller.
 */
async function consume(client, user, item, quantity, kind, { reason = null, refType = null, refId = null } = {}) {
  const need = milli(quantity);
  if (!(need > 0)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكمية يجب أن تكون أكبر من صفر', 400);
  const before = await stockTotals(client, item.id);
  if (before.usable < need) {
    throw new AppError(ErrorCodes.CONFLICT, 'الكمية غير كافية في المخزن', 409, {
      available: fromMilli(before.usable), requested: fromMilli(need)
    });
  }
  const { rows: batches } = await client.query(
    `SELECT * FROM inventory_batches
      WHERE item_id = $1 AND quantity > 0 AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
      ORDER BY expiry_date NULLS LAST, id FOR UPDATE`, [item.id]);

  let remaining = need;
  let running = before.total;
  const allocations = [];
  for (const batch of batches) {
    if (remaining === 0) break;
    const take = Math.min(remaining, milli(batch.quantity));
    await client.query('UPDATE inventory_batches SET quantity = quantity - $2 WHERE id = $1', [batch.id, fromMilli(take)]);
    running -= take;
    remaining -= take;
    await client.query(
      `INSERT INTO stock_movements (item_id, batch_id, kind, quantity, balance_after, reason, ref_type, ref_id, created_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [item.id, batch.id, kind, fromMilli(-take), fromMilli(running), reason, refType, refId, userId(user), branchOf(user)]);
    allocations.push({ batchId: batch.id, batchNo: batch.batch_no, quantity: fromMilli(take) });
  }
  await maybeLowStock(client, item, before.usable, before.usable - need);
  return { allocations, balance: fromMilli(running) };
}

async function issueStock(data, user) {
  requireDb();
  const { itemId, quantity, reason = null } = data;
  return withTransaction(async (client) => {
    const item = await lockItem(client, itemId, user);
    if (!item.active) throw new AppError(ErrorCodes.CONFLICT, 'الصنف موقوف', 409);
    const result = await consume(client, user, item, quantity, 'issue', { reason });
    await audit.record(client, {
      user, action: 'inventory.issue', entity: 'inventory_item', entityId: item.id,
      after: { quantity, reason, allocations: result.allocations }
    });
    return result;
  }, user);
}

/**
 * Stock-count correction or discard of one batch. A reason is mandatory and the movement is permanent.
 * newQuantity is the counted quantity; discard sets the batch to zero.
 */
async function adjustStock(data, user) {
  requireDb();
  const { batchId, newQuantity, reason, discard = false } = data;
  return withTransaction(async (client) => {
    const { rows: found } = await client.query(
      'SELECT item_id FROM inventory_batches WHERE id = $1 AND branch_id = $2', [batchId, branchOf(user)]);
    if (!found[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الدفعة غير موجودة', 404);
    const item = await lockItem(client, found[0].item_id, user);
    const { rows: [batch] } = await client.query('SELECT * FROM inventory_batches WHERE id = $1 FOR UPDATE', [batchId]);
    const target = discard ? 0 : milli(newQuantity);
    const delta = target - milli(batch.quantity);
    if (delta === 0) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكمية المعدّلة مطابقة للرصيد الحالي', 400);

    const before = await stockTotals(client, item.id);
    await client.query('UPDATE inventory_batches SET quantity = $2 WHERE id = $1', [batch.id, fromMilli(target)]);
    const after = await stockTotals(client, item.id);
    await client.query(
      `INSERT INTO stock_movements (item_id, batch_id, kind, quantity, balance_after, reason, created_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [item.id, batch.id, discard ? 'discard' : 'adjust', fromMilli(delta), fromMilli(after.total),
        reason, userId(user), branchOf(user)]);
    await audit.record(client, {
      user, action: discard ? 'inventory.discard' : 'inventory.adjust', entity: 'inventory_batch', entityId: batch.id,
      before: { quantity: batch.quantity }, after: { quantity: fromMilli(target), reason }
    });
    await maybeLowStock(client, item, before.usable, after.usable);
    return { batchId: batch.id, balance: fromMilli(after.total), delta: fromMilli(delta) };
  }, user);
}

async function getMovements(itemId, limit, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT m.*, b.batch_no FROM stock_movements m JOIN inventory_batches b ON b.id = m.batch_id
      WHERE m.item_id = $1 AND m.branch_id = $2 ORDER BY m.id DESC LIMIT $3`,
    [itemId, branchOf(user), Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200)]);
  return rows.map(rowToMovement);
}

/** Low stock, batches about to expire, and batches that already expired but still hold stock. */
async function getAlerts({ withinDays = 90 } = {}, user) {
  requireDb();
  const days = Math.min(Math.max(parseInt(withinDays, 10) || 90, 1), 730);
  const lowStock = await listItems({ lowStockOnly: true }, user);
  const { rows } = await getPool().query(
    `SELECT b.*, i.sku, i.name FROM inventory_batches b JOIN inventory_items i ON i.id = b.item_id
      WHERE b.branch_id = $1 AND b.quantity > 0 AND b.expiry_date IS NOT NULL
        AND b.expiry_date <= CURRENT_DATE + $2::int
      ORDER BY b.expiry_date, i.name`, [branchOf(user), days]);
  const mapBatch = (r) => ({ ...rowToBatch(r), sku: r.sku, name: r.name });
  const mapped = rows.map(mapBatch);
  return {
    lowStock,
    expiring: mapped.filter((b) => !b.expired),
    expired: mapped.filter((b) => b.expired)
  };
}

module.exports = {
  upsertItem, setItemActive, listItems, getItem, receiveStock, issueStock, adjustStock,
  getMovements, getAlerts, consume, lockItem
};
