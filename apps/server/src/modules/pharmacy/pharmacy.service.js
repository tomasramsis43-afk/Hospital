/**
 * Pharmacy Service — Egyptian-style operational pharmacy
 * FEFO dispense, lot/expiry, POS sales, returns, valuation, search
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { Money } = require('../../core/money/Money');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الصيدلية تحتاج قاعدة بيانات', 503);
}

function mapItem(r) {
  return {
    id: r.id, sku: r.sku, name: r.name, genericName: r.generic_name, manufacturer: r.manufacturer,
    category: r.category, unit: r.unit, barcode: r.barcode,
    quantity: Number(r.quantity), minStock: Number(r.min_stock),
    reorderLevel: r.reorder_level != null ? Number(r.reorder_level) : Number(r.min_stock),
    unitCost: Number(r.unit_cost), sellPrice: Number(r.sell_price || 0),
    isControlled: !!r.is_controlled, isActive: r.is_active, branchId: r.branch_id
  };
}

async function searchDrugs({ q, barcode, includeZero = false } = {}, user) {
  requireDb();
  const params = [branchOf(user)];
  const where = [`i.branch_id = $1`, `i.is_active = true`, `i.category = 'drug'`];
  if (barcode) {
    params.push(String(barcode).trim());
    where.push(`i.barcode = $${params.length}`);
  } else if (q) {
    params.push(`%${String(q).trim()}%`);
    where.push(`(i.name ILIKE $${params.length} OR i.sku ILIKE $${params.length} OR COALESCE(i.generic_name,'') ILIKE $${params.length} OR COALESCE(i.barcode,'') ILIKE $${params.length})`);
  }
  if (!includeZero) where.push('i.quantity > 0');
  const { rows } = await getPool().query(
    `SELECT i.*,
            (SELECT MIN(l.expiry_date) FROM inventory_lots l WHERE l.item_id = i.id AND l.quantity > 0 AND l.expiry_date IS NOT NULL) AS nearest_expiry
       FROM inventory_items i
      WHERE ${where.join(' AND ')}
      ORDER BY i.name ASC LIMIT 80`, params);
  return rows.map((r) => ({ ...mapItem(r), nearestExpiry: r.nearest_expiry }));
}

async function upsertDrug(data, user) {
  requireDb();
  const {
    sku, name, genericName = null, manufacturer = null, barcode = null,
    unit = 'علبة', minStock = 10, reorderLevel = null,
    unitCost = 0, sellPrice = 0, isControlled = false, branchId = branchOf(user)
  } = data;
  if (!sku || !name) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكود والاسم مطلوبان', 400);
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO inventory_items
         (sku, name, category, unit, min_stock, quantity, unit_cost, sell_price, barcode, generic_name, manufacturer, is_controlled, reorder_level, branch_id, created_by, updated_by)
       VALUES ($1,$2,'drug',$3,$4,0,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)
       ON CONFLICT (branch_id, sku) DO UPDATE SET
         name = EXCLUDED.name, unit = EXCLUDED.unit, min_stock = EXCLUDED.min_stock,
         unit_cost = EXCLUDED.unit_cost, sell_price = EXCLUDED.sell_price, barcode = EXCLUDED.barcode,
         generic_name = EXCLUDED.generic_name, manufacturer = EXCLUDED.manufacturer,
         is_controlled = EXCLUDED.is_controlled, reorder_level = EXCLUDED.reorder_level,
         updated_by = EXCLUDED.updated_by, updated_at = NOW(), is_active = true
       RETURNING *`,
      [sku, name, unit, minStock, Money.normalize(unitCost), Money.normalize(sellPrice),
       barcode, genericName, manufacturer, !!isControlled,
       reorderLevel != null ? reorderLevel : minStock, branchId, user?.id ?? null]);
    await audit.record(client, { user, action: 'pharmacy.upsert_drug', entity: 'inventory_item', entityId: rows[0].id, after: { sku, name } });
    return mapItem(rows[0]);
  }, user);
}

/** Receive stock with lot + expiry (purchase / توريد) */
async function receiveStock(data, user) {
  requireDb();
  const {
    sku, quantity, lotNumber, expiryDate, unitCost, sellPrice = null, reason = 'توريد صيدلية'
  } = data;
  const qty = Number(quantity);
  if (!sku || !(qty > 0) || !lotNumber) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الصنف والكمية ورقم التشغيلة مطلوبون', 400);
  }
  return withTransaction(async (client) => {
    const { rows: items } = await client.query(
      `SELECT * FROM inventory_items WHERE sku = $1 AND branch_id = $2 AND is_active = true FOR UPDATE`,
      [sku, branchOf(user)]);
    if (!items[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الصنف غير موجود — سجّله أولاً', 404);
    const item = items[0];
    const cost = unitCost != null ? Money.normalize(unitCost) : item.unit_cost;
    const { rows: lots } = await client.query(
      `SELECT * FROM inventory_lots WHERE item_id = $1 AND lot_number = $2 FOR UPDATE`, [item.id, lotNumber]);
    let lotId;
    if (lots[0]) {
      await client.query(
        `UPDATE inventory_lots SET quantity = quantity + $1, received_quantity = received_quantity + $1,
           unit_cost = $2, expiry_date = COALESCE($3::date, expiry_date) WHERE id = $4`,
        [qty, cost, expiryDate || null, lots[0].id]);
      lotId = lots[0].id;
    } else {
      const { rows: ins } = await client.query(
        `INSERT INTO inventory_lots (item_id, lot_number, expiry_date, received_quantity, quantity, unit_cost, created_by)
         VALUES ($1,$2,$3,$4,$4,$5,$6) RETURNING id`,
        [item.id, lotNumber, expiryDate || null, qty, cost, user?.id ?? null]);
      lotId = ins[0].id;
    }
    const { rows: upd } = await client.query(
      `UPDATE inventory_items SET quantity = quantity + $1, unit_cost = $2,
         sell_price = COALESCE($3, sell_price), updated_at = NOW(), updated_by = $4
       WHERE id = $5 RETURNING *`,
      [qty, cost, sellPrice != null ? Money.normalize(sellPrice) : null, user?.id ?? null, item.id]);
    await client.query(
      `INSERT INTO inventory_movements (item_id, lot_id, movement_type, quantity, balance_after, reason, reference_type, branch_id, created_by)
       VALUES ($1,$2,'in',$3,$4,$5,'pharmacy_receive',$6,$7)`,
      [item.id, lotId, qty, upd[0].quantity, reason, branchOf(user), user?.id ?? null]);
    await audit.record(client, { user, action: 'pharmacy.receive', entity: 'inventory_item', entityId: item.id,
      after: { sku, qty, lotNumber, expiryDate } });
    return mapItem(upd[0]);
  }, user);
}

/**
 * Allocate quantity FEFO (earliest expiry first; null expiry last)
 */
async function allocateFefo(client, itemId, qtyNeeded) {
  const { rows: lots } = await client.query(
    `SELECT * FROM inventory_lots WHERE item_id = $1 AND quantity > 0
      ORDER BY (expiry_date IS NULL) ASC, expiry_date ASC, id ASC FOR UPDATE`, [itemId]);
  let remain = Number(qtyNeeded);
  const allocations = [];
  for (const lot of lots) {
    if (remain <= 0) break;
    if (lot.expiry_date && new Date(lot.expiry_date) < new Date(new Date().toDateString())) {
      continue; // skip expired
    }
    const take = Math.min(Number(lot.quantity), remain);
    if (take <= 0) continue;
    allocations.push({ lot, quantity: take });
    remain -= take;
  }
  if (remain > 0) {
    throw new AppError(ErrorCodes.CONFLICT, 'الكمية غير كافية في التشغيلات الصالحة', 409, { missing: remain });
  }
  return allocations;
}

async function createSale(data, user) {
  requireDb();
  const {
    items = [], patientId = null, customerName = null,
    discount = 0, paymentMethod = 'cash', paidAmount = null, notes = null
  } = data;
  if (!items.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أضف صنفاً واحداً على الأقل', 400);

  return withTransaction(async (client) => {
    const lineRows = [];
    let subtotal = 0;
    for (const line of items) {
      const qty = Number(line.quantity);
      if (!line.itemId && !line.sku) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'صنف غير محدد', 400);
      if (!(qty > 0)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كمية غير صالحة', 400);
      const { rows } = await client.query(
        line.itemId
          ? `SELECT * FROM inventory_items WHERE id = $1 AND branch_id = $2 AND is_active = true FOR UPDATE`
          : `SELECT * FROM inventory_items WHERE sku = $1 AND branch_id = $2 AND is_active = true FOR UPDATE`,
        [line.itemId || line.sku, branchOf(user)]);
      const item = rows[0];
      if (!item) throw new AppError(ErrorCodes.NOT_FOUND, `الصنف غير موجود`, 404);
      if (Number(item.quantity) < qty) {
        throw new AppError(ErrorCodes.CONFLICT, `الكمية غير كافية: ${item.name}`, 409);
      }
      const unitPrice = line.unitPrice != null ? Money.normalize(line.unitPrice) : Money.normalize(item.sell_price || item.unit_cost);
      const allocs = await allocateFefo(client, item.id, qty);
      for (const a of allocs) {
        const lineTotal = Money.normalize(Number(unitPrice) * a.quantity);
        subtotal = Money.normalize(Number(subtotal) + Number(lineTotal));
        await client.query(
          `UPDATE inventory_lots SET quantity = quantity - $1 WHERE id = $2`,
          [a.quantity, a.lot.id]);
        const { rows: afterItem } = await client.query(
          `UPDATE inventory_items SET quantity = quantity - $1, updated_at = NOW() WHERE id = $2 RETURNING quantity`,
          [a.quantity, item.id]);
        await client.query(
          `INSERT INTO inventory_movements (item_id, lot_id, movement_type, quantity, balance_after, reason, reference_type, branch_id, created_by)
           VALUES ($1,$2,'out',$3,$4,$5,'pharmacy_sale',$6,$7)`,
          [item.id, a.lot.id, a.quantity, afterItem[0].quantity, `بيع ${item.name}`, branchOf(user), user?.id ?? null]);
        lineRows.push({
          itemId: item.id, name: item.name, lotId: a.lot.id, lotNumber: a.lot.lot_number,
          expiryDate: a.lot.expiry_date, quantity: a.quantity,
          unitCost: a.lot.unit_cost, unitPrice, lineTotal
        });
      }
    }
    const disc = Money.normalize(discount || 0);
    const total = Money.normalize(Math.max(0, Number(subtotal) - Number(disc)));
    const paid = paidAmount != null ? Money.normalize(paidAmount) : total;
    const { rows: saleRows } = await client.query(
      `INSERT INTO pharmacy_sales
         (invoice_number, patient_id, customer_name, subtotal, discount, total, paid_amount, payment_method, notes, branch_id, created_by)
       VALUES ('PH' || lpad(nextval('pharmacy_invoice_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [patientId, customerName, subtotal, disc, total, paid, paymentMethod, notes, branchOf(user), user?.id ?? null]);
    const sale = saleRows[0];
    for (const ln of lineRows) {
      await client.query(
        `INSERT INTO pharmacy_sale_items
           (sale_id, item_id, lot_id, lot_number, expiry_date, quantity, unit_cost, unit_price, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [sale.id, ln.itemId, ln.lotId, ln.lotNumber, ln.expiryDate, ln.quantity, ln.unitCost, ln.unitPrice, ln.lineTotal]);
    }
    // Link movements to sale
    await client.query(
      `UPDATE inventory_movements SET reference_id = $1
        WHERE reference_type = 'pharmacy_sale' AND reference_id IS NULL AND created_by IS NOT DISTINCT FROM $2
          AND created_at > NOW() - INTERVAL '1 minute'`,
      [String(sale.id), user?.id ?? null]).catch(() => {});

    await audit.record(client, { user, action: 'pharmacy.sale', entity: 'pharmacy_sale', entityId: sale.id,
      after: { invoiceNumber: sale.invoice_number, total } });
    logger.info('Pharmacy sale', { invoice: sale.invoice_number, total });
    return getSale(sale.id, user, client);
  }, user);
}

async function getSale(id, user, client) {
  requireDb();
  const q = client || getPool();
  const { rows } = await q.query(
    `SELECT * FROM pharmacy_sales WHERE id = $1 AND branch_id = $2`, [id, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'فاتورة الصيدلية غير موجودة', 404);
  const s = rows[0];
  const { rows: items } = await q.query(
    `SELECT si.*, i.name, i.sku FROM pharmacy_sale_items si
       JOIN inventory_items i ON i.id = si.item_id WHERE si.sale_id = $1`, [id]);
  return {
    id: s.id, invoiceNumber: s.invoice_number, patientId: s.patient_id, customerName: s.customer_name,
    subtotal: Number(s.subtotal), discount: Number(s.discount), total: Number(s.total),
    paidAmount: Number(s.paid_amount), paymentMethod: s.payment_method, status: s.status,
    notes: s.notes, createdAt: s.created_at,
    items: items.map((x) => ({
      id: x.id, itemId: x.item_id, sku: x.sku, name: x.name, lotNumber: x.lot_number,
      expiryDate: x.expiry_date, quantity: Number(x.quantity), unitPrice: Number(x.unit_price),
      unitCost: Number(x.unit_cost), lineTotal: Number(x.line_total)
    }))
  };
}

async function listSales({ from, to, limit = 50 } = {}, user) {
  requireDb();
  const params = [branchOf(user)];
  const where = ['branch_id = $1'];
  if (from) { params.push(from); where.push(`created_at::date >= $${params.length}::date`); }
  if (to) { params.push(to); where.push(`created_at::date <= $${params.length}::date`); }
  params.push(Math.min(Number(limit) || 50, 200));
  const { rows } = await getPool().query(
    `SELECT id, invoice_number, customer_name, patient_id, total, paid_amount, payment_method, status, created_at
       FROM pharmacy_sales WHERE ${where.join(' AND ')}
       ORDER BY created_at DESC LIMIT $${params.length}`, params);
  return rows.map((s) => ({
    id: s.id, invoiceNumber: s.invoice_number, customerName: s.customer_name, patientId: s.patient_id,
    total: Number(s.total), paidAmount: Number(s.paid_amount), paymentMethod: s.payment_method,
    status: s.status, createdAt: s.created_at
  }));
}

async function voidSale(id, reason, user) {
  requireDb();
  return withTransaction(async (client) => {
    const sale = await getSale(id, user, client);
    if (sale.status !== 'completed') throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن إلغاء هذه الفاتورة', 409);
    for (const ln of sale.items) {
      if (!ln.lotNumber) continue;
      const { rows: lots } = await client.query(
        `SELECT l.* FROM inventory_lots l WHERE l.id = $1 FOR UPDATE`, [ln.itemId && null]);
      // restore by lot_id from sale items
    }
    // Proper restore
    const { rows: rawItems } = await client.query(
      `SELECT * FROM pharmacy_sale_items WHERE sale_id = $1`, [id]);
    for (const ln of rawItems) {
      await client.query(`UPDATE inventory_lots SET quantity = quantity + $1 WHERE id = $2`, [ln.quantity, ln.lot_id]);
      const { rows: after } = await client.query(
        `UPDATE inventory_items SET quantity = quantity + $1, updated_at = NOW() WHERE id = $2 RETURNING quantity`,
        [ln.quantity, ln.item_id]);
      await client.query(
        `INSERT INTO inventory_movements (item_id, lot_id, movement_type, quantity, balance_after, reason, reference_type, reference_id, branch_id, created_by)
         VALUES ($1,$2,'in',$3,$4,$5,'pharmacy_void',$6,$7,$8)`,
        [ln.item_id, ln.lot_id, ln.quantity, after[0].quantity, reason || 'إلغاء فاتورة صيدلية',
         String(id), branchOf(user), user?.id ?? null]);
    }
    await client.query(
      `UPDATE pharmacy_sales SET status = 'voided', notes = COALESCE(notes,'') || $2 WHERE id = $1`,
      [id, reason ? `\nإلغاء: ${reason}` : '\nملغاة']);
    await audit.record(client, { user, action: 'pharmacy.void', entity: 'pharmacy_sale', entityId: id, after: { reason } });
    return getSale(id, user, client);
  }, user);
}

async function dashboard(user) {
  requireDb();
  const branchId = branchOf(user);
  const pool = getPool();
  const today = new Date().toLocaleDateString('en-CA');
  const [salesToday, lowStock, expiring, stockValue] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(total),0) AS amount, COALESCE(SUM(total - (
          SELECT COALESCE(SUM(unit_cost * quantity),0) FROM pharmacy_sale_items si WHERE si.sale_id = pharmacy_sales.id
        )),0) AS profit
         FROM pharmacy_sales WHERE branch_id = $1 AND status = 'completed'
          AND (created_at AT TIME ZONE 'Africa/Cairo')::date = $2::date`, [branchId, today]),
    pool.query(
      `SELECT COUNT(*)::int AS n FROM inventory_items
        WHERE branch_id = $1 AND is_active AND category = 'drug' AND quantity <= COALESCE(reorder_level, min_stock)`, [branchId]),
    pool.query(
      `SELECT COUNT(*)::int AS n FROM inventory_lots l
         JOIN inventory_items i ON i.id = l.item_id
        WHERE i.branch_id = $1 AND l.quantity > 0 AND l.expiry_date IS NOT NULL
          AND l.expiry_date <= CURRENT_DATE + INTERVAL '90 days'`, [branchId]),
    pool.query(
      `SELECT COALESCE(SUM(l.quantity * l.unit_cost),0) AS cost_value,
              COALESCE(SUM(l.quantity * i.sell_price),0) AS sell_value
         FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id
        WHERE i.branch_id = $1 AND i.category = 'drug' AND l.quantity > 0`, [branchId])
  ]);
  return {
    date: today,
    salesCount: salesToday.rows[0].n,
    salesAmount: Number(salesToday.rows[0].amount),
    estimatedProfit: Number(salesToday.rows[0].profit),
    lowStockCount: lowStock.rows[0].n,
    expiringLots90d: expiring.rows[0].n,
    stockCostValue: Number(stockValue.rows[0].cost_value),
    stockSellValue: Number(stockValue.rows[0].sell_value)
  };
}

async function listLots(itemId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT l.* FROM inventory_lots l
       JOIN inventory_items i ON i.id = l.item_id
      WHERE l.item_id = $1 AND i.branch_id = $2 AND l.quantity > 0
      ORDER BY (l.expiry_date IS NULL) ASC, l.expiry_date ASC`, [itemId, branchOf(user)]);
  return rows.map((l) => ({
    id: l.id, lotNumber: l.lot_number, expiryDate: l.expiry_date,
    quantity: Number(l.quantity), unitCost: Number(l.unit_cost)
  }));
}

async function expiringReport(days = 90, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT i.sku, i.name, l.lot_number, l.expiry_date, l.quantity, l.unit_cost, i.sell_price
       FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id
      WHERE i.branch_id = $1 AND i.category = 'drug' AND l.quantity > 0 AND l.expiry_date IS NOT NULL
        AND l.expiry_date <= CURRENT_DATE + ($2::int || ' days')::interval
      ORDER BY l.expiry_date ASC LIMIT 200`, [branchOf(user), Number(days) || 90]);
  return rows.map((r) => ({
    sku: r.sku, name: r.name, lotNumber: r.lot_number, expiryDate: r.expiry_date,
    quantity: Number(r.quantity), unitCost: Number(r.unit_cost), sellPrice: Number(r.sell_price)
  }));
}

module.exports = {
  searchDrugs, upsertDrug, receiveStock, createSale, getSale, listSales, voidSale,
  dashboard, listLots, expiringReport
};
