/**
 * Pharmacy Service — Egyptian-style operational pharmacy
 * FEFO dispense, lot/expiry, POS sales, returns, valuation, search
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { Money } = require('../../core/money/Money');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { businessToday } = require('../../core/time/businessDay');
const ledger = require('../ledger/ledger.service');
const stock = require('../inventory/stock');
const { hasPermission } = require('../../../../../packages/shared/roles');

// Loaded lazily: billing pulls in many modules and pharmacy is required early.
const billing = () => require('../billing/billing.service');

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
    isControlled: !!r.is_controlled,
    scheduleClass: r.schedule_class || (r.is_controlled ? 'table1' : 'none'),
    vatRate: r.vat_rate != null ? Number(r.vat_rate) : 14,
    isActive: r.is_active, branchId: r.branch_id
  };
}

async function searchDrugs({ q, barcode, includeZero = false, scheduleClass = null } = {}, user) {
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
  if (scheduleClass && scheduleClass !== 'all') {
    params.push(scheduleClass);
    where.push(`i.schedule_class = $${params.length}`);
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

async function upsertDrug(input, user) {
  requireDb();
  const branchId = branchOf(user);
  if (!input?.sku || !input?.name) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكود والاسم مطلوبان', 400);
  return withTransaction(async (client) => {
    // Saving a drug that exists keeps every field the request does not send: a form that leaves the price,
    // the cost, the VAT rate or the schedule empty does not reset them to 0 / 14% / "not controlled".
    const { rows: [cur] } = await client.query(
      'SELECT * FROM inventory_items WHERE branch_id = $1 AND sku = $2 FOR UPDATE', [branchId, input.sku]);
    const sent = (k) => input[k] !== undefined && input[k] !== null && input[k] !== '';
    const data = { ...input };
    if (cur) {
      const keep = { genericName: cur.generic_name, manufacturer: cur.manufacturer, barcode: cur.barcode, unit: cur.unit,
        minStock: cur.min_stock, reorderLevel: cur.reorder_level, unitCost: cur.unit_cost, sellPrice: cur.sell_price,
        scheduleClass: cur.schedule_class, vatRate: cur.vat_rate };
      for (const [k, v] of Object.entries(keep)) if (!sent(k)) data[k] = v;
      if (!sent('isControlled')) data.isControlled = cur.is_controlled;
    }
    const {
      sku, name, genericName = null, manufacturer = null, barcode = null,
      unit = 'علبة', minStock = 10, reorderLevel = null,
      unitCost = 0, sellPrice = 0, isControlled = false,
      scheduleClass = 'none', vatRate = 14
    } = data;
    const allowed = ['none', 'table1', 'table2', 'table3', 'narcotic'];
    const sched = allowed.includes(scheduleClass) ? scheduleClass : 'none';
    const controlled = !!isControlled || sched !== 'none';
    const { rows } = await client.query(
      `INSERT INTO inventory_items
         (sku, name, category, unit, min_stock, quantity, unit_cost, sell_price, barcode, generic_name, manufacturer, is_controlled, schedule_class, vat_rate, reorder_level, branch_id, created_by, updated_by)
       VALUES ($1,$2,'drug',$3,$4,0,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)
       ON CONFLICT (branch_id, sku) DO UPDATE SET
         name = EXCLUDED.name, unit = EXCLUDED.unit, min_stock = EXCLUDED.min_stock,
         unit_cost = EXCLUDED.unit_cost, sell_price = EXCLUDED.sell_price, barcode = EXCLUDED.barcode,
         generic_name = EXCLUDED.generic_name, manufacturer = EXCLUDED.manufacturer,
         is_controlled = EXCLUDED.is_controlled, schedule_class = EXCLUDED.schedule_class,
         vat_rate = EXCLUDED.vat_rate, reorder_level = EXCLUDED.reorder_level,
         updated_by = EXCLUDED.updated_by, updated_at = NOW(), is_active = true
       RETURNING *`,
      [sku, name, unit, minStock, Money.normalize(unitCost), Money.normalize(sellPrice),
       barcode, genericName, manufacturer, controlled, sched, vatRateOf(vatRate),
       reorderLevel != null ? reorderLevel : minStock, branchId, user?.id ?? null]);
    await audit.record(client, { user, action: 'pharmacy.upsert_drug', entity: 'inventory_item', entityId: rows[0].id, after: { sku, name } });
    return mapItem(rows[0]);
  }, user);
}

/** A VAT rate of 0 is a real rate (exempt), not a missing one (F-AP-02). */
function vatRateOf(value, fallback = 14) {
  if (value == null || value === '') return Number(fallback);
  const r = Number(value);
  if (!Number.isFinite(r) || r < 0 || r > 100) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نسبة ضريبة غير صالحة', 400, { fields: ['vatRate'] });
  return r;
}

/**
 * Receive stock with lot + expiry outside a supplier invoice (توريد). The goods are owed to a
 * supplier whose invoice has not been entered yet: Dr inventory / Cr goods received not invoiced
 * (F-INV-01). The supplier invoice clears that account when it arrives.
 */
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
    const added = await stock.addToLot(client, { item, lotNumber, expiryDate, quantity: qty, unitCost, userId: user?.id });
    if (sellPrice != null) {
      await client.query('UPDATE inventory_items SET sell_price = $1 WHERE id = $2', [Money.normalize(sellPrice), item.id]);
    }
    const mv = await stock.recordMovement(client, {
      itemId: item.id, lotId: added.lotId, type: 'in', quantity: qty, balanceAfter: added.balanceAfter, reason,
      referenceType: 'pharmacy_receive', branchId: branchOf(user), userId: user?.id
    });
    await stock.postStock(client, {
      amount: added.value, debit: stock.StockAccounts.INVENTORY, credit: stock.StockAccounts.GOODS_NOT_INVOICED,
      description: `توريد صيدلية ${item.name} تشغيلة ${added.lotNumber}`, memo: 'بضاعة مستلمة لم ترد فاتورتها',
      branchId: branchOf(user), userId: user?.id, referenceType: 'stock_receipt', referenceId: mv.id
    });
    const { rows: upd } = await client.query('SELECT * FROM inventory_items WHERE id = $1', [item.id]);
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
    // Expired lots are left out by date in Cairo (the session time zone), not by the server's clock.
    `SELECT * FROM inventory_lots WHERE item_id = $1 AND quantity > 0
        AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
      ORDER BY (expiry_date IS NULL) ASC, expiry_date ASC, id ASC FOR UPDATE`, [itemId]);
  let remain = Number(qtyNeeded);
  const allocations = [];
  for (const lot of lots) {
    if (remain <= 0) break;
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

/** Lock inventory items named by itemId or sku, in id order. Rows that don't exist are skipped here. */
async function lockItemsInOrder(client, lines, branchId) {
  const ids = [];
  const skus = [];
  for (const l of lines || []) {
    if (l && l.itemId != null && Number.isInteger(Number(l.itemId))) ids.push(Number(l.itemId));
    else if (l && l.sku) skus.push(String(l.sku));
  }
  if (!ids.length && !skus.length) return;
  await client.query(
    `SELECT id FROM inventory_items WHERE branch_id = $1 AND (id = ANY($2::bigint[]) OR sku = ANY($3::text[]))
      ORDER BY id FOR UPDATE`, [branchId, ids, skus]);
}

/** Debit side of a sale: the drawer for cash, the bank for card/transfer, receivables for credit (آجل). */
function saleAccount(method) {
  if (method === 'cash') return ledger.Accounts.CASH;
  if (method === 'credit') return ledger.Accounts.AR;
  return ledger.Accounts.BANK;
}

/** The seller's open pharmacy-drawer shift, locked. Cash must land in (or leave) a counted drawer. */
async function lockPharmacyShift(client, user, action) {
  const { rows } = await client.query(
    `SELECT id FROM shifts WHERE user_id = $1 AND status = 'open' AND drawer = 'pharmacy'
      ORDER BY opened_at DESC, id DESC LIMIT 1 FOR UPDATE`, [user?.id]);
  if (!rows[0]) {
    throw new AppError(ErrorCodes.FINANCIAL_LOCK, `افتح وردية الصيدلية أولاً قبل ${action} نقداً`, 409);
  }
  return rows[0].id;
}

/** A scheduled (جدول) or controlled item: sold only to a patient against an open prescription line. */
function isControlledItem(item) {
  return !!item.is_controlled || (item.schedule_class != null && item.schedule_class !== 'none');
}

/**
 * The open prescription line that covers selling `qty` of a controlled item to the patient, locked.
 * What is left on a line is its quantity less what was already handed over: the larger of the
 * quantity recorded as dispensed and the quantity sold against it in the controlled register
 * (voided sales excluded), less what earlier lines of this same sale take (`pending`).
 */
async function controlledRxLine(client, { item, qty, patientId, prescriptionItemId, pending, user }) {
  const sched = item.schedule_class && item.schedule_class !== 'none' ? item.schedule_class : 'controlled';
  if (!patientId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR,
      `${item.name} دواء مراقب (جدول) ولا يُباع إلا لمريض مسجل بوصفة طبية مفتوحة`, 400,
      { fields: ['patientId'], itemId: Number(item.id), scheduleClass: sched });
  }
  const params = [patientId, branchOf(user), item.id];
  let pick = '';
  if (prescriptionItemId) { params.push(prescriptionItemId); pick = `AND pi.id = $${params.length}`; }
  const { rows } = await client.query(
    `SELECT pi.id, pi.prescription_id, pi.quantity, pi.dispensed_quantity, p.prescriber_id,
            COALESCE((SELECT SUM(r.quantity) FROM pharmacy_controlled_register r
                       WHERE r.prescription_item_id = pi.id AND r.voided_at IS NULL), 0) AS sold
       FROM prescription_items pi JOIN prescriptions p ON p.id = pi.prescription_id
      WHERE p.patient_id = $1 AND p.branch_id = $2 AND pi.item_id = $3
        AND p.status IN ('active', 'partially_dispensed') ${pick}
      ORDER BY p.created_at ASC, pi.id ASC
        FOR UPDATE OF p`, params);
  for (const r of rows) {
    const used = Math.max(Number(r.dispensed_quantity), Number(r.sold)) + (pending.get(Number(r.id)) || 0);
    const left = Math.round((Number(r.quantity) - used) * 1000) / 1000;
    if (left >= qty) {
      pending.set(Number(r.id), (pending.get(Number(r.id)) || 0) + qty);
      return { prescriptionId: Number(r.prescription_id), prescriptionItemId: Number(r.id), prescriberId: r.prescriber_id, scheduleClass: sched };
    }
  }
  throw new AppError(ErrorCodes.CONFLICT,
    `${item.name} دواء مراقب (جدول): لا توجد وصفة مفتوحة لهذا المريض تغطي الكمية المطلوبة (${qty})`, 409,
    { itemId: Number(item.id), scheduleClass: sched, requiresPrescription: true });
}

/**
 * VAT inside each sale line (F-PH-02). The shelf price includes VAT, so a line's VAT is
 * amount x rate / (100 + rate), on the line amount less its share of the sale discount
 * (shared in proportion to the line amounts, the last line taking the rounding). A rate of 0
 * (exempt medicine) gives no VAT. Sets vatAmount on each line and returns the sale's VAT.
 */
function allocateSaleVat(lines, subtotal, discount) {
  let vat = '0.00';
  let discLeft = Money.normalize(discount || 0);
  const sub = Number(subtotal);
  lines.forEach((ln, i) => {
    let share = '0.00';
    if (Money.isPositive(discLeft) && sub > 0) {
      share = i === lines.length - 1 ? discLeft : Money.normalize(Number(discount) * Number(ln.lineTotal) / sub);
      if (Money.compare(share, discLeft) > 0) share = discLeft;
      if (Money.compare(share, ln.lineTotal) > 0) share = Money.normalize(ln.lineTotal);
      discLeft = Money.subtract(discLeft, share);
    }
    const rate = Number(ln.vatRate) || 0;
    const net = Money.subtract(ln.lineTotal, share);
    ln.vatAmount = rate > 0 && Money.isPositive(net) ? Money.normalize(Number(net) * rate / (100 + rate)) : '0.00';
    vat = Money.add(vat, ln.vatAmount);
  });
  return vat;
}

async function createSale(data, user) {
  requireDb();
  const {
    items = [], patientId = null, customerName = null,
    discount = 0, paymentMethod = 'cash', paidAmount = null, notes = null,
    discountReason = null, approvalUsername = null, approvalPassword = null, approvalCode = null
  } = data;
  if (!items.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أضف صنفاً واحداً على الأقل', 400);
  const canSetPrice = hasPermission(user?.roles || [], 'price:approve');
  if (paymentMethod === 'credit' && !patientId && !(customerName && String(customerName).trim())) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'البيع الآجل يحتاج مريضاً أو اسم عميل حتى يمكن تحصيله لاحقاً', 400,
      { fields: ['customerName'] });
  }

  return withTransaction(async (client) => {
    if (patientId) {
      const patient = await client.query(
        'SELECT id FROM patients WHERE id = $1 AND branch_id = $2 AND is_active = true',
        [patientId, branchOf(user)]);
      if (!patient.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    }
    // Lock the sale's items in id order before anything else, the same order a write-off uses, so two
    // sales, or a sale and a write-off, waiting on each other's items can't deadlock.
    await lockItemsInOrder(client, items, branchOf(user));
    const lineRows = [];
    const movementIds = [];
    const rxPending = new Map();
    let subtotal = '0.00';
    for (const line of items) {
      const qty = Number(line.quantity);
      if (!line.itemId && !line.sku) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'صنف غير محدد', 400);
      if (!(qty > 0) || Math.round(qty * 1000) !== qty * 1000) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كمية غير صالحة', 400);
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
      // Controlled / scheduled drugs go only to a patient against an open prescription line.
      const rx = isControlledItem(item)
        ? await controlledRxLine(client, { item, qty, patientId, prescriptionItemId: line.prescriptionItemId, pending: rxPending, user })
        : null;
      // The catalogue sell price wins. A different price needs price:approve;
      // an item with no sell price must be priced explicitly.
      const listPrice = Money.normalize(item.sell_price || 0);
      let unitPrice = Money.isPositive(listPrice) ? listPrice : Money.normalize(item.unit_cost || 0);
      if (line.unitPrice != null && line.unitPrice !== '') {
        let asked;
        try { asked = Money.normalize(String(line.unitPrice)); } catch {
          throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سعر غير صالح', 400, { fields: ['unitPrice'] });
        }
        if (Money.compare(asked, 0) < 0) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سعر غير صالح', 400, { fields: ['unitPrice'] });
        if (!Money.equals(asked, unitPrice) && Money.isPositive(listPrice) && !canSetPrice) {
          throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION,
            `سعر ${item.name} في القائمة ${listPrice}، وتغييره يحتاج صلاحية اعتماد السعر`, 403);
        }
        unitPrice = asked;
      }
      const allocs = await allocateFefo(client, item.id, qty);
      for (const a of allocs) {
        const lineTotal = Money.normalize(Number(unitPrice) * Number(a.quantity));
        subtotal = Money.add(subtotal, lineTotal);
        await client.query(
          `UPDATE inventory_lots SET quantity = quantity - $1 WHERE id = $2`,
          [a.quantity, a.lot.id]);
        const { rows: afterItem } = await client.query(
          `UPDATE inventory_items SET quantity = quantity - $1, updated_at = NOW() WHERE id = $2 RETURNING quantity`,
          [a.quantity, item.id]);
        const { rows: mv } = await client.query(
          `INSERT INTO inventory_movements (item_id, lot_id, movement_type, quantity, balance_after, reason, reference_type, branch_id, created_by)
           VALUES ($1,$2,'out',$3,$4,$5,'pharmacy_sale',$6,$7) RETURNING id`,
          [item.id, a.lot.id, a.quantity, afterItem[0].quantity, `بيع ${item.name}`, branchOf(user), user?.id ?? null]);
        movementIds.push(mv[0].id);
        lineRows.push({
          itemId: item.id, name: item.name, lotId: a.lot.id, lotNumber: a.lot.lot_number,
          expiryDate: a.lot.expiry_date, quantity: a.quantity,
          unitCost: a.lot.unit_cost, unitPrice, lineTotal, rx, balanceAfter: afterItem[0].quantity,
          vatRate: item.vat_rate != null ? Number(item.vat_rate) : 0
        });
      }
    }
    let disc;
    try { disc = Money.normalize(String(discount || 0)); } catch {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'خصم غير صالح', 400, { fields: ['discount'] });
    }
    if (Money.compare(disc, 0) < 0 || Money.compare(disc, subtotal) > 0) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الخصم لا يكون سالباً ولا أكبر من الإجمالي', 400, { fields: ['discount'] });
    }
    if (Money.isPositive(disc)) {
      // Same discount policy as invoices: a percentage above the seller's limit needs a supervisor.
      const percent = Math.ceil((Number(disc) / Number(subtotal)) * 10000) / 100;
      await billing().resolveDiscount(user, percent, discountReason, approvalUsername, approvalPassword, approvalCode);
    }
    const total = Money.subtract(subtotal, disc);
    const vatAmount = allocateSaleVat(lineRows, subtotal, disc);
    let paid;
    try { paid = paymentMethod === 'credit' ? '0.00' : (paidAmount != null ? Money.normalize(paidAmount) : total); } catch {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المبلغ المدفوع غير صالح', 400);
    }
    if (Money.compare(paid, 0) < 0 || Money.compare(paid, total) > 0) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المبلغ المدفوع لا يزيد عن إجمالي الفاتورة', 400);
    }
    // A cash, card or transfer sale is paid in full: the journal and the drawer take the whole total
    // as received, so a part payment would book money that never came in (F-PH-01). A customer who
    // pays later is a credit sale.
    if (paymentMethod !== 'credit' && !Money.equals(paid, total)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR,
        `البيع ${paymentMethod === 'cash' ? 'النقدي' : 'بالبطاقة أو التحويل'} يُدفع بالكامل (${total})، والبيع بالأجل يُسجَّل آجلاً`, 400,
        { fields: ['paidAmount'] });
    }
    const shiftId = paymentMethod === 'cash' ? await lockPharmacyShift(client, user, 'البيع') : null;
    const { rows: saleRows } = await client.query(
      `INSERT INTO pharmacy_sales
         (invoice_number, patient_id, customer_name, subtotal, discount, total, paid_amount, payment_method, notes, branch_id, created_by, shift_id, vat_amount)
       VALUES ('PH' || lpad(nextval('pharmacy_invoice_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING *`,
      [patientId, customerName, subtotal, disc, total, paid, paymentMethod, notes, branchOf(user), user?.id ?? null, shiftId, vatAmount]);
    const sale = saleRows[0];
    for (const ln of lineRows) {
      const { rows: [saleItem] } = await client.query(
        `INSERT INTO pharmacy_sale_items
           (sale_id, item_id, lot_id, lot_number, expiry_date, quantity, unit_cost, unit_price, line_total, vat_rate, vat_amount)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [sale.id, ln.itemId, ln.lotId, ln.lotNumber, ln.expiryDate, ln.quantity, ln.unitCost, ln.unitPrice, ln.lineTotal,
         ln.vatRate, ln.vatAmount]);
      if (ln.rx) {
        await client.query(
          `INSERT INTO pharmacy_controlled_register
             (sale_id, sale_item_id, item_id, schedule_class, lot_id, lot_number, quantity, balance_after,
              patient_id, prescription_id, prescription_item_id, prescriber_id, dispensed_by, branch_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [sale.id, saleItem.id, ln.itemId, ln.rx.scheduleClass, ln.lotId, ln.lotNumber, ln.quantity, ln.balanceAfter,
           patientId, ln.rx.prescriptionId, ln.rx.prescriptionItemId, ln.rx.prescriberId, user?.id ?? null, branchOf(user)]);
      }
    }
    // Link movements to sale
    await client.query(
      `UPDATE inventory_movements SET reference_id = $1 WHERE id = ANY($2::bigint[])`,
      [String(sale.id), movementIds]);

    // Accounting: cash/bank + revenue, COGS + inventory
    const cashAccount = saleAccount(paymentMethod);
    const totalNum = Number(total);
    const discNum = Number(disc);
    const cogs = lineRows.reduce((s, ln) => s + Number(ln.unitCost || 0) * Number(ln.quantity || 0), 0);
    const cogsN = Number(Money.normalize(cogs));
    const journalLines = [];
    if (totalNum > 0) {
      // The price paid includes VAT: revenue is the total less the VAT in it, and the VAT is owed (2200).
      journalLines.push({ accountCode: cashAccount, debit: totalNum, memo: paymentMethod === 'credit' ? 'بيع صيدلية آجل' : 'تحصيل بيع صيدلية' });
      journalLines.push({ accountCode: ledger.Accounts.PHARM_REV, credit: Number(Money.subtract(total, vatAmount)), memo: 'إيراد صيدلية' });
      if (Money.isPositive(vatAmount)) {
        journalLines.push({ accountCode: ledger.Accounts.VAT, credit: Number(vatAmount), memo: 'ضريبة قيمة مضافة على مبيعات الصيدلية' });
      }
    }
    if (cogsN > 0) {
      journalLines.push({ accountCode: '5100', debit: cogsN, memo: 'تكلفة بضاعة مباعة' });
      journalLines.push({ accountCode: ledger.Accounts.INV, credit: cogsN, memo: 'صرف مخزون' });
    }
    if (journalLines.length >= 2) {
      await ledger.postBalancedJournal(client, {
        description: `بيع صيدلية ${sale.invoice_number}${discNum ? ' (بعد خصم ' + discNum + ')' : ''}`,
        lines: journalLines,
        branchId: branchOf(user),
        createdBy: user?.id,
        referenceType: 'pharmacy_sale',
        referenceId: sale.id
      });
    }

    const controlled = lineRows.filter((ln) => ln.rx).map((ln) => ({
      itemId: ln.itemId, quantity: ln.quantity, prescriptionItemId: ln.rx.prescriptionItemId, scheduleClass: ln.rx.scheduleClass }));
    await audit.record(client, { user, action: 'pharmacy.sale', entity: 'pharmacy_sale', entityId: sale.id,
      after: { invoiceNumber: sale.invoice_number, total, vatAmount, ...(controlled.length ? { patientId, controlled } : {}) } });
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
    vatAmount: Number(s.vat_amount || 0),
    paidAmount: Number(s.paid_amount), paymentMethod: s.payment_method, status: s.status,
    notes: s.notes, createdAt: s.created_at,
    items: items.map((x) => ({
      id: x.id, itemId: x.item_id, sku: x.sku, name: x.name, lotNumber: x.lot_number,
      expiryDate: x.expiry_date, quantity: Number(x.quantity), unitPrice: Number(x.unit_price),
      unitCost: Number(x.unit_cost), lineTotal: Number(x.line_total),
      vatRate: x.vat_rate != null ? Number(x.vat_rate) : null, vatAmount: Number(x.vat_amount || 0)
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
    // Lock the sale row first so two concurrent voids cannot both restore stock.
    const { rows: locked } = await client.query(
      'SELECT id, status, created_by, payment_method FROM pharmacy_sales WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    if (!locked[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'فاتورة الصيدلية غير موجودة', 404);
    if (locked[0].status !== 'completed') throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن إلغاء هذه الفاتورة', 409);
    // A credit sale already partly collected cannot be voided whole: the void reverses the full
    // receivable, and the collected money would stay booked against nothing.
    const { rows: [collected] } = await client.query(
      'SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS v FROM pharmacy_sale_payments WHERE sale_id = $1', [id]);
    if (Money.isPositive(collected.v)) {
      throw new AppError(ErrorCodes.CONFLICT, `حُصّل من هذا البيع الآجل ${collected.v}؛ لا يُلغى بعد التحصيل`, 409);
    }
    if (locked[0].created_by != null && Number(locked[0].created_by) === Number(user?.id)
        && !(user?.roles || []).includes('super_admin')) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكن إلغاء فاتورة بعتها بنفسك؛ يلغيها زميل أو مشرف', 403);
    }
    // Cash handed back comes out of the voider's drawer.
    const voidShiftId = locked[0].payment_method === 'cash' ? await lockPharmacyShift(client, user, 'رد المبلغ') : null;
    const sale = await getSale(id, user, client);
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
    // The controlled register keeps its rows; they are marked voided so the prescription line is free again.
    await client.query(
      `UPDATE pharmacy_controlled_register SET voided_at = NOW(), voided_by = $2, void_reason = $3
        WHERE sale_id = $1 AND voided_at IS NULL`,
      [id, user?.id ?? null, reason || null]);
    await client.query(
      `UPDATE pharmacy_sales SET status = 'voided', void_shift_id = $3, notes = COALESCE(notes,'') || $2 WHERE id = $1 AND status = 'completed'`,
      [id, reason ? `\nإلغاء: ${reason}` : '\nملغاة', voidShiftId]);
    // What was dispensed against this sale is open again on the prescription.
    await require('../prescriptions/prescriptions.service').reverseDispensesForSale(client, id, user);
    // Reverse accounting
    const payMethod = sale.paymentMethod || 'cash';
    const cashAccount = saleAccount(payMethod);
    const totalNum = Number(sale.total || 0);
    const saleVat = Money.normalize(sale.vatAmount || 0);
    const cogs = (sale.items || []).reduce((s, ln) => s + Number(ln.unitCost || 0) * Number(ln.quantity || 0), 0);
    const cogsN = Number(Money.normalize(cogs));
    const revLines = [];
    if (totalNum > 0) {
      revLines.push({ accountCode: ledger.Accounts.PHARM_REV, debit: Number(Money.subtract(sale.total, saleVat)), memo: 'عكس إيراد' });
      if (Money.isPositive(saleVat)) {
        revLines.push({ accountCode: ledger.Accounts.VAT, debit: Number(saleVat), memo: 'عكس ضريبة مبيعات الصيدلية' });
      }
      revLines.push({ accountCode: cashAccount, credit: totalNum, memo: 'عكس تحصيل' });
    }
    if (cogsN > 0) {
      revLines.push({ accountCode: ledger.Accounts.INV, debit: cogsN, memo: 'إرجاع مخزون' });
      revLines.push({ accountCode: '5100', credit: cogsN, memo: 'عكس تكلفة' });
    }
    if (revLines.length >= 2) {
      await ledger.postBalancedJournal(client, {
        description: `إلغاء بيع صيدلية ${sale.invoiceNumber || id}`,
        lines: revLines,
        branchId: branchOf(user),
        createdBy: user?.id,
        referenceType: 'pharmacy_sale_void',
        referenceId: id
      });
    }
    await audit.record(client, { user, action: 'pharmacy.void', entity: 'pharmacy_sale', entityId: id, after: { reason } });
    return getSale(id, user, client);
  }, user);
}

/**
 * Collect a pharmacy credit sale, in full or in part (F-PH-03): Dr cash (the collector's pharmacy
 * drawer) or bank / Cr receivables 1300, and the sale's paid amount rises. Never above what is owed.
 */
async function collectCreditSale(id, data, user) {
  requireDb();
  const method = data?.method || 'cash';
  if (!['cash', 'card', 'transfer'].includes(method)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'طريقة الدفع غير صالحة', 400, { fields: ['method'] });
  let amount;
  try { amount = Money.normalize(String(data?.amount ?? '')); } catch {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المبلغ غير صالح', 400, { fields: ['amount'] });
  }
  if (!Money.isPositive(amount)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المبلغ غير صالح', 400, { fields: ['amount'] });
  return withTransaction(async (client) => {
    const { rows: [sale] } = await client.query(
      'SELECT * FROM pharmacy_sales WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    if (!sale) throw new AppError(ErrorCodes.NOT_FOUND, 'فاتورة الصيدلية غير موجودة', 404);
    if (sale.payment_method !== 'credit' || sale.status !== 'completed') {
      throw new AppError(ErrorCodes.CONFLICT, 'التحصيل لفواتير البيع الآجل القائمة فقط', 409);
    }
    const owed = Money.subtract(sale.total, sale.paid_amount);
    if (Money.compare(amount, owed) > 0) throw new AppError(ErrorCodes.CONFLICT, `المتبقي على الفاتورة ${owed} فقط`, 409);
    const shiftId = method === 'cash' ? await lockPharmacyShift(client, user, 'التحصيل') : null;
    const { rows: [rec] } = await client.query(
      `INSERT INTO pharmacy_sale_payments (receipt_number, sale_id, amount, method, shift_id, notes, received_by, branch_id)
       VALUES ('PC' || lpad(nextval('pharmacy_sale_payment_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [sale.id, amount, method, shiftId, data?.notes ? String(data.notes).slice(0, 1000) : null, user?.id ?? null, branchOf(user)]);
    const paid = Money.add(sale.paid_amount, amount);
    await client.query('UPDATE pharmacy_sales SET paid_amount = $1 WHERE id = $2', [paid, sale.id]);
    await ledger.postBalancedJournal(client, {
      description: `تحصيل بيع صيدلية آجل ${sale.invoice_number} ${rec.receipt_number}`,
      lines: [
        { accountCode: saleAccount(method), debit: amount, memo: 'تحصيل بيع آجل' },
        { accountCode: ledger.Accounts.AR, credit: amount, memo: 'ذمم عملاء الصيدلية' }
      ],
      branchId: branchOf(user), createdBy: user?.id, referenceType: 'pharmacy_credit_collection', referenceId: rec.id
    });
    await audit.record(client, { user, action: 'pharmacy.credit_collect', entity: 'pharmacy_sale', entityId: sale.id,
      after: { receiptNumber: rec.receipt_number, amount, method } });
    return {
      id: Number(rec.id), receiptNumber: rec.receipt_number, saleId: Number(sale.id), invoiceNumber: sale.invoice_number,
      amount: Number(amount), method, paid: Number(paid), remaining: Number(Money.subtract(sale.total, paid))
    };
  }, user);
}

/** Open pharmacy credit sales: who owes what, oldest first. */
async function listCreditSales({ q } = {}, user) {
  requireDb();
  const params = [branchOf(user)];
  let filter = '';
  if (q && String(q).trim()) {
    params.push(`%${String(q).trim()}%`);
    filter = `AND (s.invoice_number ILIKE $2 OR COALESCE(p.full_name, s.customer_name, '') ILIKE $2 OR COALESCE(p.mrn, '') ILIKE $2)`;
  }
  const { rows } = await getPool().query(
    `SELECT s.id, s.invoice_number, s.created_at, s.total, s.paid_amount, (s.total - s.paid_amount) AS remaining,
            s.patient_id, p.mrn, COALESCE(p.full_name, s.customer_name) AS customer
       FROM pharmacy_sales s LEFT JOIN patients p ON p.id = s.patient_id
      WHERE s.branch_id = $1 AND s.payment_method = 'credit' AND s.status = 'completed' AND s.total > s.paid_amount ${filter}
      ORDER BY s.created_at ASC LIMIT 500`, params);
  const items = rows.map((r) => ({
    id: Number(r.id), invoiceNumber: r.invoice_number, createdAt: r.created_at, customer: r.customer, mrn: r.mrn,
    patientId: r.patient_id, total: Number(r.total), paid: Number(r.paid_amount), remaining: Number(r.remaining)
  }));
  return { items, total: Number(rows.reduce((s, r) => Money.add(s, r.remaining), '0.00')) };
}

async function dashboard(user) {
  requireDb();
  const branchId = branchOf(user);
  const pool = getPool();
  const today = businessToday();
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



// ---------- Suppliers ----------
async function upsertSupplier(data, user) {
  requireDb();
  const { code, name, taxId = null, phone = null, address = null, active = true } = data;
  if (!code || !name) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كود واسم المورد مطلوبان', 400);
  const { rows } = await getPool().query(
    `INSERT INTO pharmacy_suppliers (code, name, tax_id, phone, address, active, branch_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (branch_id, code) DO UPDATE SET
       name = EXCLUDED.name, tax_id = EXCLUDED.tax_id, phone = EXCLUDED.phone,
       address = EXCLUDED.address, active = EXCLUDED.active
     RETURNING *`,
    [code, name, taxId, phone, address, !!active, branchOf(user)]);
  const r = rows[0];
  return { id: r.id, code: r.code, name: r.name, taxId: r.tax_id, phone: r.phone, address: r.address, active: r.active };
}

async function listSuppliers(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT * FROM pharmacy_suppliers WHERE branch_id = $1 ORDER BY name`, [branchOf(user)]);
  return rows.map((r) => ({
    id: r.id, code: r.code, name: r.name, taxId: r.tax_id, phone: r.phone, address: r.address, active: r.active
  }));
}

/**
 * Full purchase invoice → posts stock with lots.
 *
 * A line can be the invoice for goods already received by a pharmacy receipt (توريد), which put them
 * in stock against 2150 (goods received not invoiced). Such a line (againstReceipt) adds no stock: it
 * invoices the open receipts of that lot and clears 2150 instead of debiting inventory again. A line
 * for a lot that has open receipts must say which it is: againstReceipt, or newStock for a separate
 * delivery of the same lot (recorded in the audit). Otherwise the goods would be counted twice.
 *
 * VAT is charged on the value after the invoice discount, spread over the lines by their value.
 */
async function createPurchase(data, user) {
  requireDb();
  const {
    supplierId = null, supplierInvoiceNo = null, items = [],
    discount = 0, notes = null
  } = data;
  if (!items.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أضف بنود شراء', 400);

  return withTransaction(async (client) => {
    if (supplierId) {
      const supplier = await client.query(
        'SELECT id FROM pharmacy_suppliers WHERE id = $1 AND branch_id = $2 AND active = true',
        [supplierId, branchOf(user)]);
      if (!supplier.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المورد غير موجود', 404);
    }
    if (supplierInvoiceNo != null && String(supplierInvoiceNo).trim()) {
      // The trigger pharmacy_purchase_invoice_once holds the rule under concurrency; this gives the message first.
      const { rows: dup } = await client.query(
        `SELECT purchase_number FROM pharmacy_purchases
          WHERE branch_id = $1 AND supplier_id IS NOT DISTINCT FROM $2 AND lower(btrim(supplier_invoice_no)) = lower(btrim($3))`,
        [branchOf(user), supplierId, String(supplierInvoiceNo)]);
      if (dup[0]) {
        throw new AppError(ErrorCodes.CONFLICT, `فاتورة المورد رقم ${supplierInvoiceNo} مسجلة من قبل في ${dup[0].purchase_number}`, 409);
      }
    }
    let subtotal = 0;
    let vatAmount = 0;
    const prepared = [];
    for (const line of items) {
      const qty = Number(line.quantity);
      const cost = Money.normalize(line.unitCost);
      if (!line.sku && !line.itemId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'صنف غير محدد', 400);
      if (!(qty > 0) || !line.lotNumber) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كمية وتشغيلة مطلوبة', 400);
      const { rows } = await client.query(
        line.itemId
          ? `SELECT * FROM inventory_items WHERE id = $1 AND branch_id = $2 FOR UPDATE`
          : `SELECT * FROM inventory_items WHERE sku = $1 AND branch_id = $2 FOR UPDATE`,
        [line.itemId || line.sku, branchOf(user)]);
      if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الصنف غير موجود', 404);
      const item = rows[0];
      const vatRate = vatRateOf(line.vatRate, item.vat_rate != null ? item.vat_rate : 14);
      const lineSub = Money.normalize(Number(cost) * qty);
      subtotal = Money.normalize(Number(subtotal) + Number(lineSub));
      const lotNumber = String(line.lotNumber).trim();
      // Receipts of this lot still waiting for their invoice.
      const { rows: open } = await client.query(
        `SELECT m.id, m.quantity, l.unit_cost
           FROM inventory_movements m JOIN inventory_lots l ON l.id = m.lot_id
          WHERE m.item_id = $1 AND m.branch_id = $2 AND m.reference_type = 'pharmacy_receive'
            AND m.invoiced_purchase_id IS NULL AND lower(btrim(l.lot_number)) = lower($3)
          ORDER BY m.id
          FOR UPDATE OF m`,
        [item.id, branchOf(user), lotNumber]);
      const openQty = Math.round(open.reduce((a, m) => a + Number(m.quantity), 0) * 1000) / 1000;
      let receipts = [];
      if (line.againstReceipt) {
        if (!open.length) {
          throw new AppError(ErrorCodes.VALIDATION_ERROR,
            `مفيش توريد مفتوح للصنف ${item.name} تشغيلة ${lotNumber} — سجّل البند كبضاعة جديدة`, 400);
        }
        if (qty < openQty) {
          throw new AppError(ErrorCodes.VALIDATION_ERROR,
            `التوريد المفتوح للصنف ${item.name} تشغيلة ${lotNumber} كميته ${openQty}، والبند ${qty}. الفاتورة لازم تغطي التوريد كله`, 400);
        }
        receipts = open;
      } else if (open.length && !line.newStock) {
        throw new AppError(ErrorCodes.CONFLICT,
          `الصنف ${item.name} تشغيلة ${lotNumber} اتورّد قبل كده بكمية ${openQty} ولسه من غير فاتورة. ` +
          'لو الفاتورة دي عن نفس التوريد اختار "على توريد سابق"، ولو دي شحنة جديدة اختار "شحنة جديدة"', 409,
          { sku: item.sku, lotNumber, openQuantity: openQty });
      }
      const receivedQty = receipts.length ? openQty : 0;
      const receivedValue = receipts.reduce((a, m) => Money.add(a, Money.normalize(Number(m.unit_cost) * Number(m.quantity))), Money.normalize(0));
      const invoicedReceiptValue = Money.normalize(Number(cost) * receivedQty);
      prepared.push({ item, qty, cost, lotNumber, expiryDate: line.expiryDate || null, vatRate, lineSub,
        receipts, receivedQty, receivedValue, invoicedReceiptValue, newStock: !receipts.length && !!line.newStock && open.length > 0 });
    }
    let disc;
    try { disc = Money.normalize(discount || 0); } catch {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'خصم غير صالح', 400, { fields: ['discount'] });
    }
    if (Money.compare(disc, 0) < 0 || Money.compare(disc, subtotal) > 0) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الخصم لا يكون سالباً ولا أكبر من قيمة البنود', 400, { fields: ['discount'] });
    }
    // VAT on each line's value after its share of the invoice discount; the last line takes the rounding.
    let discLeft = disc;
    prepared.forEach((ln, i) => {
      const share = i === prepared.length - 1 || Money.compare(subtotal, 0) === 0
        ? discLeft
        : Money.normalize(Number(disc) * Number(ln.lineSub) / Number(subtotal));
      discLeft = Money.subtract(discLeft, share);
      ln.lineVat = Money.normalize(Number(Money.subtract(ln.lineSub, share)) * ln.vatRate / 100);
      vatAmount = Money.normalize(Number(vatAmount) + Number(ln.lineVat));
    });
    const total = Money.add(Money.subtract(subtotal, disc), vatAmount);

    const { rows: pur } = await client.query(
      `INSERT INTO pharmacy_purchases
         (purchase_number, supplier_id, supplier_invoice_no, subtotal, discount, vat_amount, total, status, notes, branch_id, created_by)
       VALUES ('PO' || lpad(nextval('pharmacy_purchase_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,'posted',$7,$8,$9)
       RETURNING *`,
      [supplierId, supplierInvoiceNo, subtotal, disc, vatAmount, total, notes, branchOf(user), user?.id ?? null]);
    const purchase = pur[0];

    for (const ln of prepared) {
      await client.query(
        `INSERT INTO pharmacy_purchase_items
           (purchase_id, item_id, lot_number, expiry_date, quantity, unit_cost, vat_rate, line_subtotal, line_vat, line_total, against_receipt)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [purchase.id, ln.item.id, ln.lotNumber, ln.expiryDate, ln.qty, ln.cost, ln.vatRate, ln.lineSub, ln.lineVat,
         Money.normalize(Number(ln.lineSub) + Number(ln.lineVat)), ln.receipts.length > 0]);

      if (ln.receipts.length) {
        await client.query('UPDATE inventory_movements SET invoiced_purchase_id = $1 WHERE id = ANY($2::bigint[])',
          [purchase.id, ln.receipts.map((m) => m.id)]);
      }
      // Quantity beyond what the receipts brought in is a delivery of its own and goes into stock.
      const extra = Math.round((ln.qty - ln.receivedQty) * 1000) / 1000;
      if (extra > 0) {
        const added = await stock.addToLot(client, {
          item: ln.item, lotNumber: ln.lotNumber, expiryDate: ln.expiryDate, quantity: extra, unitCost: ln.cost, userId: user?.id
        });
        await stock.recordMovement(client, {
          itemId: ln.item.id, lotId: added.lotId, type: 'in', quantity: extra, balanceAfter: added.balanceAfter,
          reason: 'فاتورة شراء ' + purchase.purchase_number, referenceType: 'pharmacy_purchase', referenceId: purchase.id,
          branchId: branchOf(user), userId: user?.id
        });
      }
    }
    const invoicedReceipts = prepared.filter((ln) => ln.receipts.length);
    const receiptsInvoiced = invoicedReceipts.reduce((a, ln) => Money.add(a, ln.invoicedReceiptValue), Money.normalize(0));
    const receiptsAtCost = invoicedReceipts.reduce((a, ln) => Money.add(a, ln.receivedValue), Money.normalize(0));
    const receiptDifference = Money.subtract(receiptsInvoiced, receiptsAtCost);
    // Accounting: the lots carry the line cost, so inventory is debited with the line subtotal and an
    // invoice discount is income (discount received), keeping 1400 equal to the lots at cost.
    // Input VAT reduces the VAT owed; the supplier is owed the invoice total.
    // Goods already received clear 2150 at the invoice price, as a supplier invoice on a receipt does;
    // a price that differs from the receipt is left on 2150 and reported for review (matchNote).
    const purLines = [
      { accountCode: ledger.Accounts.INV, debit: Money.subtract(subtotal, receiptsInvoiced), memo: 'مخزون مشتريات' },
      { accountCode: stock.StockAccounts.GOODS_NOT_INVOICED, debit: receiptsInvoiced, memo: 'بضاعة موردة مفوترة' },
      { accountCode: '2200', debit: vatAmount, memo: 'ضريبة مشتريات (قابلة للخصم)' },
      { accountCode: ledger.Accounts.AP, credit: total, memo: 'ذمم موردين' },
      { accountCode: stock.StockAccounts.PURCHASE_DISCOUNT, credit: disc, memo: 'خصم مكتسب' }
    ];
    await ledger.postBalancedJournal(client, {
      description: `شراء صيدلية ${purchase.purchase_number}${supplierInvoiceNo ? ' فاتورة مورد ' + supplierInvoiceNo : ''}`,
      lines: purLines,
      branchId: branchOf(user),
      createdBy: user?.id,
      referenceType: 'pharmacy_purchase',
      referenceId: purchase.id
    });
    const matchNote = Money.compare(receiptDifference, 0) !== 0
      ? `قيمة التوريد بالتكلفة ${receiptsAtCost} وقيمته في الفاتورة ${receiptsInvoiced}`
      : null;
    await audit.record(client, { user, action: 'pharmacy.purchase', entity: 'pharmacy_purchase', entityId: purchase.id,
      after: {
        purchaseNumber: purchase.purchase_number, total,
        againstReceipts: invoicedReceipts.map((ln) => ({ sku: ln.item.sku, lotNumber: ln.lotNumber, quantity: ln.receivedQty })),
        newStockDespiteOpenReceipt: prepared.filter((ln) => ln.newStock).map((ln) => ({ sku: ln.item.sku, lotNumber: ln.lotNumber })),
        matchNote
      } });
    return {
      id: purchase.id, purchaseNumber: purchase.purchase_number, subtotal: Number(subtotal),
      discount: Number(disc), vatAmount: Number(vatAmount), total: Number(total), status: 'posted', matchNote
    };
  }, user);
}

async function listPurchases({ limit = 50 } = {}, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT p.*, s.name AS supplier_name FROM pharmacy_purchases p
       LEFT JOIN pharmacy_suppliers s ON s.id = p.supplier_id
      WHERE p.branch_id = $1 ORDER BY p.created_at DESC LIMIT $2`,
    [branchOf(user), Math.min(Number(limit) || 50, 200)]);
  return rows.map((p) => ({
    id: p.id, purchaseNumber: p.purchase_number, supplierName: p.supplier_name,
    supplierInvoiceNo: p.supplier_invoice_no, subtotal: Number(p.subtotal),
    discount: Number(p.discount), vatAmount: Number(p.vat_amount), total: Number(p.total),
    status: p.status, createdAt: p.created_at
  }));
}

/** Periodic stock count */
async function createStockCount(data, user) {
  requireDb();
  const { items = [], notes = null, post = true } = data;
  if (!items.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أضف أصناف الجرد', 400);
  return withTransaction(async (client) => {
    const { rows: hdr } = await client.query(
      `INSERT INTO pharmacy_stock_counts (count_number, status, notes, branch_id, created_by)
       VALUES ('SC' || lpad(nextval('pharmacy_count_seq')::text, 8, '0'), $1, $2, $3, $4) RETURNING *`,
      [post ? 'posted' : 'draft', notes, branchOf(user), user?.id ?? null]);
    const count = hdr[0];
    // Lock in a stable order so two counts over the same items cannot deadlock.
    const ordered = [...items].sort((a, b) => Number(a.itemId) - Number(b.itemId));
    let shortage = '0.00';
    let surplus = '0.00';
    for (const line of ordered) {
      const { rows } = await client.query(
        `SELECT * FROM inventory_items WHERE id = $1 AND branch_id = $2 FOR UPDATE`,
        [line.itemId, branchOf(user)]);
      if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'صنف غير موجود في الجرد', 404);
      const item = rows[0];
      const systemQty = Number(item.quantity);
      const countedQty = Number(line.countedQty);
      if (!(countedQty >= 0)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكمية المعدودة غير صالحة', 400, { fields: ['countedQty'] });
      const variance = Math.round((countedQty - systemQty) * 1000) / 1000;
      await client.query(
        `INSERT INTO pharmacy_stock_count_items (count_id, item_id, system_qty, counted_qty, variance)
         VALUES ($1,$2,$3,$4,$5)`,
        [count.id, item.id, systemQty, countedQty, variance]);
      if (!post) continue;
      // The lots move with the item (F-INV-03), and the value of the difference is booked.
      const res = await stock.countTo(client, { item, countedQty, lotNumber: 'COUNT-' + count.count_number, userId: user?.id });
      if (Money.compare(res.value, 0) < 0) shortage = Money.subtract(shortage, res.value);
      else surplus = Money.add(surplus, res.value);
      if (variance !== 0) {
        await stock.recordMovement(client, {
          itemId: item.id, type: variance > 0 ? 'in' : 'out', quantity: Math.abs(variance), balanceAfter: res.balanceAfter,
          reason: 'تسوية جرد ' + count.count_number, referenceType: 'pharmacy_count', referenceId: count.id,
          branchId: branchOf(user), userId: user?.id
        });
      }
    }
    await stock.postStock(client, {
      amount: shortage, debit: stock.StockAccounts.COUNT_DIFFERENCE, credit: stock.StockAccounts.INVENTORY,
      description: `عجز جرد ${count.count_number}`, branchId: branchOf(user), userId: user?.id,
      referenceType: 'stock_count', referenceId: count.id
    });
    await stock.postStock(client, {
      amount: surplus, debit: stock.StockAccounts.INVENTORY, credit: stock.StockAccounts.COUNT_DIFFERENCE,
      description: `زيادة جرد ${count.count_number}`, branchId: branchOf(user), userId: user?.id,
      referenceType: 'stock_count', referenceId: count.id
    });
    await audit.record(client, { user, action: 'pharmacy.stock_count', entity: 'pharmacy_stock_count', entityId: count.id });
    return { id: count.id, countNumber: count.count_number, status: count.status };
  }, user);
}

async function listStockCounts(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT * FROM pharmacy_stock_counts WHERE branch_id = $1 ORDER BY created_at DESC LIMIT 50`, [branchOf(user)]);
  return rows.map((c) => ({
    id: c.id, countNumber: c.count_number, status: c.status, notes: c.notes, createdAt: c.created_at
  }));
}

/** Tax report: sales VAT-ish summary + purchases VAT */
async function taxReport({ from, to } = {}, user) {
  requireDb();
  const branchId = branchOf(user);
  const fromD = from || new Date().toISOString().slice(0, 7) + '-01';
  const toD = to || businessToday();
  const pool = getPool();
  const [sales, purchases] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(subtotal),0) AS subtotal, COALESCE(SUM(discount),0) AS discount,
              COALESCE(SUM(total),0) AS total, COALESCE(SUM(vat_amount),0) AS vat
         FROM pharmacy_sales
        WHERE branch_id = $1 AND status = 'completed' AND tax_report_included
          AND created_at::date BETWEEN $2::date AND $3::date`, [branchId, fromD, toD]),
    pool.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(subtotal),0) AS subtotal, COALESCE(SUM(discount),0) AS discount,
              COALESCE(SUM(vat_amount),0) AS vat, COALESCE(SUM(total),0) AS total
         FROM pharmacy_purchases
        WHERE branch_id = $1 AND status = 'posted'
          AND created_at::date BETWEEN $2::date AND $3::date`, [branchId, fromD, toD])
  ]);
  // Output VAT is what the sales posted to 2200 (their vat_amount): zero for exempt medicines and for
  // sales made before VAT was calculated, never an estimate on the total.
  const s = sales.rows[0];
  const p = purchases.rows[0];
  const salesVat = Money.normalize(s.vat);
  return {
    from: fromD, to: toD,
    sales: { count: s.n, subtotal: Number(s.subtotal), discount: Number(s.discount), total: Number(s.total), vat: Number(salesVat) },
    purchases: { count: p.n, subtotal: Number(p.subtotal), discount: Number(p.discount), total: Number(p.total), vat: Number(p.vat) },
    netVatPayable: Money.normalize(Number(salesVat) - Number(p.vat))
  };
}

async function listScheduledDrugs(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT * FROM inventory_items
      WHERE branch_id = $1 AND is_active AND category = 'drug' AND schedule_class <> 'none'
      ORDER BY schedule_class, name`, [branchOf(user)]);
  return rows.map(mapItem);
}

/** The controlled-drugs register: each controlled sale line with its patient, prescription and prescriber. */
async function listControlledRegister({ from, to, itemId, limit = 200 } = {}, user) {
  requireDb();
  const params = [branchOf(user)];
  const where = ['r.branch_id = $1'];
  if (from) { params.push(from); where.push(`r.created_at::date >= $${params.length}::date`); }
  if (to) { params.push(to); where.push(`r.created_at::date <= $${params.length}::date`); }
  if (itemId) { params.push(Number(itemId)); where.push(`r.item_id = $${params.length}`); }
  params.push(Math.min(Number(limit) || 200, 500));
  const { rows } = await getPool().query(
    `SELECT r.*, i.name AS item_name, i.sku, s.invoice_number, p.mrn, p.full_name AS patient_name,
            rx.rx_number, pr.full_name AS prescriber_name, u.full_name AS dispensed_by_name
       FROM pharmacy_controlled_register r
       JOIN inventory_items i ON i.id = r.item_id
       JOIN pharmacy_sales s ON s.id = r.sale_id
       JOIN patients p ON p.id = r.patient_id
       JOIN prescriptions rx ON rx.id = r.prescription_id
       LEFT JOIN users pr ON pr.id = r.prescriber_id
       LEFT JOIN users u ON u.id = r.dispensed_by
      WHERE ${where.join(' AND ')}
      ORDER BY r.created_at DESC, r.id DESC LIMIT $${params.length}`, params);
  return rows.map((r) => ({
    id: Number(r.id), createdAt: r.created_at, saleId: Number(r.sale_id), invoiceNumber: r.invoice_number,
    itemId: Number(r.item_id), sku: r.sku, name: r.item_name, scheduleClass: r.schedule_class,
    lotNumber: r.lot_number, quantity: Number(r.quantity), balanceAfter: r.balance_after != null ? Number(r.balance_after) : null,
    patientId: r.patient_id, mrn: r.mrn, patientName: r.patient_name,
    prescriptionId: Number(r.prescription_id), rxNumber: r.rx_number, prescriptionItemId: Number(r.prescription_item_id),
    prescriberName: r.prescriber_name, dispensedBy: r.dispensed_by_name,
    voidedAt: r.voided_at, voidReason: r.void_reason
  }));
}

// ---------- Expiry overview, write-off, low stock, item card ----------
async function expiryOverview(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT l.id AS lot_id, i.id AS item_id, i.sku, i.name, l.lot_number, l.expiry_date, l.quantity, l.unit_cost,
            (l.expiry_date - CURRENT_DATE) AS days_left,
            CASE WHEN l.expiry_date < CURRENT_DATE THEN 'expired'
                 WHEN l.expiry_date <= CURRENT_DATE + 30 THEN 'd30'
                 WHEN l.expiry_date <= CURRENT_DATE + 60 THEN 'd60'
                 ELSE 'd90' END AS bucket
       FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id
      WHERE i.branch_id = $1 AND i.category = 'drug' AND l.quantity > 0 AND l.expiry_date IS NOT NULL
        AND l.expiry_date <= CURRENT_DATE + 90
      ORDER BY l.expiry_date ASC, i.name ASC LIMIT 500`, [branchOf(user)]);
  const lots = rows.map((r) => ({
    lotId: Number(r.lot_id), itemId: Number(r.item_id), sku: r.sku, name: r.name, lotNumber: r.lot_number,
    expiryDate: r.expiry_date, quantity: Number(r.quantity), unitCost: Number(r.unit_cost),
    costValue: Number(Money.normalize(Number(r.quantity) * Number(r.unit_cost))),
    daysLeft: Number(r.days_left), bucket: r.bucket
  }));
  const totals = { expired: { lots: 0, cost: 0 }, d30: { lots: 0, cost: 0 }, d60: { lots: 0, cost: 0 }, d90: { lots: 0, cost: 0 } };
  for (const l of lots) {
    totals[l.bucket].lots += 1;
    totals[l.bucket].cost = Number(Money.normalize(totals[l.bucket].cost + l.costValue));
  }
  return { lots, totals };
}

async function writeOffLots(data, user) {
  requireDb();
  const { items = [], reasonType = 'expired', reason = null } = data || {};
  if (!['expired', 'damaged', 'other'].includes(reasonType)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سبب الإعدام غير صالح', 400);
  }
  if (!Array.isArray(items) || !items.length) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر تشغيلة واحدة على الأقل', 400);
  }
  if (reasonType !== 'expired' && !String(reason || '').trim()) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اكتب سبب الإعدام', 400);
  }
  const seen = new Set();
  for (const ln of items) {
    const id = Number(ln.lotId);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تشغيلة غير صالحة', 400);
    if (seen.has(id)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تشغيلة مكررة في نفس المحضر', 400);
    seen.add(id);
  }

  return withTransaction(async (client) => {
    const lines = [];
    let total = 0;
    // Lock the lots' items first, in id order, as a sale does, then the lots in id order, so a
    // write-off can't deadlock with another write-off or with a sale.
    const { rows: owners } = await client.query(
      `SELECT DISTINCT l.item_id FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id
        WHERE l.id = ANY($1::bigint[]) AND i.branch_id = $2`, [[...seen], branchOf(user)]);
    await lockItemsInOrder(client, owners.map((o) => ({ itemId: o.item_id })), branchOf(user));
    const ordered = [...items].sort((a, b) => Number(a.lotId) - Number(b.lotId));
    for (const ln of ordered) {
      const { rows } = await client.query(
        `SELECT l.*, i.name AS item_name, i.id AS item_id_ref
           FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id
          WHERE l.id = $1 AND i.branch_id = $2 AND i.category = 'drug' FOR UPDATE OF l`,
        [Number(ln.lotId), branchOf(user)]);
      const lot = rows[0];
      if (!lot) throw new AppError(ErrorCodes.NOT_FOUND, 'التشغيلة غير موجودة', 404);
      const available = Number(lot.quantity);
      if (!(available > 0)) throw new AppError(ErrorCodes.CONFLICT, `التشغيلة ${lot.lot_number} لا رصيد فيها`, 409);
      const qty = ln.quantity != null && ln.quantity !== '' ? Number(ln.quantity) : available;
      if (!(qty > 0) || qty > available) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, `كمية غير صالحة للتشغيلة ${lot.lot_number}`, 400);
      }
      if (reasonType === 'expired') {
        const { rows: chk } = await client.query('SELECT ($1::date < CURRENT_DATE) AS expired', [lot.expiry_date]);
        if (!lot.expiry_date || !chk[0].expired) {
          throw new AppError(ErrorCodes.CONFLICT, `التشغيلة ${lot.lot_number} لم تنتهِ صلاحيتها بعد`, 409);
        }
      }
      await client.query('UPDATE inventory_lots SET quantity = quantity - $1 WHERE id = $2', [qty, lot.id]);
      await client.query('SELECT id FROM inventory_items WHERE id = $1 FOR UPDATE', [lot.item_id]);
      const { rows: after } = await client.query(
        'UPDATE inventory_items SET quantity = quantity - $1, updated_at = NOW() WHERE id = $2 RETURNING quantity',
        [qty, lot.item_id]);
      const unitCost = Number(lot.unit_cost);
      const lineCost = Number(Money.normalize(qty * unitCost));
      total = Number(Money.normalize(total + lineCost));
      lines.push({
        itemId: Number(lot.item_id), lotId: Number(lot.id), lotNumber: lot.lot_number, expiryDate: lot.expiry_date,
        quantity: qty, unitCost, lineCost, balanceAfter: after[0].quantity, name: lot.item_name
      });
    }

    const { rows: wo } = await client.query(
      `INSERT INTO pharmacy_write_offs (writeoff_number, reason_type, reason, total_cost, branch_id, created_by)
       VALUES ('WO' || lpad(nextval('pharmacy_writeoff_seq')::text, 8, '0'), $1,$2,$3,$4,$5) RETURNING *`,
      [reasonType, reason ? String(reason).trim() : null, total, branchOf(user), user?.id ?? null]);
    const header = wo[0];
    for (const ln of lines) {
      await client.query(
        `INSERT INTO pharmacy_write_off_items (writeoff_id, item_id, lot_id, lot_number, expiry_date, quantity, unit_cost, line_cost)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [header.id, ln.itemId, ln.lotId, ln.lotNumber, ln.expiryDate, ln.quantity, ln.unitCost, ln.lineCost]);
      await client.query(
        `INSERT INTO inventory_movements (item_id, lot_id, movement_type, quantity, balance_after, reason, reference_type, reference_id, branch_id, created_by)
         VALUES ($1,$2,'out',$3,$4,$5,'pharmacy_writeoff',$6,$7,$8)`,
        [ln.itemId, ln.lotId, ln.quantity, ln.balanceAfter,
         `إعدام ${ln.name} (${reasonType === 'expired' ? 'منتهي الصلاحية' : reasonType === 'damaged' ? 'تالف' : 'أخرى'})`,
         String(header.id), branchOf(user), user?.id ?? null]);
    }
    if (total > 0) {
      await ledger.postBalancedJournal(client, {
        description: `إعدام أدوية ${header.writeoff_number}`,
        lines: [
          { accountCode: '5400', debit: total, memo: 'خسارة إعدام أدوية' },
          { accountCode: ledger.Accounts.INV, credit: total, memo: 'تخفيض المخزون' }
        ],
        branchId: branchOf(user), createdBy: user?.id, referenceType: 'pharmacy_writeoff', referenceId: header.id
      });
    }
    await audit.record(client, { user, action: 'pharmacy.writeoff', entity: 'pharmacy_write_off', entityId: header.id,
      after: { writeoffNumber: header.writeoff_number, reasonType, totalCost: total, lots: lines.length } });
    logger.info('Pharmacy write-off', { number: header.writeoff_number, total });
    return {
      id: Number(header.id), writeoffNumber: header.writeoff_number, reasonType, reason: header.reason,
      totalCost: total, createdAt: header.created_at,
      items: lines.map(({ balanceAfter, ...rest }) => rest)
    };
  }, user);
}

async function listWriteOffs({ limit = 50 } = {}, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT w.id, w.writeoff_number, w.reason_type, w.reason, w.total_cost, w.created_at,
            (SELECT COUNT(*)::int FROM pharmacy_write_off_items x WHERE x.writeoff_id = w.id) AS lots
       FROM pharmacy_write_offs w WHERE w.branch_id = $1
      ORDER BY w.created_at DESC LIMIT $2`, [branchOf(user), Math.min(Number(limit) || 50, 200)]);
  return rows.map((r) => ({
    id: Number(r.id), writeoffNumber: r.writeoff_number, reasonType: r.reason_type, reason: r.reason,
    totalCost: Number(r.total_cost), lots: r.lots, createdAt: r.created_at
  }));
}

async function lowStock(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT i.id, i.sku, i.name, i.quantity, COALESCE(i.reorder_level, i.min_stock) AS threshold
       FROM inventory_items i
      WHERE i.branch_id = $1 AND i.is_active AND i.category = 'drug'
        AND i.quantity <= COALESCE(i.reorder_level, i.min_stock)
      ORDER BY (i.quantity - COALESCE(i.reorder_level, i.min_stock)) ASC, i.name ASC LIMIT 300`, [branchOf(user)]);
  return rows.map((r) => ({
    id: Number(r.id), sku: r.sku, name: r.name, quantity: Number(r.quantity), threshold: Number(r.threshold),
    shortage: Math.max(0, Number(r.threshold) - Number(r.quantity))
  }));
}

async function itemMovements(itemId, { limit = 100 } = {}, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT m.id, m.movement_type, m.quantity, m.balance_after, m.reason, m.reference_type, m.reference_id,
            m.created_at, l.lot_number
       FROM inventory_movements m
       JOIN inventory_items i ON i.id = m.item_id
       LEFT JOIN inventory_lots l ON l.id = m.lot_id
      WHERE m.item_id = $1 AND i.branch_id = $2 AND i.category = 'drug'
      ORDER BY m.created_at DESC, m.id DESC LIMIT $3`, [itemId, branchOf(user), Math.min(Number(limit) || 100, 500)]);
  return rows.map((r) => ({
    id: Number(r.id), type: r.movement_type, quantity: Number(r.quantity), balanceAfter: Number(r.balance_after),
    reason: r.reason, referenceType: r.reference_type, referenceId: r.reference_id,
    lotNumber: r.lot_number, createdAt: r.created_at
  }));
}

module.exports = {
  collectCreditSale, listCreditSales,
  searchDrugs, upsertDrug, receiveStock, createSale, getSale, listSales, voidSale,
  dashboard, listLots, expiringReport,
  upsertSupplier, listSuppliers, createPurchase, listPurchases,
  createStockCount, listStockCounts, taxReport, listScheduledDrugs, listControlledRegister,
  expiryOverview, writeOffLots, listWriteOffs, lowStock, itemMovements
};

