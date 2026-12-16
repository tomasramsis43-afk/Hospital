const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { getPool, isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { Money } = require('../../core/money/Money');
const { businessToday } = require('../../core/time/businessDay');
const stock = require('../inventory/stock');
// Required lazily: the ledger service pulls in many modules.
const ledger = () => require('../ledger/ledger.service');

const branchOf = (user) => Number(user?.branchId || user?.branch_id || 1);
function requireDb() { if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'هذه العملية تحتاج قاعدة بيانات', 503); }
const text = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const num = (v, fallback = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };
function mapSupplier(r) { return { id: r.id, code: r.code, tradeName: r.trade_name, legalName: r.legal_name, nameEn: r.name_en, supplierType: r.supplier_type, status: r.status, taxId: r.tax_id, commercialRegister: r.commercial_register, taxRegistrationType: r.tax_registration_type, defaultVatRate: Number(r.default_vat_rate), phone: r.phone, email: r.email, website: r.website, notes: r.notes, branchId: r.branch_id, createdAt: r.created_at, updatedAt: r.updated_at, approvedAt: r.approved_at } }
function mapOrder(r) { return { id: r.id, orderNumber: r.order_number, supplierId: r.supplier_id, supplierName: r.supplier_name, status: r.status, expectedDelivery: r.expected_delivery, currency: r.currency, paymentTerms: r.payment_terms, subtotal: Number(r.subtotal), discount: Number(r.discount), vatAmount: Number(r.vat_amount), total: Number(r.total), createdAt: r.created_at } }

async function listSuppliers(filters = {}, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const params = [branchOf(user)]; const where = ['s.branch_id=$1'];
    if (filters.q) { params.push(`%${text(filters.q, 100)}%`); where.push(`(s.code ILIKE $${params.length} OR s.trade_name ILIKE $${params.length} OR COALESCE(s.legal_name,'') ILIKE $${params.length} OR COALESCE(s.tax_id,'') ILIKE $${params.length})`); }
    if (filters.status) { params.push(text(filters.status, 30)); where.push(`s.status=$${params.length}`); }
    const limit = Math.min(Math.max(num(filters.limit, 100), 1), 500); params.push(limit);
    const { rows } = await client.query(`SELECT s.*, COUNT(DISTINCT po.id)::int purchase_count, COALESCE(SUM(si.total-si.paid_amount),0) outstanding FROM suppliers s LEFT JOIN purchase_orders po ON po.supplier_id=s.id LEFT JOIN supplier_invoices si ON si.supplier_id=s.id AND si.status NOT IN ('voided','paid') WHERE ${where.join(' AND ')} GROUP BY s.id ORDER BY s.updated_at DESC LIMIT $${params.length}`, params);
    return rows.map((r) => ({ ...mapSupplier(r), purchaseCount: r.purchase_count, outstanding: Number(r.outstanding) }));
  });
}

async function getSupplier(id, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const q = await client.query('SELECT * FROM suppliers WHERE id=$1 AND branch_id=$2', [id, branchOf(user)]);
    if (!q.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المورد غير موجود', 404);
    const supplier = mapSupplier(q.rows[0]);
    const [cats, contacts, addresses, docs, banks, history, evals] = await Promise.all([
      client.query(`SELECT c.* FROM supplier_categories c JOIN supplier_category_links l ON l.category_id=c.id WHERE l.supplier_id=$1 ORDER BY c.name_ar`, [id]),
      client.query('SELECT * FROM supplier_contacts WHERE supplier_id=$1 ORDER BY is_primary DESC,id', [id]),
      client.query('SELECT * FROM supplier_addresses WHERE supplier_id=$1 ORDER BY is_primary DESC,id', [id]),
      client.query('SELECT * FROM supplier_documents WHERE supplier_id=$1 ORDER BY expires_at NULLS LAST,id DESC', [id]),
      client.query('SELECT id,bank_name,account_name,iban,currency,status,approved_at,created_at FROM supplier_bank_accounts WHERE supplier_id=$1 ORDER BY id DESC', [id]),
      client.query('SELECT * FROM supplier_status_history WHERE supplier_id=$1 ORDER BY created_at DESC LIMIT 100', [id]),
      client.query('SELECT * FROM supplier_evaluations WHERE supplier_id=$1 ORDER BY created_at DESC LIMIT 30', [id])
    ]);
    return { ...supplier, categories: cats.rows, contacts: contacts.rows, addresses: addresses.rows, documents: docs.rows, bankAccounts: banks.rows, statusHistory: history.rows, evaluations: evals.rows };
  });
}

async function createSupplier(data, user) {
  requireDb();
  const code = text(data.code, 40).toUpperCase(); const tradeName = text(data.tradeName || data.name, 200);
  if (!code || !tradeName) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كود واسم المورد مطلوبان', 400);
  return withTransaction(async (client) => {
    const { rows } = await client.query(`INSERT INTO suppliers(code,trade_name,legal_name,name_en,supplier_type,status,tax_id,commercial_register,tax_registration_type,default_vat_rate,phone,email,website,notes,branch_id,created_by,updated_by) VALUES($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15) RETURNING *`, [code, tradeName, text(data.legalName, 200) || null, text(data.nameEn, 200) || null, text(data.supplierType || 'company', 30), text(data.taxId, 60) || null, text(data.commercialRegister, 80) || null, text(data.taxRegistrationType, 40) || null, num(data.defaultVatRate, 14), text(data.phone, 40) || null, text(data.email, 200) || null, text(data.website, 240) || null, text(data.notes, 2000) || null, branchOf(user), user.id]);
    const supplier = rows[0];
    if (Array.isArray(data.categoryIds)) for (const categoryId of data.categoryIds.slice(0, 20)) await client.query('INSERT INTO supplier_category_links(supplier_id,category_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [supplier.id, categoryId]);
    if (data.contact?.name) await client.query('INSERT INTO supplier_contacts(supplier_id,name,job_title,phone,email,is_primary) VALUES($1,$2,$3,$4,$5,true)', [supplier.id, text(data.contact.name, 160), text(data.contact.jobTitle, 120) || null, text(data.contact.phone, 40) || null, text(data.contact.email, 200) || null]);
    await client.query('INSERT INTO supplier_status_history(supplier_id,to_status,reason,changed_by) VALUES($1,$2,$3,$4)', [supplier.id, 'draft', 'إنشاء مورد', user.id]);
    await audit.record(client, { user, action: 'supplier.create', entity: 'supplier', entityId: supplier.id, after: mapSupplier(supplier) });
    return getSupplierInClient(client, supplier.id);
  }, user);
}
async function getSupplierInClient(client, id) { const { rows } = await client.query('SELECT * FROM suppliers WHERE id=$1', [id]); return mapSupplier(rows[0]); }

async function updateSupplier(id, data, user) {
  requireDb();
  return withTransaction(async (client) => {
    const beforeQ = await client.query('SELECT * FROM suppliers WHERE id=$1 AND branch_id=$2 FOR UPDATE', [id, branchOf(user)]); if (!beforeQ.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المورد غير موجود', 404);
    const before = beforeQ.rows[0]; const allowed = ['tradeName','legalName','nameEn','supplierType','taxId','commercialRegister','taxRegistrationType','defaultVatRate','phone','email','website','notes'];
    const map = { tradeName:'trade_name', legalName:'legal_name', nameEn:'name_en', supplierType:'supplier_type', taxId:'tax_id', commercialRegister:'commercial_register', taxRegistrationType:'tax_registration_type', defaultVatRate:'default_vat_rate', phone:'phone', email:'email', website:'website', notes:'notes' };
    const sets = []; const vals = [];
    for (const key of allowed) if (data[key] !== undefined) { vals.push(key === 'defaultVatRate' ? num(data[key], 14) : (text(data[key], 2000) || null)); sets.push(`${map[key]}=$${vals.length}`); }
    if (!sets.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا توجد بيانات للتعديل', 400);
    vals.push(user.id, id, branchOf(user));
    const { rows } = await client.query(`UPDATE suppliers SET ${sets.join(',')},updated_by=$${vals.length-2},updated_at=NOW() WHERE id=$${vals.length-1} AND branch_id=$${vals.length} RETURNING *`, vals);
    await audit.record(client, { user, action: 'supplier.update', entity: 'supplier', entityId: id, before: mapSupplier(before), after: mapSupplier(rows[0]) });
    return mapSupplier(rows[0]);
  }, user);
}

async function changeStatus(id, status, reason, user) {
  requireDb();
  const allowed = ['pending_review','pending_approval','active','suspended','blocked','rejected']; if (!allowed.includes(status)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حالة المورد غير صالحة', 400);
  return withTransaction(async (client) => {
    const old = await client.query('SELECT * FROM suppliers WHERE id=$1 AND branch_id=$2 FOR UPDATE', [id, branchOf(user)]); if (!old.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المورد غير موجود', 404);
    if (['suspended','blocked','rejected'].includes(status) && !text(reason, 500)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سبب تغيير الحالة مطلوب', 400);
    const { rows } = await client.query(`UPDATE suppliers SET status=$1::text,rejection_reason=CASE WHEN $1::text='rejected' THEN $2::text ELSE rejection_reason END,suspension_reason=CASE WHEN $1::text IN ('suspended','blocked') THEN $2::text ELSE suspension_reason END,approved_by=CASE WHEN $1::text='active' THEN $3 ELSE approved_by END,approved_at=CASE WHEN $1::text='active' THEN NOW() ELSE approved_at END,updated_by=$3,updated_at=NOW() WHERE id=$4 RETURNING *`, [status, text(reason, 500) || null, user.id, id]);
    await client.query('INSERT INTO supplier_status_history(supplier_id,from_status,to_status,reason,changed_by) VALUES($1,$2,$3,$4,$5)', [id, old.rows[0].status, status, text(reason, 500) || null, user.id]);
    await audit.record(client, { user, action: `supplier.status.${status}`, entity: 'supplier', entityId: id, before: mapSupplier(old.rows[0]), after: mapSupplier(rows[0]) });
    return mapSupplier(rows[0]);
  }, user);
}

async function categories(user) { requireDb(); const { rows } = await getPool().query('SELECT * FROM supplier_categories WHERE is_active=true ORDER BY name_ar'); return rows; }

async function createPurchaseRequest(data, user) {
  requireDb(); if (!Array.isArray(data.items) || !data.items.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أضف بنود طلب الشراء', 400);
  return withTransaction(async (client) => {
    const h = await client.query(`INSERT INTO purchase_requests(request_number,branch_id,department_id,requested_by,priority,required_by,reason,status) VALUES('PR'||lpad(nextval('purchase_request_seq')::text,8,'0'),$1,$2,$3,$4,$5,$6,'submitted') RETURNING *`, [branchOf(user), data.departmentId || null, user.id, ['low','normal','high','urgent'].includes(data.priority) ? data.priority : 'normal', data.requiredBy || null, text(data.reason, 1000) || null]);
    for (const line of data.items.slice(0, 200)) await client.query('INSERT INTO purchase_request_items(request_id,item_id,description,quantity,unit,suggested_supplier_id,estimated_unit_cost,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [h.rows[0].id, line.itemId || null, text(line.description || line.name, 300) || 'صنف', num(line.quantity), text(line.unit || 'piece', 30), line.supplierId || null, num(line.estimatedUnitCost), text(line.notes, 500) || null]);
    await audit.record(client, { user, action: 'procurement.request.create', entity: 'purchase_request', entityId: h.rows[0].id, after: { requestNumber: h.rows[0].request_number } });
    return { id: h.rows[0].id, requestNumber: h.rows[0].request_number, status: h.rows[0].status };
  }, user);
}

async function listPurchaseRequests(user) { requireDb(); return withUserContext(user, async (client) => { const { rows } = await client.query(`SELECT r.*,COUNT(i.id)::int item_count FROM purchase_requests r LEFT JOIN purchase_request_items i ON i.request_id=r.id WHERE r.branch_id=$1 GROUP BY r.id ORDER BY r.created_at DESC LIMIT 300`, [branchOf(user)]); return rows.map(r => ({ id:r.id,requestNumber:r.request_number,status:r.status,priority:r.priority,requiredBy:r.required_by,reason:r.reason,itemCount:r.item_count,createdAt:r.created_at })); }); }

async function createOrder(data, user) {
  requireDb(); if (!data.supplierId || !Array.isArray(data.items) || !data.items.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المورد وبنود أمر الشراء مطلوبان', 400);
  return withTransaction(async (client) => {
    const sup = await client.query("SELECT id FROM suppliers WHERE id=$1 AND branch_id=$2 AND status='active'", [data.supplierId, branchOf(user)]); if (!sup.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المورد غير نشط أو غير موجود', 404);
    let subtotal=0, vat=0; const lines=[];
    for (const line of data.items.slice(0,200)) { const q=num(line.quantity); const cost=num(line.unitCost); if (!(q>0) || !(cost>=0)) throw new AppError(ErrorCodes.VALIDATION_ERROR,'كمية وسعر غير صالحين',400); const rate=num(line.vatRate,14); const total=q*cost*(1+rate/100); subtotal+=q*cost; vat+=q*cost*rate/100; lines.push({ ...line,q,cost,rate,total }); }
    const discount=num(data.discount); const total=Math.max(0,subtotal-discount+vat);
    const h=await client.query(`INSERT INTO purchase_orders(order_number,supplier_id,request_id,branch_id,status,expected_delivery,currency,payment_terms,notes,subtotal,discount,vat_amount,total,created_by) VALUES('PO'||lpad(nextval('purchase_order_seq')::text,8,'0'),$1,$2,$3,'pending_approval',$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [data.supplierId,data.requestId||null,branchOf(user),data.expectedDelivery||null,text(data.currency||'EGP',10),text(data.paymentTerms,200)||null,text(data.notes,2000)||null,subtotal,discount,vat,total,user.id]);
    for (const l of lines) await client.query('INSERT INTO purchase_order_items(order_id,item_id,description,quantity,unit,unit_cost,vat_rate,line_total) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [h.rows[0].id,l.itemId||null,text(l.description||l.name,300)||'صنف',l.q,text(l.unit||'piece',30),l.cost,l.rate,l.total]);
    await audit.record(client,{user,action:'procurement.order.create',entity:'purchase_order',entityId:h.rows[0].id,after:{orderNumber:h.rows[0].order_number,total}}); return mapOrder({...h.rows[0],supplier_name:null});
  }, user);
}
async function listOrders(user) { requireDb(); return withUserContext(user, async client => { const {rows}=await client.query(`SELECT o.*,s.trade_name supplier_name FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id WHERE o.branch_id=$1 ORDER BY o.created_at DESC LIMIT 300`,[branchOf(user)]); return rows.map(mapOrder); }); }

/** One order with its lines (what is still open on each) and its receipts (with their value and invoice, if billed). */
async function getOrder(id, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows: [o] } = await client.query(
      'SELECT o.*, s.trade_name AS supplier_name FROM purchase_orders o JOIN suppliers s ON s.id = o.supplier_id WHERE o.id = $1 AND o.branch_id = $2', [id, branchOf(user)]);
    if (!o) throw new AppError(ErrorCodes.NOT_FOUND, 'أمر الشراء غير موجود', 404);
    const { rows: items } = await client.query(
      `SELECT oi.*, ii.name AS item_name, ii.sku FROM purchase_order_items oi LEFT JOIN inventory_items ii ON ii.id = oi.item_id
        WHERE oi.order_id = $1 ORDER BY oi.id`, [o.id]);
    const { rows: receipts } = await client.query(
      `SELECT g.id, g.receipt_number, g.status, g.received_at,
              (SELECT COALESCE(SUM(ROUND(gi.accepted_quantity * oi.unit_cost, 2)), 0) FROM goods_receipt_items gi
                 JOIN purchase_order_items oi ON oi.id = gi.order_item_id WHERE gi.receipt_id = g.id) AS value,
              (SELECT invoice_number FROM supplier_invoices si WHERE si.receipt_id = g.id AND si.status <> 'voided' LIMIT 1) AS invoice_number
         FROM goods_receipts g WHERE g.order_id = $1 ORDER BY g.id`, [o.id]);
    return {
      ...mapOrder(o),
      items: items.map((r) => ({
        id: Number(r.id), itemId: r.item_id == null ? null : Number(r.item_id), itemName: r.item_name, sku: r.sku, description: r.description,
        quantity: Number(r.quantity), receivedQuantity: Number(r.received_quantity), open: Math.round((Number(r.quantity) - Number(r.received_quantity)) * 1000) / 1000,
        unit: r.unit, unitCost: Number(r.unit_cost), vatRate: Number(r.vat_rate)
      })),
      receipts: receipts.map((r) => ({ id: Number(r.id), receiptNumber: r.receipt_number, status: r.status, receivedAt: r.received_at, value: Number(r.value), invoiceNumber: r.invoice_number }))
    };
  });
}
// ---------------------------------------------------------------- purchase orders
// Allowed status changes (F-PROC-03). Receipts move an order to partially_received / completed.
const ORDER_TRANSITIONS = {
  draft: ['pending_approval', 'cancelled'],
  pending_approval: ['approved', 'cancelled'],
  approved: ['sent', 'confirmed', 'cancelled'],
  sent: ['confirmed', 'cancelled'],
  confirmed: ['cancelled'],
  partially_received: ['closed'],
  completed: ['closed'],
  closed: [],
  cancelled: []
};
const RECEIVABLE_ORDER = ['approved', 'sent', 'confirmed', 'partially_received'];

async function updateOrderStatus(id, status, user) {
  requireDb();
  if (!Object.prototype.hasOwnProperty.call(ORDER_TRANSITIONS, status) || ['draft', 'partially_received', 'completed'].includes(status)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حالة الأمر غير صالحة', 400);
  }
  return withTransaction(async (client) => {
    const { rows: [o] } = await client.query('SELECT * FROM purchase_orders WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    if (!o) throw new AppError(ErrorCodes.NOT_FOUND, 'أمر الشراء غير موجود', 404);
    if (!ORDER_TRANSITIONS[o.status]?.includes(status)) {
      throw new AppError(ErrorCodes.CONFLICT, `لا يمكن نقل أمر الشراء من «${o.status}» إلى «${status}»`, 409);
    }
    // Whoever raised the order does not approve it.
    if (status === 'approved' && o.created_by != null && Number(o.created_by) === Number(user.id)) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يعتمد أمر الشراء من أنشأه؛ يعتمده مسؤول آخر', 403);
    }
    const { rows: [u] } = await client.query(
      `UPDATE purchase_orders SET status = $1::text, updated_at = NOW(), approved_by = CASE WHEN $1::text = 'approved' THEN $2 ELSE approved_by END
        WHERE id = $3 RETURNING *`, [status, user.id, id]);
    await audit.record(client, { user, action: `procurement.order.${status}`, entity: 'purchase_order', entityId: id, before: { status: o.status }, after: { status } });
    return mapOrder(u);
  }, user);
}

// ---------------------------------------------------------------- goods receipts
/**
 * Receive goods against an approved order (F-PROC-02, F-INV-02). Each line names an order line of
 * this order, for its item, within what is still open on it. The goods enter at the order price,
 * into their lots, and are booked Dr 1400 / Cr 2150 until the supplier invoice arrives.
 */
async function receiveOrder(data, user) {
  requireDb();
  if (!data.orderId || !Array.isArray(data.items) || !data.items.length) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أمر الشراء وبنود الاستلام مطلوبان', 400);
  }
  return withTransaction(async (client) => {
    const { rows: [o] } = await client.query(
      'SELECT * FROM purchase_orders WHERE id = $1 AND branch_id = $2 FOR UPDATE', [data.orderId, branchOf(user)]);
    if (!o) throw new AppError(ErrorCodes.NOT_FOUND, 'أمر الشراء غير موجود', 404);
    if (!RECEIVABLE_ORDER.includes(o.status)) {
      throw new AppError(ErrorCodes.CONFLICT, `لا يُستلم على أمر شراء حالته «${o.status}»؛ الاستلام على أمر معتمد فقط`, 409);
    }
    const { rows: [h] } = await client.query(
      `INSERT INTO goods_receipts (receipt_number, order_id, supplier_id, branch_id, status, received_by, notes)
       VALUES ('GR' || lpad(nextval('goods_receipt_seq')::text, 8, '0'), $1, $2, $3, 'accepted', $4, $5) RETURNING *`,
      [o.id, o.supplier_id, branchOf(user), user.id, text(data.notes, 1000) || null]);
    let value = '0.00';
    let lines = 0;
    for (const x of data.items) {
      const q = num(x.quantity);
      if (!(q > 0)) continue;
      if (!x.orderItemId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حدد بند أمر الشراء لكل صنف مستلم', 400, { fields: ['orderItemId'] });
      const { rows: [line] } = await client.query(
        'SELECT * FROM purchase_order_items WHERE id = $1 AND order_id = $2 FOR UPDATE', [x.orderItemId, o.id]);
      if (!line) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'البند ليس من أمر الشراء هذا', 400, { fields: ['orderItemId'] });
      const itemId = line.item_id || x.itemId;
      if (!itemId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بند أمر الشراء غير مربوط بصنف مخزني', 400);
      if (x.itemId && line.item_id && Number(x.itemId) !== Number(line.item_id)) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الصنف المستلم غير صنف بند أمر الشراء', 400, { fields: ['itemId'] });
      }
      const open = Math.round((Number(line.quantity) - Number(line.received_quantity)) * 1000) / 1000;
      if (q > open) {
        throw new AppError(ErrorCodes.CONFLICT, `الكمية المستلمة (${q}) أكبر من المتبقي على البند (${open})`, 409);
      }
      const item = await stock.lockItem(client, itemId, branchOf(user));
      const lotNumber = text(x.lotNumber || 'NO-LOT', 100);
      const added = await stock.addToLot(client, {
        item, lotNumber, expiryDate: x.expiryDate || null, quantity: q, unitCost: line.unit_cost, userId: user.id
      });
      await client.query(
        `INSERT INTO goods_receipt_items (receipt_id, order_item_id, item_id, received_quantity, accepted_quantity, lot_number, expiry_date, inspection_status)
         VALUES ($1,$2,$3,$4,$4,$5,$6,'accepted')`, [h.id, line.id, itemId, q, lotNumber, x.expiryDate || null]);
      await stock.recordMovement(client, {
        itemId, lotId: added.lotId, type: 'in', quantity: q, balanceAfter: added.balanceAfter,
        reason: 'استلام ' + h.receipt_number, referenceType: 'goods_receipt', referenceId: h.id, branchId: branchOf(user), userId: user.id
      });
      await client.query('UPDATE purchase_order_items SET received_quantity = received_quantity + $1 WHERE id = $2', [q, line.id]);
      value = Money.add(value, added.value);
      lines += 1;
    }
    if (!lines) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا توجد كميات مستلمة', 400);
    await stock.postStock(client, {
      amount: value, debit: stock.StockAccounts.INVENTORY, credit: stock.StockAccounts.GOODS_NOT_INVOICED,
      description: `استلام ${h.receipt_number} على أمر الشراء ${o.order_number}`, memo: 'بضاعة مستلمة لم ترد فاتورتها',
      branchId: branchOf(user), userId: user.id, referenceType: 'goods_receipt', referenceId: h.id
    });
    await client.query(
      `UPDATE purchase_orders SET status = CASE WHEN EXISTS (SELECT 1 FROM purchase_order_items WHERE order_id = $1 AND received_quantity < quantity)
         THEN 'partially_received' ELSE 'completed' END, updated_at = NOW() WHERE id = $1`, [o.id]);
    await audit.record(client, { user, action: 'procurement.receipt.create', entity: 'goods_receipt', entityId: h.id, after: { receiptNumber: h.receipt_number, value } });
    return { id: h.id, receiptNumber: h.receipt_number, status: 'accepted', value: Number(value) };
  }, user);
}

// ---------------------------------------------------------------- supplier invoices
/** Value at order price of what a receipt accepted. */
async function receiptValue(client, receiptId) {
  const { rows: [r] } = await client.query(
    `SELECT COALESCE(SUM(ROUND(gi.accepted_quantity * oi.unit_cost, 2)), 0)::numeric(14,2)::text AS v
       FROM goods_receipt_items gi JOIN purchase_order_items oi ON oi.id = gi.order_item_id WHERE gi.receipt_id = $1`, [receiptId]);
  return r.v;
}

/**
 * Enter a supplier invoice (F-PROC-01). The totals are worked out here: total = subtotal - discount
 * + VAT; a total sent by the client is not used. The invoice is posted at once:
 *   Dr 2150 goods received not invoiced (subtotal - discount), Dr 2200 input VAT / Cr 2100 payable.
 * Matched to a receipt, its net must equal what the receipt accepted at the order price; a
 * difference is posted all the same and marked as an exception for review.
 */
async function createInvoice(data, user) {
  requireDb();
  if (!data.supplierId || !data.invoiceNumber) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المورد ورقم الفاتورة مطلوبان', 400);
  let subtotal; let discount; let vat;
  try {
    subtotal = Money.normalize(data.subtotal ?? 0);
    discount = Money.normalize(data.discount ?? 0);
    vat = Money.normalize(data.vatAmount ?? 0);
  } catch {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'مبالغ الفاتورة غير صالحة', 400);
  }
  if (!Money.isPositive(subtotal) || Money.compare(discount, 0) < 0 || Money.compare(discount, subtotal) > 0 || Money.compare(vat, 0) < 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'قيمة الفاتورة موجبة، والخصم بين صفر وقيمة الفاتورة، والضريبة ليست سالبة', 400);
  }
  const net = Money.subtract(subtotal, discount);
  const total = Money.add(net, vat);
  return withTransaction(async (client) => {
    const { rows: [sup] } = await client.query('SELECT id FROM suppliers WHERE id = $1 AND branch_id = $2', [data.supplierId, branchOf(user)]);
    if (!sup) throw new AppError(ErrorCodes.NOT_FOUND, 'المورد غير موجود', 404);
    const { rows: dup } = await client.query(
      'SELECT id FROM supplier_invoices WHERE supplier_id = $1 AND lower(btrim(invoice_number)) = lower(btrim($2))', [data.supplierId, text(data.invoiceNumber, 80)]);
    if (dup[0]) throw new AppError(ErrorCodes.CONFLICT, `فاتورة المورد رقم ${data.invoiceNumber} مسجلة من قبل`, 409);
    let status = 'pending_match';
    let matchNote = null;
    if (data.receiptId) {
      const { rows: [r] } = await client.query(
        // Locked, so two invoices entered at the same time can't both bill this receipt.
        'SELECT * FROM goods_receipts WHERE id = $1 AND branch_id = $2 FOR UPDATE', [data.receiptId, branchOf(user)]);
      if (!r || Number(r.supplier_id) !== Number(data.supplierId)) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الاستلام ليس لهذا المورد', 400, { fields: ['receiptId'] });
      }
      if (data.orderId && Number(data.orderId) !== Number(r.order_id)) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الاستلام ليس على أمر الشراء المذكور', 400, { fields: ['orderId'] });
      }
      const { rows: billed } = await client.query(
        "SELECT invoice_number FROM supplier_invoices WHERE receipt_id = $1 AND status <> 'voided'", [r.id]);
      if (billed[0]) throw new AppError(ErrorCodes.CONFLICT, `الاستلام مفوتر من قبل بالفاتورة ${billed[0].invoice_number}`, 409);
      const received = await receiptValue(client, r.id);
      if (Money.equals(received, net)) status = 'matched';
      else { status = 'exception'; matchNote = `قيمة الاستلام بسعر أمر الشراء ${received} وصافي الفاتورة ${net}`; }
    }
    const { rows: [inv] } = await client.query(
      `INSERT INTO supplier_invoices (invoice_number, supplier_id, order_id, receipt_id, branch_id, invoice_date, due_date, status,
                                     subtotal, discount, vat_amount, total, notes, created_by, posted_at, match_note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW(),$15) RETURNING *`,
      [text(data.invoiceNumber, 80), data.supplierId, data.orderId || null, data.receiptId || null, branchOf(user),
       data.invoiceDate || businessToday(), data.dueDate || null, status, subtotal, discount, vat, total,
       text(data.notes, 1000) || null, user.id, matchNote]);
    await ledger().postBalancedJournal(client, {
      description: `فاتورة مورد ${inv.invoice_number}`,
      lines: [
        { accountCode: stock.StockAccounts.GOODS_NOT_INVOICED, debit: net, memo: 'بضاعة مفوترة' },
        { accountCode: '2200', debit: vat, memo: 'ضريبة مشتريات (قابلة للخصم)' },
        { accountCode: '2100', credit: total, memo: 'ذمم موردين' }
      ],
      branchId: branchOf(user), createdBy: user.id, referenceType: 'supplier_invoice', referenceId: inv.id
    });
    await audit.record(client, { user, action: 'supplier.invoice.create', entity: 'supplier_invoice', entityId: inv.id, after: { invoiceNumber: inv.invoice_number, total, status } });
    return { id: inv.id, invoiceNumber: inv.invoice_number, status, total: Number(total), matchNote };
  }, user);
}

// ---------------------------------------------------------------- supplier payments
/**
 * Supplier payments (F-AP-01): requested against one document (a supplier invoice or a pharmacy
 * purchase), approved by someone other than the requester, then paid. Paying posts
 * Dr 2100 / Cr 1200 (bank, card, cheque) or Cr 1110 (main safe, cash) and reduces what the
 * document still owes. A request never exceeds what is owed less other open requests.
 */
async function lockPayable(client, { invoiceId, pharmacyPurchaseId }, branchId) {
  if (invoiceId) {
    const { rows: [d] } = await client.query('SELECT * FROM supplier_invoices WHERE id = $1 AND branch_id = $2 FOR UPDATE', [invoiceId, branchId]);
    if (!d) throw new AppError(ErrorCodes.NOT_FOUND, 'فاتورة المورد غير موجودة', 404);
    if (d.status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'فاتورة المورد ملغاة', 409);
    if (!d.posted_at) {
      throw new AppError(ErrorCodes.CONFLICT, 'فاتورة المورد سُجلت قبل ربط الفواتير بالدفاتر ولم تُقيَّد؛ أعد إدخالها ثم ادفعها', 409);
    }
    return { kind: 'invoice', row: d, supplierId: d.supplier_id, number: d.invoice_number, total: d.total, paid: d.paid_amount };
  }
  if (pharmacyPurchaseId) {
    const { rows: [d] } = await client.query('SELECT * FROM pharmacy_purchases WHERE id = $1 AND branch_id = $2 FOR UPDATE', [pharmacyPurchaseId, branchId]);
    if (!d) throw new AppError(ErrorCodes.NOT_FOUND, 'فاتورة الشراء غير موجودة', 404);
    if (d.status !== 'posted') throw new AppError(ErrorCodes.CONFLICT, 'فاتورة الشراء غير مرحّلة', 409);
    return { kind: 'purchase', row: d, supplierId: null, number: d.purchase_number, total: d.total, paid: d.paid_amount };
  }
  throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حدد فاتورة المورد أو فاتورة شراء الصيدلية المطلوب دفعها', 400);
}

async function openRequests(client, doc, exceptId = null) {
  const col = doc.kind === 'invoice' ? 'invoice_id' : 'pharmacy_purchase_id';
  const { rows: [r] } = await client.query(
    `SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS v FROM supplier_payment_requests
      WHERE ${col} = $1 AND status IN ('requested', 'approved') AND id IS DISTINCT FROM $2::bigint`, [doc.row.id, exceptId]);
  return r.v;
}

async function requestPayment(data, user) {
  requireDb();
  let amount;
  try { amount = Money.normalize(data.amount ?? 0); } catch { throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المبلغ غير صالح', 400); }
  if (!Money.isPositive(amount)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المبلغ مطلوب', 400);
  const method = ['cash', 'card', 'transfer', 'cheque'].includes(data.paymentMethod) ? data.paymentMethod : 'transfer';
  return withTransaction(async (client) => {
    const doc = await lockPayable(client, { invoiceId: data.invoiceId, pharmacyPurchaseId: data.pharmacyPurchaseId }, branchOf(user));
    if (data.supplierId && doc.supplierId && Number(data.supplierId) !== Number(doc.supplierId)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الفاتورة ليست لهذا المورد', 400, { fields: ['supplierId'] });
    }
    const owed = Money.subtract(Money.subtract(doc.total, doc.paid), await openRequests(client, doc));
    if (Money.compare(amount, owed) > 0) {
      throw new AppError(ErrorCodes.CONFLICT, `المبلغ أكبر من المتبقي على ${doc.number} بعد الطلبات المفتوحة (${owed})`, 409);
    }
    const { rows: [q] } = await client.query(
      `INSERT INTO supplier_payment_requests (supplier_id, invoice_id, pharmacy_purchase_id, branch_id, amount, payment_method, requested_by, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [doc.supplierId || data.supplierId || null, doc.kind === 'invoice' ? doc.row.id : null, doc.kind === 'purchase' ? doc.row.id : null,
       branchOf(user), amount, method, user.id, text(data.notes, 1000) || null]);
    await audit.record(client, { user, action: 'supplier.payment.request', entity: 'supplier_payment_request', entityId: q.id, after: { amount, document: doc.number } });
    return { id: q.id, status: q.status, amount: Number(q.amount) };
  }, user);
}

async function lockRequest(client, id, branchId) {
  const { rows: [r] } = await client.query('SELECT * FROM supplier_payment_requests WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchId]);
  if (!r) throw new AppError(ErrorCodes.NOT_FOUND, 'طلب الدفع غير موجود', 404);
  return r;
}

async function approvePayment(id, user) {
  requireDb();
  return withTransaction(async (client) => {
    const r = await lockRequest(client, id, branchOf(user));
    if (r.status !== 'requested') throw new AppError(ErrorCodes.CONFLICT, 'طلب الدفع ليس في انتظار الاعتماد', 409);
    if (r.requested_by != null && Number(r.requested_by) === Number(user.id)) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يعتمد طلب الدفع من طلبه؛ يعتمده مسؤول آخر', 403);
    }
    await client.query("UPDATE supplier_payment_requests SET status = 'approved', approved_by = $1, approved_at = NOW() WHERE id = $2", [user.id, id]);
    await audit.record(client, { user, action: 'supplier.payment.approve', entity: 'supplier_payment_request', entityId: id, after: { amount: r.amount } });
    return { id: Number(id), status: 'approved', amount: Number(r.amount) };
  }, user);
}

async function rejectPayment(id, reason, user) {
  requireDb();
  if (!text(reason)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اكتب سبب الرفض', 400, { fields: ['reason'] });
  return withTransaction(async (client) => {
    const r = await lockRequest(client, id, branchOf(user));
    if (!['requested', 'approved'].includes(r.status)) throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن رفض هذا الطلب', 409);
    await client.query("UPDATE supplier_payment_requests SET status = 'rejected', rejection_reason = $1 WHERE id = $2", [text(reason, 1000), id]);
    await audit.record(client, { user, action: 'supplier.payment.reject', entity: 'supplier_payment_request', entityId: id, after: { reason } });
    return { id: Number(id), status: 'rejected' };
  }, user);
}

async function payPayment(id, data, user) {
  requireDb();
  return withTransaction(async (client) => {
    const r = await lockRequest(client, id, branchOf(user));
    if (r.status !== 'approved') throw new AppError(ErrorCodes.CONFLICT, 'يُصرف طلب الدفع بعد اعتماده فقط', 409);
    const doc = await lockPayable(client, { invoiceId: r.invoice_id, pharmacyPurchaseId: r.pharmacy_purchase_id }, branchOf(user));
    const owed = Money.subtract(doc.total, doc.paid);
    if (Money.compare(r.amount, owed) > 0) throw new AppError(ErrorCodes.CONFLICT, `المبلغ أكبر من المتبقي على ${doc.number} (${owed})`, 409);
    const credit = r.payment_method === 'cash' ? '1110' : '1200';
    await ledger().assertFunds(client, credit, r.amount, branchOf(user));
    await ledger().postBalancedJournal(client, {
      description: `سداد مورد — ${doc.number}`,
      lines: [
        { accountCode: '2100', debit: r.amount, memo: 'سداد ذمم موردين' },
        { accountCode: credit, credit: r.amount, memo: r.payment_method === 'cash' ? 'صرف من الخزنة الرئيسية' : 'صرف من البنك' }
      ],
      branchId: branchOf(user), createdBy: user.id, referenceType: 'supplier_payment', referenceId: r.id
    });
    const paid = Money.add(doc.paid, r.amount);
    if (doc.kind === 'invoice') {
      await client.query('UPDATE supplier_invoices SET paid_amount = $1, status = $2 WHERE id = $3',
        [paid, Money.equals(paid, doc.total) ? 'paid' : 'partially_paid', doc.row.id]);
    } else {
      await client.query('UPDATE pharmacy_purchases SET paid_amount = $1 WHERE id = $2', [paid, doc.row.id]);
    }
    await client.query(
      "UPDATE supplier_payment_requests SET status = 'paid', paid_by = $1, paid_at = NOW(), payment_reference = $2 WHERE id = $3",
      [user.id, text(data?.reference, 120) || null, r.id]);
    await audit.record(client, { user, action: 'supplier.payment.pay', entity: 'supplier_payment_request', entityId: r.id, after: { amount: r.amount, document: doc.number } });
    return { id: Number(r.id), status: 'paid', amount: Number(r.amount), documentPaid: Number(paid), documentRemaining: Number(Money.subtract(doc.total, paid)) };
  }, user);
}

async function listPayments(filters = {}, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT r.*, s.trade_name AS supplier_name, i.invoice_number, p.purchase_number
         FROM supplier_payment_requests r
         LEFT JOIN suppliers s ON s.id = r.supplier_id
         LEFT JOIN supplier_invoices i ON i.id = r.invoice_id
         LEFT JOIN pharmacy_purchases p ON p.id = r.pharmacy_purchase_id
        WHERE r.branch_id = $1 AND ($2::text IS NULL OR r.status = $2)
        ORDER BY r.created_at DESC LIMIT 300`, [branchOf(user), filters.status || null]);
    return rows.map((r) => ({
      id: Number(r.id), supplierId: r.supplier_id, supplierName: r.supplier_name, invoiceId: r.invoice_id, invoiceNumber: r.invoice_number,
      pharmacyPurchaseId: r.pharmacy_purchase_id, purchaseNumber: r.purchase_number, amount: Number(r.amount),
      paymentMethod: r.payment_method, status: r.status, requestedBy: r.requested_by, approvedBy: r.approved_by,
      paidBy: r.paid_by, paidAt: r.paid_at, reference: r.payment_reference, rejectionReason: r.rejection_reason, createdAt: r.created_at
    }));
  });
}

/**
 * What the branch owes its suppliers, document by document: posted supplier invoices and pharmacy
 * purchases less what was paid on them. Its total equals the credit balance of 2100.
 */
async function payablesOutstanding(user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT 'invoice' AS kind, i.id, i.invoice_number AS number, s.trade_name AS supplier, i.invoice_date AS date, i.due_date,
              i.total, i.paid_amount, (i.total - i.paid_amount) AS remaining
         FROM supplier_invoices i JOIN suppliers s ON s.id = i.supplier_id
        WHERE i.branch_id = $1 AND i.posted_at IS NOT NULL AND i.status <> 'voided' AND i.total > i.paid_amount
       UNION ALL
       SELECT 'purchase', p.id, p.purchase_number, ps.name, p.created_at::date, NULL,
              p.total, p.paid_amount, (p.total - p.paid_amount)
         FROM pharmacy_purchases p LEFT JOIN pharmacy_suppliers ps ON ps.id = p.supplier_id
        WHERE p.branch_id = $1 AND p.status = 'posted' AND p.total > p.paid_amount
        ORDER BY date, number`, [branchOf(user)]);
    const items = rows.map((r) => ({
      kind: r.kind, id: Number(r.id), number: r.number, supplier: r.supplier, date: r.date, dueDate: r.due_date,
      total: Number(r.total), paid: Number(r.paid_amount), remaining: Number(r.remaining)
    }));
    const total = rows.reduce((s, r) => Money.add(s, r.remaining), '0.00');
    return { items, total: Number(total) };
  });
}


async function dashboard(user){ requireDb(); return withUserContext(user,async client=>{const b=branchOf(user); const [s,o,r,i,d]=await Promise.all([client.query('SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE status=\'active\')::int active,COUNT(*) FILTER(WHERE status IN (\'pending_review\',\'pending_approval\'))::int pending FROM suppliers WHERE branch_id=$1',[b]),client.query("SELECT COUNT(*)::int pending,COALESCE(SUM(total),0) value FROM purchase_orders WHERE branch_id=$1 AND status IN ('pending_approval','approved','sent','confirmed')",[b]),client.query("SELECT COUNT(*)::int total FROM goods_receipts WHERE branch_id=$1 AND status IN ('pending_inspection','draft')",[b]),client.query("SELECT COUNT(*)::int total FROM supplier_invoices WHERE branch_id=$1 AND status IN ('pending_match','exception','approved','partially_paid')",[b]),client.query("SELECT COUNT(*)::int total FROM supplier_documents d JOIN suppliers s ON s.id=d.supplier_id WHERE s.branch_id=$1 AND d.expires_at BETWEEN CURRENT_DATE AND CURRENT_DATE+30",[b])]); return {suppliers:s.rows[0],orders:{pending:o.rows[0].pending,value:Number(o.rows[0].value)},receipts:r.rows[0].total,invoices:i.rows[0].total,expiringDocuments:d.rows[0].total};});}

async function addDocument(supplierId, data, user) {
  requireDb();
  return withTransaction(async client => {
    const owner=await client.query('SELECT id FROM suppliers WHERE id=$1 AND branch_id=$2',[supplierId,branchOf(user)]); if(!owner.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND,'المورد غير موجود',404);
    const q=await client.query(`INSERT INTO supplier_documents(supplier_id,document_type,document_number,issued_at,expires_at,file_url,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[supplierId,text(data.documentType,60),text(data.documentNumber,120)||null,data.issuedAt||null,data.expiresAt||null,text(data.fileUrl,2000)||null,text(data.notes,1000)||null,user.id]);
    await audit.record(client,{user,action:'supplier.document.create',entity:'supplier_document',entityId:q.rows[0].id,after:q.rows[0]}); return q.rows[0];
  },user);
}
async function addBankAccount(supplierId,data,user){requireDb();return withTransaction(async client=>{const owner=await client.query('SELECT id FROM suppliers WHERE id=$1 AND branch_id=$2',[supplierId,branchOf(user)]);if(!owner.rows[0])throw new AppError(ErrorCodes.NOT_FOUND,'المورد غير موجود',404);const q=await client.query(`INSERT INTO supplier_bank_accounts(supplier_id,bank_name,account_name,account_number,iban,swift,currency,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,bank_name,account_name,iban,currency,status,created_at`,[supplierId,text(data.bankName,160),text(data.accountName,200),text(data.accountNumber,120)||null,text(data.iban,120)||null,text(data.swift,40)||null,text(data.currency||'EGP',10),user.id]);await audit.record(client,{user,action:'supplier.bank.create',entity:'supplier_bank_account',entityId:q.rows[0].id});return q.rows[0];},user)}
async function evaluateSupplier(supplierId,data,user){requireDb();return withTransaction(async client=>{const scores=['quality','delivery','quantity','invoice','response'].map(k=>Math.max(0,Math.min(100,num(data[k+'Score']))));const total=scores.reduce((a,b)=>a+b,0)/scores.length;const q=await client.query(`INSERT INTO supplier_evaluations(supplier_id,order_id,branch_id,quality_score,delivery_score,quantity_score,invoice_score,response_score,total_score,comments,evaluated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,[supplierId,data.orderId||null,branchOf(user),...scores,total,text(data.comments,1000)||null,user.id]);await audit.record(client,{user,action:'supplier.evaluate',entity:'supplier_evaluation',entityId:q.rows[0].id,after:{totalScore:total}});return {id:q.rows[0].id,totalScore:total,createdAt:q.rows[0].created_at};},user)}

async function reports(filters = {}, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const from = filters.from || new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0,10);
    const to = filters.to || new Date().toISOString().slice(0,10);
    const b = branchOf(user);
    const base = [b, from, to];
    const supplierFilter = filters.supplierId ? ' AND supplier_id=$4' : '';
    const params = filters.supplierId ? [...base, Number(filters.supplierId)] : base;
    const [summary, spend, statuses, aging, categories, monthly, evaluations] = await Promise.all([
      client.query(`SELECT COUNT(*)::int order_count, COALESCE(SUM(total),0) order_value, COALESCE(AVG(total),0) average_order, COUNT(DISTINCT supplier_id)::int supplier_count FROM purchase_orders WHERE branch_id=$1 AND created_at::date BETWEEN $2::date AND $3::date${supplierFilter}`, params),
      client.query(`SELECT s.id,s.trade_name supplier_name,COUNT(o.id)::int order_count,COALESCE(SUM(o.total),0) total_value,COALESCE(AVG(o.total),0) average_value FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id WHERE o.branch_id=$1 AND o.created_at::date BETWEEN $2::date AND $3::date${filters.supplierId ? ' AND o.supplier_id=$4' : ''} GROUP BY s.id,s.trade_name ORDER BY total_value DESC LIMIT 20`, params),
      client.query(`SELECT status,COUNT(*)::int count,COALESCE(SUM(total),0) value FROM purchase_orders WHERE branch_id=$1 AND created_at::date BETWEEN $2::date AND $3::date${supplierFilter} GROUP BY status ORDER BY count DESC`, params),
      client.query(`SELECT CASE WHEN due_date IS NULL OR due_date>=CURRENT_DATE THEN 'not_due' WHEN CURRENT_DATE-due_date<=30 THEN 'd1_30' WHEN CURRENT_DATE-due_date<=60 THEN 'd31_60' WHEN CURRENT_DATE-due_date<=90 THEN 'd61_90' ELSE 'over_90' END bucket,COUNT(*)::int count,COALESCE(SUM(total-paid_amount),0) outstanding FROM supplier_invoices WHERE branch_id=$1 AND invoice_date BETWEEN $2::date AND $3::date AND status NOT IN ('voided','paid')${supplierFilter} GROUP BY bucket ORDER BY bucket`, params),
      client.query(`SELECT COALESCE(c.name_ar,'غير مصنف') category,COUNT(DISTINCT o.id)::int order_count,COALESCE(SUM(oi.line_total),0) value FROM purchase_orders o JOIN purchase_order_items oi ON oi.order_id=o.id LEFT JOIN inventory_items i ON i.id=oi.item_id LEFT JOIN supplier_category_links scl ON scl.supplier_id=o.supplier_id LEFT JOIN supplier_categories c ON c.id=scl.category_id WHERE o.branch_id=$1 AND o.created_at::date BETWEEN $2::date AND $3::date${filters.supplierId ? ' AND o.supplier_id=$4' : ''} GROUP BY c.name_ar ORDER BY value DESC LIMIT 20`, params),
      client.query(`SELECT TO_CHAR(created_at,'YYYY-MM') AS month,COUNT(*)::int AS order_count,COALESCE(SUM(total),0) AS value FROM purchase_orders WHERE branch_id=$1 AND created_at::date BETWEEN $2::date AND $3::date${supplierFilter} GROUP BY month ORDER BY month`, params),
      client.query(`SELECT s.trade_name supplier_name,COUNT(e.id)::int evaluations,COALESCE(AVG(e.total_score),0) score FROM supplier_evaluations e JOIN suppliers s ON s.id=e.supplier_id WHERE e.branch_id=$1 AND e.created_at::date BETWEEN $2::date AND $3::date${filters.supplierId ? ' AND e.supplier_id=$4' : ''} GROUP BY s.trade_name ORDER BY score DESC LIMIT 20`, params)
    ]);
    const normalize = (rows) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => {
      if (/count|order_count|supplier_count|evaluations/.test(k)) return [k, Number(v)];
      if (/value|average|outstanding|score/.test(k)) return [k, Number(v)];
      return [k, v];
    })));
    return { from, to, summary: { ...normalize(summary.rows)[0], orderValue:Number(summary.rows[0]?.order_value||0), averageOrder:Number(summary.rows[0]?.average_order||0), supplierCount:Number(summary.rows[0]?.supplier_count||0), orderCount:Number(summary.rows[0]?.order_count||0) }, spendBySupplier: normalize(spend.rows).map(r=>({...r,totalValue:Number(r.total_value||0),averageValue:Number(r.average_value||0),orderCount:Number(r.order_count||0)})), orderStatuses: normalize(statuses.rows).map(r=>({...r,count:Number(r.count||0),value:Number(r.value||0)})), invoiceAging: normalize(aging.rows).map(r=>({...r,count:Number(r.count||0),outstanding:Number(r.outstanding||0)})), spendByCategory: normalize(categories.rows).map(r=>({...r,orderCount:Number(r.order_count||0),value:Number(r.value||0)})), monthly: normalize(monthly.rows).map(r=>({...r,orderCount:Number(r.order_count||0),value:Number(r.value||0)})), evaluations: normalize(evaluations.rows).map(r=>({...r,evaluations:Number(r.evaluations||0),score:Number(r.score||0)})) };
  });
}

module.exports={listSuppliers,getSupplier,createSupplier,updateSupplier,changeStatus,categories,createPurchaseRequest,listPurchaseRequests,createOrder,listOrders,getOrder,updateOrderStatus,dashboard,addDocument,addBankAccount,receiveOrder,createInvoice,requestPayment,approvePayment,rejectPayment,payPayment,listPayments,payablesOutstanding,evaluateSupplier,reports};
