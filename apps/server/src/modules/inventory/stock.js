/**
 * Stock movements and their journal (findings F-INV-01..05).
 *
 * A lot row is one cost layer, and stock is valued at its lot's unit cost, so the inventory
 * account 1400 equals SUM(lot quantity × lot unit cost). Every path that changes a lot quantity
 * goes through here (or posts the same way itself, as sales, sale voids and write-offs do) and
 * posts the matching journal inside the caller's transaction.
 *
 * Stock that sits on inventory_items.quantity without a lot predates this layer: it was never on
 * the books, so taking it out moves the quantity and posts nothing. A stock count turns it into a
 * lot at the item cost and books it as a count surplus.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { Money } = require('../../core/money/Money');

// Required lazily: the ledger service requires modules that require this one.
const ledger = () => require('../ledger/ledger.service');

const StockAccounts = {
  INVENTORY: '1400',
  GOODS_NOT_INVOICED: '2150',
  SUPPLIES_CONSUMED: '5150',
  COUNT_DIFFERENCE: '5160',
  PURCHASE_DISCOUNT: '4310'
};

function quantityOf(value, field = 'quantity') {
  const q = Number(value);
  if (!(q > 0) || Math.round(q * 1000) !== q * 1000) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كمية غير صالحة', 400, { fields: [field] });
  }
  return q;
}

async function lockItem(client, itemId, branchId) {
  const { rows: [item] } = await client.query(
    'SELECT * FROM inventory_items WHERE id = $1 AND branch_id = $2 FOR UPDATE', [itemId, branchId]);
  if (!item) throw new AppError(ErrorCodes.NOT_FOUND, 'الصنف غير موجود', 404);
  return item;
}

async function recordMovement(client, { itemId, lotId = null, type, quantity, balanceAfter, reason, referenceType = null, referenceId = null, branchId, userId }) {
  const { rows: [m] } = await client.query(
    `INSERT INTO inventory_movements (item_id, lot_id, movement_type, quantity, balance_after, reason, reference_type, reference_id, branch_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [itemId, lotId, type, quantity, balanceAfter, reason || '', referenceType, referenceId != null ? String(referenceId) : null, branchId, userId ?? null]);
  return m;
}

/**
 * Put quantity into the lot (item, lotNumber, unitCost), opening a new cost layer if that lot
 * number is already held at another cost. Returns the lot, the item balance and the value added.
 * The item row must already be locked by the caller.
 */
async function addToLot(client, { item, lotNumber, expiryDate = null, quantity, unitCost, userId }) {
  const qty = quantityOf(quantity);
  const lot = String(lotNumber || 'NO-LOT').trim().slice(0, 100) || 'NO-LOT';
  let cost;
  try { cost = Money.normalize(unitCost != null && unitCost !== '' ? unitCost : item.unit_cost || 0); } catch {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تكلفة غير صالحة', 400, { fields: ['unitCost'] });
  }
  if (Money.compare(cost, 0) < 0) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تكلفة غير صالحة', 400, { fields: ['unitCost'] });
  const { rows: [existing] } = await client.query(
    'SELECT id FROM inventory_lots WHERE item_id = $1 AND lot_number = $2 AND unit_cost = $3 FOR UPDATE', [item.id, lot, cost]);
  let lotId;
  if (existing) {
    await client.query(
      `UPDATE inventory_lots SET quantity = quantity + $1, received_quantity = received_quantity + $1,
         expiry_date = COALESCE($2::date, expiry_date) WHERE id = $3`, [qty, expiryDate || null, existing.id]);
    lotId = existing.id;
  } else {
    const { rows: [ins] } = await client.query(
      `INSERT INTO inventory_lots (item_id, lot_number, expiry_date, received_quantity, quantity, unit_cost, created_by)
       VALUES ($1,$2,$3,$4,$4,$5,$6) RETURNING id`, [item.id, lot, expiryDate || null, qty, cost, userId ?? null]);
    lotId = ins.id;
  }
  const { rows: [upd] } = await client.query(
    `UPDATE inventory_items SET quantity = quantity + $1, unit_cost = $2, updated_at = NOW(), updated_by = $3
      WHERE id = $4 RETURNING quantity`, [qty, cost, userId ?? null, item.id]);
  return { lotId, lotNumber: lot, unitCost: cost, quantity: qty, balanceAfter: upd.quantity, value: Money.normalize(Number(cost) * qty) };
}

/**
 * Take quantity out of the item's lots, earliest expiry first. Expired lots are skipped unless
 * includeExpired. With allowUnlotted, quantity on the item that has no lot (legacy stock, never on
 * the books) covers what the lots cannot, at no value. Returns the per-lot takes and their value.
 */
async function takeFromLots(client, { item, quantity, includeExpired = false, allowUnlotted = false }) {
  const qty = quantityOf(quantity);
  const { rows: lots } = await client.query(
    `SELECT * FROM inventory_lots WHERE item_id = $1 AND quantity > 0
       ${includeExpired ? '' : 'AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)'}
      ORDER BY (expiry_date IS NULL) ASC, expiry_date ASC, id ASC FOR UPDATE`, [item.id]);
  let remain = qty;
  const takes = [];
  for (const lot of lots) {
    if (remain <= 0) break;
    const take = Math.min(Number(lot.quantity), remain);
    takes.push({ lotId: lot.id, lotNumber: lot.lot_number, expiryDate: lot.expiry_date, unitCost: lot.unit_cost, quantity: take,
      value: Money.normalize(Number(lot.unit_cost) * take) });
    remain = Math.round((remain - take) * 1000) / 1000;
  }
  let unlotted = 0;
  if (remain > 0 && allowUnlotted) {
    const { rows: [s] } = await client.query(
      'SELECT COALESCE(SUM(quantity), 0) AS q FROM inventory_lots WHERE item_id = $1', [item.id]);
    const free = Math.max(0, Math.round((Number(item.quantity) - Number(s.q)) * 1000) / 1000);
    unlotted = Math.min(free, remain);
    remain = Math.round((remain - unlotted) * 1000) / 1000;
  }
  if (remain > 0) {
    throw new AppError(ErrorCodes.CONFLICT, `الكمية غير كافية من ${item.name}`, 409, { missing: remain });
  }
  for (const t of takes) {
    await client.query('UPDATE inventory_lots SET quantity = quantity - $1 WHERE id = $2', [t.quantity, t.lotId]);
  }
  const { rows: [upd] } = await client.query(
    'UPDATE inventory_items SET quantity = quantity - $1, updated_at = NOW() WHERE id = $2 RETURNING quantity', [qty, item.id]);
  const value = takes.reduce((s, t) => Money.add(s, t.value), '0.00');
  return { takes, unlotted, quantity: qty, balanceAfter: upd.quantity, value };
}

/**
 * Set the item's stock to the counted quantity. A shortage comes out of the lots earliest expiry
 * first (expired ones included); a surplus goes into the newest lot, or into a new lot at the item
 * cost. Returns the value of the change (negative for a shortage) and the item variance.
 */
async function countTo(client, { item, countedQty, lotNumber, userId }) {
  const counted = Number(countedQty);
  if (!(counted >= 0) || Math.round(counted * 1000) !== counted * 1000) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكمية المعدودة غير صالحة', 400, { fields: ['countedQty'] });
  }
  const { rows: [s] } = await client.query(
    'SELECT COALESCE(SUM(quantity), 0) AS q FROM inventory_lots WHERE item_id = $1', [item.id]);
  const inLots = Number(s.q);
  const diff = Math.round((counted - inLots) * 1000) / 1000;
  let value = '0.00';
  if (diff < 0) {
    const { rows: lots } = await client.query(
      `SELECT * FROM inventory_lots WHERE item_id = $1 AND quantity > 0
        ORDER BY (expiry_date IS NULL) ASC, expiry_date ASC, id ASC FOR UPDATE`, [item.id]);
    let remain = -diff;
    for (const lot of lots) {
      if (remain <= 0) break;
      const take = Math.min(Number(lot.quantity), remain);
      await client.query('UPDATE inventory_lots SET quantity = quantity - $1 WHERE id = $2', [take, lot.id]);
      value = Money.subtract(value, Money.normalize(Number(lot.unit_cost) * take));
      remain = Math.round((remain - take) * 1000) / 1000;
    }
  } else if (diff > 0) {
    const { rows: [newest] } = await client.query(
      'SELECT * FROM inventory_lots WHERE item_id = $1 ORDER BY id DESC LIMIT 1 FOR UPDATE', [item.id]);
    const added = await addToLot(client, {
      item, lotNumber: newest ? newest.lot_number : lotNumber, expiryDate: newest ? newest.expiry_date : null,
      quantity: diff, unitCost: newest ? newest.unit_cost : item.unit_cost, userId
    });
    value = added.value;
  }
  const { rows: [upd] } = await client.query(
    'UPDATE inventory_items SET quantity = $1, updated_at = NOW(), updated_by = $2 WHERE id = $3 RETURNING quantity',
    [counted, userId ?? null, item.id]);
  const variance = Math.round((counted - Number(item.quantity)) * 1000) / 1000;
  return { value, variance, balanceAfter: upd.quantity };
}

/** Post one stock entry: debit / credit the given accounts with |amount|. Nothing to post at zero. */
async function postStock(client, { amount, debit, credit, description, branchId, userId, referenceType, referenceId, memo }) {
  const amt = Money.normalize(amount);
  if (!Money.isPositive(amt)) return null;
  return ledger().postBalancedJournal(client, {
    description,
    lines: [
      { accountCode: debit, debit: amt, memo: memo || description },
      { accountCode: credit, credit: amt, memo: memo || description }
    ],
    branchId, createdBy: userId, referenceType, referenceId
  });
}

module.exports = { StockAccounts, lockItem, addToLot, takeFromLots, countTo, recordMovement, postStock };
