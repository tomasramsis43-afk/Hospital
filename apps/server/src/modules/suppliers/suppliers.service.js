const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { getPool, isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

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
    const { rows } = await client.query(`UPDATE suppliers SET status=$1,rejection_reason=CASE WHEN $1='rejected' THEN $2 ELSE rejection_reason END,suspension_reason=CASE WHEN $1 IN ('suspended','blocked') THEN $2 ELSE suspension_reason END,approved_by=CASE WHEN $1='active' THEN $3 ELSE approved_by END,approved_at=CASE WHEN $1='active' THEN NOW() ELSE approved_at END,updated_by=$3,updated_at=NOW() WHERE id=$4 RETURNING *`, [status, text(reason, 500) || null, user.id, id]);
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
async function updateOrderStatus(id,status,user){ requireDb(); const allowed=['approved','sent','confirmed','cancelled','closed']; if(!allowed.includes(status)) throw new AppError(ErrorCodes.VALIDATION_ERROR,'حالة الأمر غير صالحة',400); return withTransaction(async client=>{const q=await client.query('UPDATE purchase_orders SET status=$1,updated_at=NOW(),approved_by=CASE WHEN $1=\'approved\' THEN $2 ELSE approved_by END WHERE id=$3 AND branch_id=$4 RETURNING *',[status,user.id,id,branchOf(user)]); if(!q.rows[0])throw new AppError(ErrorCodes.NOT_FOUND,'أمر الشراء غير موجود',404); await audit.record(client,{user,action:`procurement.order.${status}`,entity:'purchase_order',entityId:id,after:{status}}); return mapOrder(q.rows[0]);},user);}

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
async function receiveOrder(data,user){requireDb();if(!data.orderId||!Array.isArray(data.items)||!data.items.length)throw new AppError(ErrorCodes.VALIDATION_ERROR,'أمر الشراء وبنود الاستلام مطلوبان',400);return withTransaction(async client=>{const oq=await client.query(`SELECT o.*,s.trade_name FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id WHERE o.id=$1 AND o.branch_id=$2 FOR UPDATE`,[data.orderId,branchOf(user)]);if(!oq.rows[0])throw new AppError(ErrorCodes.NOT_FOUND,'أمر الشراء غير موجود',404);const o=oq.rows[0];const h=await client.query(`INSERT INTO goods_receipts(receipt_number,order_id,supplier_id,branch_id,status,received_by,notes) VALUES('GR'||lpad(nextval('goods_receipt_seq')::text,8,'0'),$1,$2,$3,'accepted',$4,$5) RETURNING *`,[o.id,o.supplier_id,branchOf(user),user.id,text(data.notes,1000)||null]);for(const x of data.items){const q=num(x.quantity);if(!(q>0))continue;const item=await client.query('SELECT * FROM inventory_items WHERE id=$1 AND branch_id=$2 FOR UPDATE',[x.itemId,branchOf(user)]);if(!item.rows[0])throw new AppError(ErrorCodes.NOT_FOUND,'الصنف غير موجود',404);const lot=await client.query(`INSERT INTO inventory_lots(item_id,lot_number,expiry_date,received_quantity,quantity,unit_cost,created_by) VALUES($1,$2,$3,$4,$4,$5,$6) ON CONFLICT(item_id,lot_number) DO UPDATE SET quantity=inventory_lots.quantity+EXCLUDED.quantity,received_quantity=inventory_lots.received_quantity+EXCLUDED.received_quantity RETURNING id`,[x.itemId,text(x.lotNumber||'NO-LOT',100),x.expiryDate||null,q,num(x.unitCost),user.id]);const upd=await client.query('UPDATE inventory_items SET quantity=quantity+$1,unit_cost=$2,updated_at=NOW(),updated_by=$3 WHERE id=$4 RETURNING quantity',[q,num(x.unitCost),user.id,x.itemId]);await client.query(`INSERT INTO goods_receipt_items(receipt_id,order_item_id,item_id,received_quantity,accepted_quantity,lot_number,expiry_date,inspection_status) VALUES($1,$2,$3,$4,$4,$5,$6,'accepted')`,[h.rows[0].id,x.orderItemId,x.itemId,q,text(x.lotNumber||'NO-LOT',100),x.expiryDate||null]);await client.query(`INSERT INTO inventory_movements(item_id,lot_id,movement_type,quantity,balance_after,reason,reference_type,reference_id,branch_id,created_by) VALUES($1,$2,'in',$3,$4,$5,'goods_receipt',$6,$7,$8)`,[x.itemId,lot.rows[0].id,q,upd.rows[0].quantity,'استلام '+h.rows[0].receipt_number,String(h.rows[0].id),branchOf(user),user.id]);if(x.orderItemId)await client.query('UPDATE purchase_order_items SET received_quantity=received_quantity+$1 WHERE id=$2',[q,x.orderItemId]);}await client.query("UPDATE purchase_orders SET status=CASE WHEN EXISTS(SELECT 1 FROM purchase_order_items WHERE order_id=$1 AND received_quantity<quantity) THEN 'partially_received' ELSE 'completed' END,updated_at=NOW() WHERE id=$1",[o.id]);await audit.record(client,{user,action:'procurement.receipt.create',entity:'goods_receipt',entityId:h.rows[0].id,after:{receiptNumber:h.rows[0].receipt_number}});return {id:h.rows[0].id,receiptNumber:h.rows[0].receipt_number,status:'accepted'};},user)}
async function createInvoice(data,user){requireDb();if(!data.supplierId||!data.invoiceNumber)throw new AppError(ErrorCodes.VALIDATION_ERROR,'المورد ورقم الفاتورة مطلوبان',400);return withTransaction(async client=>{const q=await client.query(`INSERT INTO supplier_invoices(invoice_number,supplier_id,order_id,receipt_id,branch_id,invoice_date,due_date,status,subtotal,discount,vat_amount,total,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,'pending_match',$8,$9,$10,$11,$12,$13) RETURNING *`,[text(data.invoiceNumber,80),data.supplierId,data.orderId||null,data.receiptId||null,branchOf(user),data.invoiceDate||new Date().toISOString().slice(0,10),data.dueDate||null,num(data.subtotal),num(data.discount),num(data.vatAmount),num(data.total),text(data.notes,1000)||null,user.id]);await audit.record(client,{user,action:'supplier.invoice.create',entity:'supplier_invoice',entityId:q.rows[0].id,after:{invoiceNumber:q.rows[0].invoice_number,total:q.rows[0].total}});return {id:q.rows[0].id,invoiceNumber:q.rows[0].invoice_number,status:q.rows[0].status,total:Number(q.rows[0].total)};},user)}
async function requestPayment(data,user){requireDb();if(!data.supplierId||!(num(data.amount)>0))throw new AppError(ErrorCodes.VALIDATION_ERROR,'المورد والمبلغ مطلوبان',400);return withTransaction(async client=>{const q=await client.query(`INSERT INTO supplier_payment_requests(supplier_id,invoice_id,branch_id,amount,payment_method,requested_by,notes) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[data.supplierId,data.invoiceId||null,branchOf(user),num(data.amount),['cash','card','transfer','cheque'].includes(data.paymentMethod)?data.paymentMethod:'transfer',user.id,text(data.notes,1000)||null]);await audit.record(client,{user,action:'supplier.payment.request',entity:'supplier_payment_request',entityId:q.rows[0].id,after:{amount:q.rows[0].amount}});return {id:q.rows[0].id,status:q.rows[0].status,amount:Number(q.rows[0].amount)};},user)}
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

module.exports={listSuppliers,getSupplier,createSupplier,updateSupplier,changeStatus,categories,createPurchaseRequest,listPurchaseRequests,createOrder,listOrders,updateOrderStatus,dashboard,addDocument,addBankAccount,receiveOrder,createInvoice,requestPayment,evaluateSupplier,reports};
