/**
 * Inventory Service
 * Phase 8 - Stores, Stock, Expiry
 * Rules from plan:
 * - Track quantity + expiry
 * - Low stock & expiring alerts
 * - Events: stock.low, stock.expiring
 * - No negative stock
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { Money } = require('../../core/money/Money');

const items = new Map();
const movements = [];

/**
 * Register or update an inventory item
 */
async function upsertItem(data) {
  const {
    sku,
    name,
    category = 'general', // drug | supply | consumable | equipment
    unit = 'piece',
    minStock = 10,
    quantity = 0,
    expiryDate = null,
    unitCost = 0,
    branchId = 1
  } = data;

  if (!sku || !name) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكود والاسم مطلوبان', 400);
  }

  const item = {
    id: items.has(sku) ? items.get(sku).id : `inv_${Date.now()}`,
    sku,
    name,
    category,
    unit,
    minStock,
    quantity: Number(quantity),
    expiryDate,
    unitCost: Money.normalize(unitCost),
    branchId,
    updatedAt: new Date().toISOString()
  };

  items.set(sku, item);
  return item;
}

/**
 * Stock movement (in / out)
 */
async function moveStock(data, user) {
  const { sku, quantity, type, reason = '', referenceId = null } = data;
  // type: in | out

  const item = items.get(sku);
  if (!item) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الصنف غير موجود', 404);
  }

  const qty = Number(quantity);
  if (qty <= 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكمية يجب أن تكون أكبر من صفر', 400);
  }

  if (type === 'out' && item.quantity < qty) {
    throw new AppError(ErrorCodes.CONFLICT, 'الكمية غير كافية في المخزن', 409);
  }

  if (type === 'in') {
    item.quantity += qty;
  } else {
    item.quantity -= qty;
  }
  item.updatedAt = new Date().toISOString();

  const movement = {
    id: `mov_${Date.now()}`,
    sku,
    type,
    quantity: qty,
    reason,
    referenceId,
    balanceAfter: item.quantity,
    createdBy: user?.id,
    createdAt: new Date().toISOString()
  };
  movements.push(movement);

  // Low stock check
  if (item.quantity <= item.minStock) {
    await eventBus.publish(DomainEvents.STOCK_LOW, {
      sku: item.sku,
      name: item.name,
      quantity: item.quantity,
      minStock: item.minStock
    });
  }

  logger.info('Stock movement', { sku, type, quantity: qty, balance: item.quantity });
  return { item, movement };
}

/**
 * Check expiring items (within days)
 */
async function getExpiringItems(withinDays = 90) {
  const now = new Date();
  const limit = new Date(now.getTime() + withinDays * 24 * 60 * 60 * 1000);

  const expiring = Array.from(items.values()).filter(item => {
    if (!item.expiryDate) return false;
    const exp = new Date(item.expiryDate);
    return exp <= limit && exp >= now;
  });

  for (const item of expiring) {
    await eventBus.publish(DomainEvents.STOCK_EXPIRING, {
      sku: item.sku,
      name: item.name,
      expiryDate: item.expiryDate,
      quantity: item.quantity
    });
  }

  return expiring;
}

/**
 * List items
 */
async function listItems({ category, lowStockOnly = false } = {}) {
  let list = Array.from(items.values());
  if (category) list = list.filter(i => i.category === category);
  if (lowStockOnly) list = list.filter(i => i.quantity <= i.minStock);
  return list;
}

module.exports = {
  upsertItem,
  moveStock,
  getExpiringItems,
  listItems
};
