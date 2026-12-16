/**
 * Billing Service - invoices, payments, voids, refunds
 * - All arithmetic is NUMERIC in PostgreSQL, never JavaScript floats
 * - Payment + invoice update + ledger entry + audit + outbox event: one transaction
 * - Nothing is deleted. Void and refund are new facts with reason, user and time
 * - Invoice rows are locked while changing; `version` backs If-Match checks
 * - Workflow: reception creates and sends -> treasury approves (or returns with a reason)
 *   -> treasury collects. The approver can never be the person who created the invoice.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { Money } = require('../../core/money/Money');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
const ledger = require('../ledger/ledger.service');
const auth = require('../auth/auth.service');
const { hasPermission } = require('../../../../../packages/shared/roles');
const contracts = require('../contracts/contracts.service');
const referralService = require('./referral.service');
const doctorStatement = require('../doctor-statement/doctor-statement.service');
const deposits = require('./deposits.service');
const { nextQueueNumber } = require('../visits/visits.service');

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الفواتير تحتاج قاعدة بيانات', 503);
}

const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);

/** What the patient owes on the invoice: their share less what was credited back (refunds). */
function patientDueAmount(inv) {
  const share = inv.patient_share != null && inv.patient_share !== '' ? inv.patient_share : inv.total;
  return Math.max(0, Number(Money.subtract(share, inv.credited_amount)));
}
function patientRemaining(inv) {
  return Math.max(0, Number(Money.subtract(patientDueAmount(inv), inv.paid_amount)));
}

const branchOf = (user) => {
  const b = Number(user?.branchId ?? user?.branch_id ?? 1);
  return Number.isFinite(b) && b > 0 ? b : 1;
};

const rowToInvoice = (r) => ({
  id: r.id, invoiceNumber: r.invoice_number, visitId: r.visit_id, patientId: r.patient_id,
  subtotal: r.subtotal, vatTotal: r.vat_total, discount: r.discount, discountPercent: r.discount_percent,
  discountReason: r.discount_reason, discountApprovedBy: r.discount_approved_by,
  total: r.total, paidAmount: r.paid_amount, creditedAmount: r.credited_amount ?? undefined, remaining: r.remaining ?? undefined,
  status: r.status, version: r.version, branchId: r.branch_id, createdAt: r.created_at,
  createdBy: r.created_by, sentAt: r.sent_at, approvedAt: r.approved_at, approvedBy: r.approved_by,
  returnedAt: r.returned_at, returnReason: r.return_reason,
  voidedAt: r.voided_at, voidReason: r.void_reason,
  referralKind: r.referral_kind || null, referralEmployeeId: r.referral_employee_id || null, referralAmount: r.referral_amount ?? null,
  referralName: r.referral_name || null,
  contractId: r.contract_id || null, coveragePercent: r.coverage_percent ?? null,
  hospitalSharePercent: r.hospital_share_percent ?? null,
  companyShare: r.company_share != null ? r.company_share : undefined,
  hospitalShare: r.hospital_share != null ? r.hospital_share : undefined,
  patientShare: r.patient_share != null ? r.patient_share : undefined,
  patientName: r.patient_name, patientMrn: r.patient_mrn,
  cancelRequest: r.cancel_status ? { status: r.cancel_status, reason: r.cancel_reason,
    decisionNote: r.cancel_note, requestedAt: r.cancel_requested_at, kind: r.cancel_kind || 'cancel', amount: r.cancel_amount ?? null } : null
});

const rowToPayment = (p) => ({
  id: p.id, receiptNumber: p.receipt_number, bookReceiptNumber: p.book_receipt_number || null,
  invoiceId: p.invoice_id, shiftId: p.shift_id,
  kind: p.kind, method: p.method, amount: p.amount, reason: p.reason, createdAt: p.created_at,
  createdBy: p.created_by, cashierName: p.cashier_name || null,
  invoiceNumber: p.invoice_number || null, patientName: p.patient_name || null,
  patientMrn: p.patient_mrn || null, invoiceTotal: p.invoice_total, invoiceStatus: p.invoice_status
});

async function lockInvoice(client, id, user, ifMatch) {
  const { rows } = await client.query(
    'SELECT *, GREATEST(0, COALESCE(patient_share, total) - credited_amount - paid_amount) AS remaining FROM invoices WHERE id = $1 FOR UPDATE', [id]);
  const inv = rows[0];
  if (!inv || inv.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الفاتورة غير موجودة', 404);
  if (ifMatch != null && Number(ifMatch) !== inv.version) {
    throw new AppError(ErrorCodes.OPTIMISTIC_LOCK, 'الفاتورة تغيرت منذ آخر عرض، أعد التحميل', 412, { version: inv.version });
  }
  return inv;
}

const MANAGER_ROLES = new Set(['super_admin', 'general_manager', 'financial_director']);
const SUPERVISOR_ROLES = new Set(['cashier_supervisor', 'reception_supervisor', 'accountant']);

function discountLimit(roles = [], policy = {}) {
  if (roles.some((r) => MANAGER_ROLES.has(r))) return Number(policy.managerMaxPercent ?? 100);
  if (roles.some((r) => SUPERVISOR_ROLES.has(r))) return Number(policy.supervisorMaxPercent ?? 15);
  return Number(policy.receptionMaxPercent ?? 5);
}

/**
 * A discount above the requester's own limit needs another user with
 * `discount:approve`; the approver's own limit must cover the percentage.
 */
async function resolveDiscount(user, percent, reason, approvalUsername, approvalPassword, approvalCode = null) {
  const value = Number(percent || 0);
  if (!(value > 0)) return { percent: 0, reason: null, approvedBy: null };
  if (!reason || !String(reason).trim()) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سبب الخصم مطلوب', 400, { fields: ['discountReason'] });
  }
  const pool = getPool();
  const { rows } = await pool.query("SELECT value FROM settings WHERE key = 'discount'");
  const policy = rows[0]?.value || {};
  const ownLimit = discountLimit(user.roles, policy);
  if (value <= ownLimit) return { percent: value, reason: String(reason).trim(), approvedBy: null };
  if (!approvalUsername || !approvalPassword) {
    throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION,
      `الخصم ${value}% يتجاوز حدك (${ownLimit}%) ويحتاج موافقة مشرف`,
      403, { requiresApproval: true, maxPercent: ownLimit });
  }
  const approver = await auth.verifyCredentials(approvalUsername, approvalPassword, 'discount:approve', approvalCode);
  const approverLimit = discountLimit(approver.roles, policy);
  if (value > approverLimit) {
    throw new AppError(ErrorCodes.FORBIDDEN, `حد اعتماد المشرف هو ${approverLimit}%`, 403,
      { maxPercent: approverLimit });
  }
  return { percent: value, reason: String(reason).trim(), approvedBy: approver.id, approverName: approver.fullName, approver };
}

const PRICE_DOCTOR_RE = /^(user|employee):(\d+)$/;

/** The doctor who decided an open price: an active doctor, either a system user or an HR employee. */
async function resolvePriceDoctor(client, key, branchId) {
  const m = PRICE_DOCTOR_RE.exec(String(key || ''));
  if (!m) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حدد الطبيب الذي قرر سعر الخدمة', 400, { fields: ['priceDoctor'] });
  const id = Number(m[2]);
  const found = m[1] === 'user'
    ? await client.query("SELECT id, full_name FROM users WHERE id = $1 AND is_active = true AND 'doctor' = ANY(roles)", [id])
    : await client.query('SELECT id, full_name FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true AND is_doctor = true', [id, branchId]);
  if (!found.rows[0]) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الطبيب الذي قرر السعر غير موجود أو غير مفعّل', 400, { fields: ['priceDoctor'] });
  }
  return { userId: m[1] === 'user' ? id : null, employeeId: m[1] === 'employee' ? id : null, name: found.rows[0].full_name };
}

/**
 * A typed price outside the service's min/max needs another user with price:approve
 * (one approval covers the whole invoice). Returns the approver id, or null when no
 * approval was needed. A service without bounds needs none.
 */
async function approvePriceOutsideRange(service, unitPrice, { user, approval, state }) {
  const price = Number(unitPrice);
  const min = service.min_price != null ? Number(service.min_price) : null;
  const max = service.max_price != null ? Number(service.max_price) : null;
  const outside = (min != null && price < min) || (max != null && price > max);
  if (!outside) return null;
  if (!state.approver) {
    if (!approval?.username || !approval?.password) {
      const range = `${min ?? '—'} – ${max ?? '—'}`;
      throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION,
        `سعر "${service.name_ar}" خارج الحدود المسموحة (${range}) ويحتاج موافقة مشرف`,
        403, { requiresApproval: true, requiresPriceApproval: true, serviceId: service.id, minPrice: service.min_price, maxPrice: service.max_price });
    }
    // The same supervisor who just approved the discount on this invoice (a two-step code is used once).
    const approver = approval.verified && approval.verified.username === String(approval.username || '').trim().toLowerCase()
      ? (hasPermission(approval.verified.roles || [], 'price:approve') ? approval.verified : null)
      : await auth.verifyCredentials(approval.username, approval.password, 'price:approve', approval.code);
    if (!approver) {
      throw new AppError(ErrorCodes.UNAUTHORIZED, 'بيانات اعتماد المشرف غير صحيحة أو لا يملك صلاحية الاعتماد', 401);
    }
    if (approver.id === userId(user)) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك اعتماد سعر أدخلته بنفسك', 403);
    }
    state.approver = approver;
  }
  return state.approver.id;
}

/**
 * Open-price service: the doctor decides the price and reception enters it. The server requires the price,
 * the deciding doctor and a note, keeps the price inside the range management set, and asks for a
 * supervisor (price:approve, never the person who entered it) when it falls outside that range.
 */
async function priceOpenItem(client, { service, item, branchId, user, approval, state }) {
  if (!item.unitPrice) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, `حدد السعر الذي قرره الطبيب لخدمة "${service.name_ar}"`, 400, { fields: ['items'] });
  }
  if (!item.priceNote) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, `اكتب ملاحظة السعر لخدمة "${service.name_ar}"`, 400, { fields: ['items'] });
  }
  const doctor = await resolvePriceDoctor(client, item.priceDoctor, branchId);
  const approvedBy = await approvePriceOutsideRange(service, item.unitPrice, { user, approval, state });
  return {
    serviceId: service.id, description: service.name_ar, amount: item.unitPrice, quantity: item.quantity, vatRate: service.vat_rate,
    priceSource: 'doctor', priceDoctorUserId: doctor.userId, priceDoctorEmployeeId: doctor.employeeId, priceDoctorName: doctor.name,
    priceNote: String(item.priceNote).trim(), priceEnteredBy: userId(user), priceApprovedBy: approvedBy
  };
}

/**
 * Price the items (contract prices when the patient has one), write them, and set
 * subtotal, discount, total and the insurance split on the invoice.
 */
/**
 * External cost and doctor waiver of each line. One provider: its cost is applied at once; several: the line
 * waits for the cashier or the accounts desk to choose. A waived line is reduced by the doctor's share.
 */
async function applyCostAndWaiver(client, { invoiceId, items, resolved }, user) {
  const { rows: costs } = await client.query(
    'SELECT service_id, provider_id, cost FROM service_costs WHERE service_id = ANY($1::int[])', [resolved.map((r) => r.serviceId)]);
  const { rows: [inv] } = await client.query('SELECT visit_id FROM invoices WHERE id = $1', [invoiceId]);
  const fallback = inv.visit_id ? await doctorStatement.visitDoctor(client, inv.visit_id) : null;
  for (const [i, line] of resolved.entries()) {
    const providers = costs.filter((c) => c.service_id === line.serviceId);
    line.needsProvider = providers.length > 1;
    line.providerId = providers.length === 1 ? providers[0].provider_id : null;
    line.externalCost = providers.length === 1 ? Money.multiply(providers[0].cost, line.quantity) : null;
    line.doctorEmployeeId = items[i].doctorEmployeeId || null;
    line.doctorUserId = items[i].doctorId || null;
    line.doctorSpecialty = items[i].doctorSpecialty ? String(items[i].doctorSpecialty).trim() || null : null;
    line.waivedAmount = 0;
    // 'hospital': the administration keeps the whole line and no doctor share accrues on it.
    line.revenueTo = items[i].revenueTo === 'hospital' ? 'hospital' : 'doctor';
    const refuse = (message) => { throw new AppError(ErrorCodes.VALIDATION_ERROR, `${message}: "${line.description}"`, 400, { fields: ['items'] }); };
    if (line.doctorUserId && line.doctorEmployeeId) refuse('اختر طبيبًا واحدًا للبند');
    let lineEmployee = line.doctorEmployeeId;
    if (line.doctorUserId) {
      const { rows: [doc] } = await client.query(
        `SELECT u.id, (SELECT e.id FROM employees e WHERE e.user_id = u.id AND e.is_doctor LIMIT 1) AS employee_id
           FROM users u WHERE u.id = $1 AND u.is_active = true AND 'doctor' = ANY(u.roles)`, [line.doctorUserId]);
      if (!doc) refuse('الطبيب المنفذ غير موجود');
      lineEmployee = doc.employee_id || null;
    } else if (line.doctorEmployeeId) {
      const { rows: [doc] } = await client.query(
        'SELECT id FROM employees WHERE id = $1 AND is_active = true AND is_doctor = true', [line.doctorEmployeeId]);
      if (!doc) refuse('الطبيب المنفذ غير موجود في الموارد البشرية أو غير مفعّل');
    }
    if (!items[i].doctorWaived || line.revenueTo === 'hospital') continue;
    const employeeId = line.doctorUserId ? lineEmployee : (lineEmployee || fallback);
    if (!employeeId) refuse('اختر الطبيب قبل تسجيل التنازل');
    if (line.needsProvider) refuse('الخدمة لها أكثر من مورد ولا يحسب التنازل قبل تحديده');
    const share = await doctorStatement.waivedShare(client, {
      employeeId, serviceId: line.serviceId, amount: line.amount, quantity: line.quantity, cost: line.externalCost || 0 });
    if (!(share > 0)) refuse('لا يوجد نصيب للطبيب على هذه الخدمة');
    // Per unit, to the piaster, so amount x quantity stays the invoiced line
    const unit = Money.normalize(Number(line.amount) - share / line.quantity);
    line.waivedAmount = Money.multiply(Money.subtract(line.amount, unit), line.quantity);
    line.amount = unit;
    line.doctorWaived = true;
  }
  const waived = resolved.filter((r) => r.doctorWaived);
  if (waived.length) {
    await audit.record(client, { user, action: 'invoice.doctor_waiver', entity: 'invoice', entityId: invoiceId,
      after: { items: waived.map((r) => ({ serviceId: r.serviceId, waived: r.waivedAmount })) } });
  }
}

async function writeItemsAndTotals(client, { invoiceId, branchId, items, discountPercent, contract = null, priceApproval = null }, user) {
  const serviceIds = [...new Set(items.map((item) => item.serviceId))];
  const catalog = await client.query(
    `SELECT id, name_ar, category, price, vat_rate, price_mode, min_price, max_price FROM services WHERE id = ANY($1::int[])
     AND branch_id = $2 AND is_active = true FOR SHARE`, [serviceIds, branchId]);
  const byId = new Map(catalog.rows.map((service) => [service.id, service]));
  if (byId.size !== serviceIds.length || items.some((item) => !byId.has(item.serviceId))) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'إحدى الخدمات غير متاحة لهذا الفرع أو تم إيقافها', 400, { fields: ['items'] });
  }
  // Contract of this invoice (coverage + optional negotiated prices), resolved by the caller
  const contractId = contract?.id || null;

  const resolved = [];
  const approvalState = { approver: null };
  for (const item of items) {
    const service = byId.get(item.serviceId);
    if (service.price_mode === 'open') {
      resolved.push(await priceOpenItem(client, { service, item, branchId, user, approval: priceApproval, state: approvalState }));
      continue;
    }
    const variable = service.price_mode === 'variable';
    if (item.priceDoctor || item.priceNote || (item.unitPrice && !variable)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, `الخدمة "${service.name_ar}" بسعر ثابت ولا يمكن تحديد سعر لها`, 400, { fields: ['items'] });
    }
    if (item.unitPrice) {
      const approvedBy = await approvePriceOutsideRange(service, item.unitPrice, { user, approval: priceApproval, state: approvalState });
      resolved.push({ serviceId: service.id, description: service.name_ar, amount: item.unitPrice, quantity: item.quantity,
        vatRate: service.vat_rate, priceSource: 'reception', priceEnteredBy: userId(user), priceApprovedBy: approvedBy });
      continue;
    }
    // Price from the services catalog (إدارة الخدمات والأسعار); a price agreed in the patient's contract overrides it.
    // The contract also splits the total between company, hospital and patient.
    const amount = contractId
      ? await contracts.resolveServicePrice(client, contractId, service.id, service.price)
      : service.price;
    resolved.push({ serviceId: service.id, description: service.name_ar, amount, quantity: item.quantity, vatRate: service.vat_rate });
  }
  await applyCostAndWaiver(client, { invoiceId, items, resolved }, user);
  await client.query(
    `INSERT INTO invoice_items (invoice_id, service_id, description, amount, quantity, vat_rate,
       doctor_employee_id, needs_provider, provider_id, external_cost, doctor_waived, waived_amount,
       price_source, price_doctor_user_id, price_doctor_employee_id, price_doctor_name, price_note, price_entered_by, price_approved_by,
       doctor_user_id, doctor_specialty, revenue_to)
     SELECT $1, sid, d, a::numeric, q, v::numeric, de, np, pid, ec::numeric, dw, wa::numeric, ps, pdu, pde, pdn, pn, peb, pab, du, ds, rt
       FROM unnest($2::int[], $3::text[], $4::text[], $5::int[], $6::text[], $7::text[], $8::int[], $9::int[], $10::text[], $11::text[], $12::int[], $13::int[],
                   $14::int[], $15::boolean[], $16::int[], $17::text[], $18::boolean[], $19::text[], $20::int[], $21::text[], $22::text[])
         AS t(sid,d,a,q,v,ps,pdu,pde,pdn,pn,peb,pab,de,np,pid,ec,dw,wa,du,ds,rt)`,
    [invoiceId, resolved.map(i=>i.serviceId), resolved.map(i=>i.description), resolved.map(i=>i.amount), resolved.map(i=>i.quantity), resolved.map(i=>i.vatRate),
     resolved.map(i=>i.priceSource || 'catalog'), resolved.map(i=>i.priceDoctorUserId ?? null), resolved.map(i=>i.priceDoctorEmployeeId ?? null),
     resolved.map(i=>i.priceDoctorName ?? null), resolved.map(i=>i.priceNote ?? null), resolved.map(i=>i.priceEnteredBy ?? null), resolved.map(i=>i.priceApprovedBy ?? null),
     resolved.map(i=>i.doctorEmployeeId), resolved.map(i=>i.needsProvider), resolved.map(i=>i.providerId), resolved.map(i=>i.externalCost),
     resolved.map(i=>Boolean(i.doctorWaived)), resolved.map(i=>String(i.waivedAmount)),
     resolved.map(i=>i.doctorUserId ?? null), resolved.map(i=>i.doctorSpecialty ?? null), resolved.map(i=>i.revenueTo || 'doctor')]);
  const openPriced = resolved.filter((i) => i.priceSource === 'doctor');
  if (openPriced.length) {
    await audit.record(client, { user, action: 'invoice.open_price', entity: 'invoice', entityId: invoiceId,
      after: { items: openPriced.map((i) => ({ serviceId: i.serviceId, amount: i.amount, quantity: i.quantity,
        doctor: i.priceDoctorName, note: i.priceNote, approvedBy: i.priceApprovedBy })) } });
  }
  const typed = resolved.filter((i) => i.priceSource === 'reception');
  if (typed.length) {
    await audit.record(client, { user, action: 'invoice.variable_price', entity: 'invoice', entityId: invoiceId,
      after: { items: typed.map((i) => ({ serviceId: i.serviceId, amount: i.amount, quantity: i.quantity })) } });
  }
  const upd = await client.query(
    `WITH s AS (
       SELECT COALESCE(SUM(amount * quantity), 0) AS subtotal,
              COALESCE(SUM(amount * quantity * vat_rate / 100), 0) AS vat_raw
         FROM invoice_items WHERE invoice_id = $1
     )
     UPDATE invoices SET subtotal = s.subtotal,
       discount = round(s.subtotal * $2::numeric / 100, 2),
       vat_total = round(s.vat_raw * (100 - $2::numeric) / 100, 2),
       total = s.subtotal - round(s.subtotal * $2::numeric / 100, 2) + round(s.vat_raw * (100 - $2::numeric) / 100, 2),
       discount_approved_at = CASE WHEN discount_approved_by IS NULL THEN NULL ELSE NOW() END,
       contract_id = $3,
       coverage_percent = $4,
       company_share = $5,
       patient_share = $6
     FROM s WHERE invoices.id = $1 RETURNING invoices.*`,
    [invoiceId, discountPercent, contractId,
     contract ? contract.coveragePercent : null,
     // placeholders updated below after we know total — first pass uses 0; recalculate
     0, 0]);
  if (!(Number(upd.rows[0].total) > 0)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'إجمالي الفاتورة يجب أن يكون أكبر من صفر', 400, { fields: ['items'] });
  }
  // Apply insurance coverage on the net total (after staff discount). Each line takes its department's rates
  // (contract_category_rates, else the contract's own). Ceilings per department and per contract apply as the
  // contract reads them (company share or covered amount), counting what the visit or contract year already used.
  let invRow = upd.rows[0];
  if (contract) {
    const { rows: lines } = await client.query(
      'SELECT id, service_id, amount, quantity, vat_rate FROM invoice_items WHERE invoice_id = $1 ORDER BY id', [invoiceId]);
    const keep = (100 - Number(discountPercent || 0)) / 100;
    const used = await contracts.coverageUsed(client, contract, { invoiceId, patientId: invRow.patient_id, visitId: invRow.visit_id });
    const cov = contracts.splitCoverage(contract, lines.map((l) => ({
      category: byId.get(l.service_id)?.category,
      base: Number(l.amount) * Number(l.quantity) * keep * (1 + Number(l.vat_rate || 0) / 100)
    })), invRow.total, used);
    await client.query(
      `UPDATE invoice_items it SET coverage_percent = t.cp, hospital_share_percent = t.hp,
          company_share = t.cs::numeric, hospital_share = t.hs::numeric, patient_share = t.ps::numeric, covered_amount = t.ca::numeric
         FROM unnest($1::bigint[], $2::int[], $3::int[], $4::text[], $5::text[], $6::text[], $7::text[]) AS t(id, cp, hp, cs, hs, ps, ca)
        WHERE it.id = t.id`,
      [lines.map((l) => l.id), cov.lines.map((l) => l.coveragePercent), cov.lines.map((l) => l.hospitalSharePercent),
       cov.lines.map((l) => l.companyShare), cov.lines.map((l) => l.hospitalShare), cov.lines.map((l) => l.patientShare),
       cov.lines.map((l) => l.coveredAmount)]);
    if (cov.capsApplied.length) {
      await audit.record(client, { user, action: 'invoice.coverage_cap', entity: 'invoice', entityId: invoiceId,
        after: { contractId: contract.id, caps: cov.capsApplied, companyShare: cov.companyShare, patientShare: cov.patientShare } });
    }
    const covUpd = await client.query(
      `UPDATE invoices SET company_share = $2, hospital_share = $3, patient_share = $4,
          coverage_percent = $5, hospital_share_percent = $6
        WHERE id = $1 RETURNING *`,
      [invoiceId, cov.companyShare, cov.hospitalShare, cov.patientShare,
       cov.coveragePercent, cov.hospitalSharePercent]);
    invRow = covUpd.rows[0];
    upd.rows[0] = invRow;
  } else {
    const plain = await client.query(
      `UPDATE invoices SET company_share = 0, hospital_share = 0, patient_share = total,
          coverage_percent = NULL, hospital_share_percent = NULL WHERE id = $1 RETURNING *`, [invoiceId]);
    upd.rows[0] = plain.rows[0];
  }
  // The visit's doctor earns a (pending) share for every item; it is released as the patient pays
  await doctorStatement.syncInvoiceLines(client, invoiceId);
  return upd.rows[0];
}

const DEPARTMENT_QUEUES = { lab: 'معمل', radiology: 'أشعة', procedure: 'إجراءات', emergency: 'طوارئ', dialysis: 'غسيل كلوي' };

// Departments queue by their own name; clinics queue by specialty. The first item decides.
/**
 * The contract an invoice is billed under. A contract is chosen per visit, not kept on the patient:
 * - contractId given (reception): that contract, or none when null.
 * - otherwise (lab add-ons, ER/inpatient charges): the contract of the visit's first invoice,
 *   then the patient's standing link from the contracts screen.
 * Lookups other than an explicit choice never block billing.
 */
async function resolveInvoiceContract(client, { contractId, visitId, patientId }, user) {
  if (contractId === null) return null;
  if (contractId !== undefined) return contracts.getContractById(client, contractId, user);
  try {
    if (visitId) {
      const { rows: [first] } = await client.query(
        `SELECT contract_id FROM invoices WHERE visit_id = $1 AND contract_id IS NOT NULL AND status <> 'voided'
          ORDER BY id LIMIT 1`, [visitId]);
      if (first) return await contracts.getContractById(client, first.contract_id, user, { requireValid: false });
    }
    const linked = await contracts.getPatientContract(patientId, user, client);
    return linked?.contract || null;
  } catch (err) {
    logger.warn('contract lookup skipped during invoice create', { message: err.message, patientId });
    return null;
  }
}

async function queueName(client, items, specialty, branchId) {
  const { rows } = await client.query('SELECT category, specialty FROM services WHERE id = $1 AND branch_id = $2',
    [Number(items?.[0]?.serviceId) || null, branchId]);
  return DEPARTMENT_QUEUES[rows[0]?.category]
    || (specialty && String(specialty).trim()) || rows[0]?.specialty || 'عام';
}

async function createInvoice({ visitId = null, patientId = null, specialty = null, doctorId = null, doctorEmployeeId = null, items,
  contractId = undefined, discountPercent = 0, discountReason = null,
  approvalUsername = null, approvalPassword = null, approvalCode = null, priceApprovalUsername = null, priceApprovalPassword = null, priceApprovalCode = null,
  serviceFirst = false, referral = null }, user, { client: outerClient = null } = {}) {
  requireDb();
  if (doctorId && doctorEmployeeId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر طبيبًا واحدًا فقط', 400);
  const discount = await resolveDiscount(user, discountPercent, discountReason, approvalUsername, approvalPassword, approvalCode);
  // A caller that passes its own client makes the invoice part of its transaction (e.g. linking the
  // charges it bills), and wakes the outbox itself once that transaction commits.
  const inTransaction = (fn) => (outerClient ? fn(outerClient) : withTransaction(fn, user));
  const created = await inTransaction(async (client) => {
    let visit = null;
    if (visitId) {
      const v = await client.query('SELECT id, patient_id, branch_id FROM visits WHERE id = $1', [visitId]);
      visit = v.rows[0];
      if (!visit || visit.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
    } else if (patientId) {
      const pid = parseInt(patientId, 10);
      if (!Number.isInteger(pid)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'يجب تحديد المريض', 400, { fields: ['patientId'] });
      const pat = await client.query('SELECT id FROM patients WHERE id = $1 AND branch_id = $2 AND is_active = true', [pid, branchOf(user)]);
      if (!pat.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
      if (doctorId) {
        const doctor = await client.query(
          "SELECT id FROM users WHERE id = $1 AND is_active = true AND 'doctor' = ANY(roles)", [doctorId]);
        if (!doctor.rows[0]) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الطبيب غير موجود', 400, { fields: ['doctorId'] });
      }
      if (doctorEmployeeId) {
        const doctor = await client.query(
          `SELECT id FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true AND is_doctor = true`,
          [doctorEmployeeId, branchOf(user)]);
        if (!doctor.rows[0]) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الطبيب غير موجود في الموارد البشرية أو غير مفعّل', 400, { fields: ['doctorEmployeeId'] });
      }
      // Every clinic and every department keeps its own daily queue
      const spec = await queueName(client, items, specialty, branchOf(user));
      // Reuse only today's open visit of the same queue (and the same doctor, when one is chosen)
      const open = await client.query(
        `SELECT id, patient_id, branch_id FROM visits
         WHERE patient_id = $1 AND branch_id = $2 AND status = 'open' AND specialty = $5
           AND (($3::int IS NULL AND $4::int IS NULL) OR doctor_id = $3 OR doctor_employee_id = $4)
           AND (opened_at AT TIME ZONE 'Africa/Cairo')::date = (NOW() AT TIME ZONE 'Africa/Cairo')::date
         ORDER BY opened_at DESC LIMIT 1 FOR UPDATE`,
        [pid, branchOf(user), doctorId, doctorEmployeeId, spec]);
      if (open.rows[0]) {
        visit = open.rows[0];
      } else {
        // Same locked per-day counter (Cairo time) the rest of the system uses, so two desks never share a number
        const queueNumber = await nextQueueNumber(client, branchOf(user), spec);
        // The patient joins the queue once the invoice is paid (routeAfterPayment), not when it is drafted.
        const ins = await client.query(
          `INSERT INTO visits (visit_number, patient_id, specialty, visit_type, branch_id, opened_by, doctor_id, doctor_employee_id, queue_number, queue_status)
           VALUES ('VIS' || lpad(nextval('visit_seq')::text, 8, '0'), $1, $2::text, 'clinic', $3::int, $4, $5, $6, $7, 'awaiting_payment')
           RETURNING id, patient_id, branch_id`,
          [pid, spec, branchOf(user), userId(user), doctorId, doctorEmployeeId, queueNumber]);
        visit = ins.rows[0];
      }
    } else {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حدد المريض أو الزيارة', 400, { fields: ['patientId', 'visitId'] });
    }
    const ref = await referralService.validate(client, referral, visit.branch_id);
    const { rows } = await client.query(
      `INSERT INTO invoices (invoice_number, visit_id, patient_id, branch_id, created_by,
         discount_percent, discount_reason, discount_requested_by, discount_approved_by, status, sent_at,
         referral_kind, referral_employee_id)
       VALUES ('INV' || lpad(nextval('invoice_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7,$8, 'sent', NOW(), $9, $10) RETURNING id`,
      [visit.id, visit.patient_id, visit.branch_id, userId(user), discount.percent, discount.reason, userId(user), discount.approvedBy,
        ref?.kind || null, ref?.employeeId || null]);
    const invoiceId = rows[0].id;
    const contract = await resolveInvoiceContract(client, { contractId, visitId: visit.id, patientId: visit.patient_id }, user);
    const inv = await writeItemsAndTotals(client, {
      invoiceId, branchId: visit.branch_id, items, discountPercent: discount.percent, contract,
      priceApproval: { username: priceApprovalUsername, password: priceApprovalPassword, code: priceApprovalCode, verified: discount.approver || null } }, user);
    // An outpatient lab or radiology request goes to the department first; the invoice waits (draft)
    // and reaches the treasury when the department finishes the service (releaseAfterService).
    const held = serviceFirst && await departmentOnly(client, invoiceId);
    // No payment comes first when the service is done before billing, or when the patient owes nothing
    // (a contract covers it all, a free follow-up): the patient joins the queue now.
    if (held || !(patientDueAmount(inv) > 0)) await enterQueue(client, visit.id);
    if (held) {
      await client.query("UPDATE invoices SET status = 'draft', sent_at = NULL WHERE id = $1", [invoiceId]);
      const opened = await openDepartmentOrders(client, { invoiceId, visitId: visit.id, patientId: visit.patient_id, branchId: visit.branch_id, user });
      await audit.record(client, { user, action: 'invoice.hold_for_service', entity: 'invoice', entityId: invoiceId,
        after: { invoiceNumber: inv.invoice_number, total: inv.total, orders: opened.map((o) => o.orderId) } });
      return { ...rowToInvoice({ ...inv, status: 'draft', sent_at: null }), heldForService: true, orders: opened };
    }
    // No journal yet: the invoice becomes owed when the treasury approves it (F-REV-02).
    await audit.record(client, { user, action: 'invoice.send', entity: 'invoice', entityId: invoiceId,
      after: { invoiceNumber: inv.invoice_number, subtotal: inv.subtotal,
        discount: inv.discount, total: inv.total, visitId,
        discountApprovedBy: discount.approvedBy } });
    await outbox.enqueue(client, DomainEvents.INVOICE_SENT, {
      invoiceId, invoiceNumber: inv.invoice_number, total: inv.total,
      patientId: visit.patient_id, visitId, branchId: visit.branch_id });
    return rowToInvoice(inv);
  });
  if (!outerClient) outbox.notify();
  logger.info('Invoice created', { invoiceNumber: created.invoiceNumber, total: created.total,
    discount: created.discount });
  return created;
}

async function getInvoice(id, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT i.*, GREATEST(0, COALESCE(i.patient_share, i.total) - i.credited_amount - i.paid_amount) AS remaining, p.full_name AS patient_name, p.mrn AS patient_mrn, (SELECT e.full_name FROM employees e WHERE e.id = i.referral_employee_id) AS referral_name, cr.*
       FROM invoices i JOIN patients p ON p.id = i.patient_id
       LEFT JOIN LATERAL (
         SELECT status AS cancel_status, reason AS cancel_reason, decision_note AS cancel_note, requested_at AS cancel_requested_at, kind AS cancel_kind, amount AS cancel_amount
         FROM invoice_cancel_requests WHERE invoice_id = i.id ORDER BY id DESC LIMIT 1
       ) cr ON true
       WHERE i.id = $1`, [id]);
    const inv = rows[0];
    if (!inv || inv.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الفاتورة غير موجودة', 404);
    const [items, payments, visit] = await Promise.all([
      client.query(`SELECT ii.id, ii.doctor_employee_id, ii.doctor_user_id, ii.doctor_specialty, ii.doctor_waived, ii.waived_amount, ii.revenue_to, ii.service_id,
        ii.description, ii.amount, ii.quantity, ii.vat_rate, ii.amount * ii.quantity AS line_total, ii.refunded_at, ii.refunded_amount,
        ii.coverage_percent, ii.hospital_share_percent, ii.company_share, ii.hospital_share, ii.patient_share,
        ii.price_source, ii.price_doctor_user_id, ii.price_doctor_employee_id, ii.price_doctor_name, ii.price_note,
        COALESCE(lu.full_name, le.full_name, se.full_name) AS line_doctor_name
        FROM invoice_items ii
        LEFT JOIN users lu ON lu.id = ii.doctor_user_id
        LEFT JOIN employees le ON le.id = ii.doctor_employee_id
        -- no doctor named on the line: the doctor who earns its share (visit, ER ticket or admission doctor)
        LEFT JOIN doctor_share_lines sl ON sl.invoice_item_id = ii.id
        LEFT JOIN employees se ON se.id = sl.employee_id
        WHERE ii.invoice_id = $1 ORDER BY ii.id`, [id]),
      client.query('SELECT * FROM payments WHERE invoice_id = $1 ORDER BY id', [id]),
      inv.visit_id ? client.query(
        `SELECT v.visit_number, v.specialty, v.queue_number,
                COALESCE(du.full_name, de.full_name,
                  -- an ER stay or an admission opens its own visit without a doctor: show theirs
                  (SELECT COALESCE(te.full_name, tu.full_name) FROM er_tickets t
                     LEFT JOIN employees te ON te.id = t.doctor_employee_id LEFT JOIN users tu ON tu.id = t.doctor_id
                    WHERE t.visit_id = v.id AND (t.doctor_employee_id IS NOT NULL OR t.doctor_id IS NOT NULL)
                    ORDER BY t.id DESC LIMIT 1),
                  (SELECT COALESCE(ae.full_name, au.full_name) FROM admissions a
                     LEFT JOIN employees ae ON ae.id = a.doctor_employee_id LEFT JOIN users au ON au.id = a.attending_doctor_id
                    WHERE a.visit_id = v.id AND (a.doctor_employee_id IS NOT NULL OR a.attending_doctor_id IS NOT NULL)
                    ORDER BY a.id DESC LIMIT 1)) AS doctor_name
           FROM visits v
           LEFT JOIN users du ON du.id = v.doctor_id
           LEFT JOIN employees de ON de.id = v.doctor_employee_id
          WHERE v.id = $1`, [inv.visit_id]) : { rows: [] }
    ]);
    const v = visit.rows[0];
    const entries = payments.rows.length ? await ledger.getEntriesByReference('payment', payments.rows.map((p) => p.id)) : [];
    await audit.recordAccess(user, [inv.patient_id], 'invoice.view');
    return {
      ...rowToInvoice(inv),
      visitNumber: v?.visit_number || null, specialty: v?.specialty || null,
      queueNumber: v?.queue_number ?? null,
      // the visit's doctor; else the doctors of its lines (procedures each with their own doctor)
      doctorName: v?.doctor_name || [...new Set(items.rows.map((i) => i.line_doctor_name).filter(Boolean))].join('، ') || null,
      items: items.rows.map((i) => ({ serviceId: i.service_id, description: i.description, amount: i.amount, quantity: i.quantity, vatRate: i.vat_rate, lineTotal: i.line_total,
        priceSource: i.price_source, itemId: i.id, doctorEmployeeId: i.doctor_employee_id,
        refundedAt: i.refunded_at || null, refundedAmount: i.refunded_amount ?? null,
        doctorId: i.doctor_user_id, doctorName: i.line_doctor_name || null, doctorSpecialty: i.doctor_specialty || null,
        doctorWaived: i.doctor_waived, waivedAmount: i.waived_amount, revenueTo: i.revenue_to || 'doctor',
        ...(i.company_share != null ? {
          coveragePercent: i.coverage_percent, hospitalSharePercent: i.hospital_share_percent,
          companyShare: i.company_share, hospitalShare: i.hospital_share, patientShare: i.patient_share
        } : {}),
        ...(i.price_source === 'doctor' ? {
          priceDoctorName: i.price_doctor_name, priceNote: i.price_note,
          priceDoctorKey: i.price_doctor_employee_id ? `employee:${i.price_doctor_employee_id}` : `user:${i.price_doctor_user_id}`
        } : {}) })),
      payments: payments.rows.map(rowToPayment),
      ledger: entries
    };
  });
}

async function listInvoices({ visitId, patientId, status, number, limit = 50 }, user) {
  requireDb();
  const where = ['i.branch_id = $1'];
  const params = [branchOf(user)];
  if (visitId) { params.push(visitId); where.push(`i.visit_id = $${params.length}`); }
  if (patientId) { params.push(patientId); where.push(`i.patient_id = $${params.length}`); }
  if (number) {
    // Invoice number search for the command palette: prefix match, case-insensitive.
    params.push(String(number).trim().slice(0, 40).replace(/[\\%_]/g, '\\$&') + '%');
    where.push(`i.invoice_number ILIKE $${params.length}`);
  }
  if (status) {
    params.push(String(status).split(',').filter(Boolean));
    where.push(`i.status = ANY($${params.length}::text[])`);
  }
  params.push(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200));
  // Oldest first for the treasury inbox, newest first otherwise
  const order = String(status || '') === 'sent' ? 'i.sent_at ASC' : 'i.id DESC';
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT i.*, GREATEST(0, COALESCE(i.patient_share, i.total) - i.credited_amount - i.paid_amount) AS remaining, p.full_name AS patient_name, p.mrn AS patient_mrn, (SELECT e.full_name FROM employees e WHERE e.id = i.referral_employee_id) AS referral_name, cr.*
       FROM invoices i JOIN patients p ON p.id = i.patient_id
       LEFT JOIN LATERAL (
         SELECT status AS cancel_status, reason AS cancel_reason, decision_note AS cancel_note, requested_at AS cancel_requested_at, kind AS cancel_kind, amount AS cancel_amount
         FROM invoice_cancel_requests WHERE invoice_id = i.id ORDER BY id DESC LIMIT 1
       ) cr ON true
       WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT $${params.length}`, params);
    await audit.recordAccess(user, [...new Set(rows.map((r) => r.patient_id))], 'invoice.list');
    return rows.map(rowToInvoice);
  });
}

async function recordMovement(client, inv, { kind, method, amount, reason, shiftId, bookReceiptNumber = null }, user) {
  const book = bookReceiptNumber != null && String(bookReceiptNumber).trim()
    ? String(bookReceiptNumber).trim().slice(0, 60) : null;
  const { rows } = await client.query(
    `INSERT INTO payments (receipt_number, invoice_id, shift_id, kind, method, amount, reason, created_by, branch_id, book_receipt_number)
     VALUES ('RCT' || lpad(nextval('receipt_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [inv.id, shiftId, kind, method, amount, reason ?? null, userId(user), inv.branch_id, book]);
  const payment = rows[0];
  // Paid from (or returned to) the patient's advance: the counter account is the advance (2460), not cash.
  const account = method === 'deposit' ? deposits.ADVANCES : ledger.accountForMethod(method);
  // Accrued invoices settle the receivable; legacy (pre-accrual) invoices keep the cash-basis revenue entry
  const counter = (await ledger.hasAccrual(client, inv.id)) ? ledger.Accounts.AR : ledger.Accounts.REVENUE;
  await ledger.postEntry(client, {
    referenceType: 'payment', referenceId: payment.id,
    debitAccount: kind === 'payment' ? account : counter,
    creditAccount: kind === 'payment' ? counter : account,
    amount, branchId: inv.branch_id, createdBy: userId(user),
    description: `${kind === 'payment' ? 'سداد' : 'استرداد'} فاتورة ${inv.invoice_number} - ${payment.receipt_number}`
  });
  return payment;
}

async function lockOpenShift(client, userId) {
  const { rows } = await client.query(
    `SELECT id FROM shifts
      WHERE user_id = $1 AND status = 'open'
      ORDER BY opened_at DESC, id DESC
      LIMIT 1 FOR UPDATE`, [userId]);
  return rows[0] || null;
}

async function pay(invoiceId, { amount, method, bookReceiptNumber = null }, user) {
  requireDb();
  // The cashier must key in the paper (book) receipt number by hand to confirm collection.
  // Paying from the patient's advance takes no new money, so no new paper receipt.
  if (method !== 'deposit' && (bookReceiptNumber == null || !String(bookReceiptNumber).trim())) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أدخل رقم سند القبض الدفتري لتأكيد السداد', 400, { fields: ['bookReceiptNumber'] });
  }
  const result = await withTransaction(async (client) => {
    const shift = await lockOpenShift(client, user.id);
    if (!shift) throw new AppError(ErrorCodes.FINANCIAL_LOCK, 'افتح وردية أولاً قبل استلام أي مبلغ', 409);
    const inv = await lockInvoice(client, invoiceId, user);
    if (inv.status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن سداد فاتورة ملغاة', 409);
    if (inv.status === 'paid') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة مسددة بالفعل', 409);
    if (!['approved', 'partial'].includes(inv.status)) {
      throw new AppError(ErrorCodes.FINANCIAL_LOCK, 'الفاتورة لم تُعتمد من الخزنة بعد', 409, { status: inv.status });
    }
    const dueRemain = patientRemaining(inv);
    if (Money.compare(amount, dueRemain) > 0) {
      throw new AppError(ErrorCodes.CONFLICT, 'المبلغ أكبر من المتبقي على المريض', 409, {
        remaining: dueRemain, patientDue: patientDueAmount(inv), companyShare: inv.company_share
      });
    }
    if (method === 'deposit') await deposits.assertCanApply(client, inv.patient_id, amount, user);
    const payment = await recordMovement(client, inv, {
      kind: 'payment', method, amount, shiftId: shift.id, bookReceiptNumber
    }, user);
    const due = patientDueAmount(inv);
    const upd = await client.query(
      `UPDATE invoices SET paid_amount = paid_amount + $2::numeric,
         status = CASE
           WHEN paid_amount + $2::numeric >= $3::numeric THEN 'paid'
           ELSE 'partial' END,
         version = version + 1
       WHERE id = $1 RETURNING *,
         GREATEST(0, COALESCE(patient_share, total) - credited_amount - paid_amount) AS remaining`,
      [invoiceId, amount, due]);
    await doctorStatement.releaseForInvoice(client, upd.rows[0], user);
    await audit.record(client, { user, action: 'invoice.pay', entity: 'invoice', entityId: invoiceId,
      before: { paidAmount: inv.paid_amount, status: inv.status },
      after: { paidAmount: upd.rows[0].paid_amount, status: upd.rows[0].status, receipt: payment.receipt_number, amount, method } });
    await outbox.enqueue(client, DomainEvents.INVOICE_PAID, {
      invoiceId, invoiceNumber: inv.invoice_number, receiptNumber: payment.receipt_number,
      amount, patientId: inv.patient_id, visitId: inv.visit_id, status: upd.rows[0].status });

    // Full payment → route patient to clinic queue and open lab/radiology work orders
    let routing = null;
    if (upd.rows[0].status === 'paid' && inv.visit_id) {
      routing = await routeAfterPayment(client, {
        invoiceId, visitId: inv.visit_id, patientId: inv.patient_id, branchId: inv.branch_id, user
      });
    }
    return { invoice: rowToInvoice(upd.rows[0]), payment: { ...rowToPayment(payment), cashierName: user.fullName || null }, routing };
  }, user);
  outbox.notify();
  logger.info('Payment confirmed', { invoice: result.invoice.invoiceNumber, receipt: result.payment.receiptNumber, routing: result.routing });
  return result;
}

/**
 * Close an approved invoice the patient owes nothing on (a contract or exemption
 * covers it all). No money moves, so no receipt, book number or shift is needed:
 * it is marked paid and the patient is routed, as approve() does for new ones.
 */
async function settleNothingDue(invoiceId, user) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const inv = await lockInvoice(client, invoiceId, user);
    if (inv.status === 'paid') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة مسددة بالفعل', 409);
    if (inv.status !== 'approved') {
      throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ليست معتمدة', 409, { status: inv.status });
    }
    if (patientRemaining(inv) > 0) {
      throw new AppError(ErrorCodes.CONFLICT, 'على المريض مبلغ متبقٍ، حصّله أولاً', 409, { remaining: patientRemaining(inv) });
    }
    const upd = await client.query(
      `UPDATE invoices SET status = 'paid', version = version + 1
       WHERE id = $1 RETURNING *, GREATEST(0, COALESCE(patient_share, total) - credited_amount - paid_amount) AS remaining`, [invoiceId]);
    await doctorStatement.releaseForInvoice(client, upd.rows[0], user);
    await audit.record(client, { user, action: 'invoice.settle_nothing_due', entity: 'invoice', entityId: invoiceId,
      before: { status: inv.status }, after: { status: 'paid', patientShare: inv.patient_share, companyShare: inv.company_share } });
    const out = rowToInvoice(upd.rows[0]);
    if (inv.visit_id) {
      out.routing = await routeAfterPayment(client, {
        invoiceId, visitId: inv.visit_id, patientId: inv.patient_id, branchId: inv.branch_id, user
      });
    }
    return out;
  }, user);
  outbox.notify();
  return result;
}

/** A visit waiting for its invoice to be paid joins today's queue. Visits already queued are left as they are. */
async function enterQueue(client, visitId) {
  await client.query(
    "UPDATE visits SET queue_status = 'waiting', queued_at = NOW() WHERE id = $1 AND queue_status = 'awaiting_payment'", [visitId]);
}

/**
 * After full collection: clinic items keep/return the visit to the doctor queue;
 * lab/radiology items become paid clinical_orders the departments can pick up.
 */
async function routeAfterPayment(client, { invoiceId, visitId, patientId, branchId, user }) {
  // An inpatient's orders were opened when each charge was added
  const stay = await client.query('SELECT 1 FROM admissions WHERE final_invoice_id = $1', [invoiceId]);
  if (stay.rows[0]) return { visitId, clinicQueued: false, orders: [] };

  const items = await client.query(
    `SELECT ii.description, ii.quantity, ii.service_id, s.category, s.code, s.name_ar, s.specialty
     FROM invoice_items ii
     LEFT JOIN services s ON s.id = ii.service_id
     WHERE ii.invoice_id = $1`, [invoiceId]);

  const byType = { lab: [], radiology: [], procedure: [], clinic: [] };
  for (const row of items.rows) {
    const cat = row.category || 'clinic';
    if (cat === 'lab') byType.lab.push(row);
    else if (cat === 'radiology') byType.radiology.push(row);
    else if (cat === 'procedure') byType.procedure.push(row);
    else if (['room', 'nursing', 'inpatient', 'emergency', 'intermediate', 'icu', 'nursery', 'dialysis'].includes(cat)) continue; // ER/inpatient lines never queue a clinic
    else byType.clinic.push(row);
  }

  // ER lab and radiology requests reach the department when they are charged (before payment), so a
  // paid ER batch must not open them again. Charges from before that rule have no order and still route here.
  const { rows: [er] } = await client.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM clinical_orders o WHERE o.notes = 'er charge:' || c.id
                                              OR (o.notes = 'er ticket:' || c.er_ticket_id
                                                  AND o.items @> jsonb_build_array(jsonb_build_object('chargeId', c.id))))
                               OR c.note LIKE 'order:%')::int AS ordered
       FROM encounter_charges c JOIN services s ON s.id = c.service_id
      WHERE c.invoice_id = $1 AND c.er_ticket_id IS NOT NULL AND s.category IN ('lab', 'radiology')`, [invoiceId]);
  if (er.total > 0 && er.ordered === er.total) { byType.lab = []; byType.radiology = []; }

  // An ER batch bills work already done in the ER: it never sends the patient to a clinic queue or opens a
  // procedure order for it (F-RCP-01). The same holds for any invoice of an ER visit.
  const { rows: [ctx] } = await client.query(
    `SELECT EXISTS (SELECT 1 FROM encounter_charges WHERE invoice_id = $1 AND er_ticket_id IS NOT NULL)
            OR EXISTS (SELECT 1 FROM er_tickets WHERE invoice_id = $1) AS er_batch,
            (SELECT visit_type FROM visits WHERE id = $2) AS visit_type`, [invoiceId, visitId]);
  if (ctx.er_batch || ctx.visit_type === 'emergency') { byType.clinic = []; byType.procedure = []; }

  const summary = { visitId, clinicQueued: false, orders: [] };

  // Paid: a visit that waited for this payment (a department queue too) joins today's queue.
  await enterQueue(client, visitId);
  if (byType.clinic.length) {
    const specialty = byType.clinic.find((r) => r.specialty)?.specialty || null;
    // A visit the doctor already finished is not put back in the queue by a late payment.
    const queued = await client.query(
      `UPDATE visits SET status = 'open',
         queue_status = 'waiting',
         queued_at = NOW(),
         specialty = COALESCE($2, specialty)
       WHERE id = $1 AND status NOT IN ('completed', 'cancelled')`, [visitId, specialty]);
    if (queued.rowCount) {
      await outbox.enqueue(client, DomainEvents.VISIT_OPENED, {
        visitId, patientId, branchId, reason: 'invoice_paid_clinic'
      });
      summary.clinicQueued = true;
    }
  }

  summary.orders.push(...await openOrderGroups(client, { invoiceId, visitId, patientId, branchId, user }, byType, ['lab', 'radiology', 'procedure']));
  return summary;
}

/** Every line of the invoice is a lab test or an X-ray: the request can go to the department before payment. */
async function departmentOnly(client, invoiceId) {
  const { rows } = await client.query(
    `SELECT DISTINCT COALESCE(s.category, 'clinic') AS category
       FROM invoice_items ii LEFT JOIN services s ON s.id = ii.service_id WHERE ii.invoice_id = $1`, [invoiceId]);
  return rows.length > 0 && rows.every((r) => r.category === 'lab' || r.category === 'radiology');
}

async function openDepartmentOrders(client, ctx) {
  const { rows } = await client.query(
    `SELECT ii.description, ii.quantity, ii.service_id, s.category, s.code, s.name_ar
       FROM invoice_items ii JOIN services s ON s.id = ii.service_id
      WHERE ii.invoice_id = $1 AND s.category IN ('lab', 'radiology')`, [ctx.invoiceId]);
  const byType = { lab: rows.filter((r) => r.category === 'lab'), radiology: rows.filter((r) => r.category === 'radiology') };
  return openOrderGroups(client, ctx, byType, ['lab', 'radiology']);
}

/**
 * Sends an invoice held for the service to the treasury. With force (the department pressed "finish the
 * procedure") it goes at once; without, only once every order of the invoice is completed or cancelled.
 */
async function releaseAfterService(client, orderId, user, { force = false } = {}) {
  const { rows: [order] } = await client.query('SELECT notes, visit_id, invoice_id FROM clinical_orders WHERE id = $1', [orderId]);
  // Opened from the invoice (notes marker) or the doctor's own request the invoice paid for (invoice_id)
  const invoiceId = Number(order?.invoice_id) || Number(/^auto from invoice:(\d+)$/.exec(order?.notes || '')?.[1]);
  if (!invoiceId) return null;
  const { rows: [inv] } = await client.query(
    'SELECT id, invoice_number, total, patient_id, visit_id, branch_id, status FROM invoices WHERE id = $1 FOR UPDATE', [invoiceId]);
  if (!inv || inv.status !== 'draft') return null;
  const { rows: [left] } = await client.query(
    `SELECT COUNT(*)::int AS n FROM clinical_orders
      WHERE ((visit_id = $1 AND notes = $2) OR invoice_id = $3) AND status NOT IN ('completed', 'cancelled')`,
    [inv.visit_id, `auto from invoice:${invoiceId}`, invoiceId]);
  if (left.n > 0 && !force) return null;
  await client.query("UPDATE invoices SET status = 'sent', sent_at = NOW() WHERE id = $1", [invoiceId]);
  await audit.record(client, { user, action: 'invoice.send', entity: 'invoice', entityId: invoiceId,
    before: { status: 'draft' }, after: { status: 'sent', reason: 'service_done', orderId } });
  await outbox.enqueue(client, DomainEvents.INVOICE_SENT, {
    invoiceId, invoiceNumber: inv.invoice_number, total: inv.total,
    patientId: inv.patient_id, visitId: inv.visit_id, branchId: inv.branch_id });
  return { invoiceId, invoiceNumber: inv.invoice_number };
}

/**
 * The doctor's own pending requests that this invoice pays for: same patient and kind, asked for in the
 * last week, every requested service on the invoice (one line each, quantities counted). They become
 * paid and linked to the invoice, so the department works the doctor's request (with its notes) and no
 * second order is opened. Returns the linked order ids and the invoice lines no request covers.
 */
async function linkDoctorOrders(client, { invoiceId, patientId, branchId, user }, orderType, group) {
  const free = new Map();
  for (const r of group) {
    if (r.service_id) free.set(Number(r.service_id), (free.get(Number(r.service_id)) || 0) + (Number(r.quantity) || 1));
  }
  if (!free.size) return { linked: [], left: group };
  const { rows } = await client.query(
    `SELECT id, visit_id, items FROM clinical_orders
      WHERE patient_id = $1 AND branch_id = $2 AND order_type = $3 AND status = 'pending' AND invoice_id IS NULL
        AND ordered_at > NOW() - INTERVAL '7 days'
      ORDER BY ordered_at, id FOR UPDATE`, [patientId, branchId, orderType]);
  const linked = [];
  for (const o of rows) {
    const items = Array.isArray(o.items) ? o.items : [];
    const need = new Map();
    let usable = items.length > 0;
    for (const i of items) {
      const sid = Number(i?.serviceId);
      if (!(sid > 0)) { usable = false; break; }
      need.set(sid, (need.get(sid) || 0) + 1);
    }
    if (!usable || [...need].some(([sid, q]) => (free.get(sid) || 0) < q)) continue;
    for (const [sid, q] of need) free.set(sid, free.get(sid) - q);
    await client.query("UPDATE clinical_orders SET status = 'paid', invoice_id = $2 WHERE id = $1", [o.id, invoiceId]);
    await audit.record(client, { user, action: 'order.paid', entity: 'clinical_order', entityId: o.id,
      before: { status: 'pending' }, after: { status: 'paid', invoiceId } });
    await outbox.enqueue(client, DomainEvents.ORDER_STATUS_CHANGED, {
      orderId: o.id, visitId: o.visit_id, patientId, orderType, from: 'pending', to: 'paid', invoiceId });
    linked.push(o.id);
  }
  if (!linked.length) return { linked, left: group };
  const left = [];
  for (const r of group) {
    if (!r.service_id) { left.push(r); continue; }
    const sid = Number(r.service_id);
    const q = Math.min(Number(r.quantity) || 1, free.get(sid) || 0);
    if (q > 0) { left.push({ ...r, quantity: q }); free.set(sid, free.get(sid) - q); }
  }
  return { linked, left };
}

async function openOrderGroups(client, { invoiceId, visitId, patientId, branchId, user }, byType, types) {
  const opened = [];
  for (const orderType of types) {
    let group = byType[orderType] || [];
    if (!group.length) continue;
    const exists = await client.query(
      `SELECT id FROM clinical_orders
       WHERE order_type = $2 AND (invoice_id = $3 OR (visit_id = $1 AND notes ~ ('invoice:' || $4 || '(\\D|$)')))
       ORDER BY id`, [visitId, orderType, Number(invoiceId), String(invoiceId)]);
    if (exists.rows[0]) {
      for (const { id } of exists.rows) {
        await client.query(
          `UPDATE clinical_orders SET status = 'paid' WHERE id = $1 AND status IN ('pending','paid')`, [id]);
        opened.push({ orderType, orderId: id, reused: true });
      }
      continue;
    }
    const doctor = await linkDoctorOrders(client, { invoiceId, patientId, branchId, user }, orderType, group);
    opened.push(...doctor.linked.map((orderId) => ({ orderType, orderId, reused: true })));
    group = doctor.left;
    if (!group.length) continue;
    const payload = group.map((r) => ({
      code: r.code || null,
      name: r.name_ar || r.description,
      serviceId: r.service_id,
      quantity: r.quantity
    }));
    const { rows } = await client.query(
      `INSERT INTO clinical_orders (visit_id, patient_id, order_type, items, priority, notes, ordered_by, branch_id, status)
       VALUES ($1,$2,$3,$4::jsonb,'normal',$5,$6,$7,'paid') RETURNING id`,
      [visitId, patientId, orderType, JSON.stringify(payload),
        `auto from invoice:${invoiceId}`, userId(user), branchId]);
    await outbox.enqueue(client, DomainEvents.ORDER_CREATED, {
      orderId: rows[0].id, visitId, patientId, orderType, status: 'paid', invoiceId
    });
    opened.push({ orderType, orderId: rows[0].id, reused: false });
  }
  return opened;
}

/**
 * The department presses "finish the procedure" (sample drawn, X-ray done) on a request reception sent
 * before payment: its invoice goes to the treasury. Result entry stays open after it.
 */
async function sendHeldToCashier(orderId, user) {
  requireDb();
  const sent = await withTransaction(async (client) => {
    const { rows: [order] } = await client.query(
      'SELECT id, branch_id, order_type, status FROM clinical_orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!order || order.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الطلب غير موجود', 404);
    if (order.status === 'cancelled') throw new AppError(ErrorCodes.CONFLICT, 'الطلب ملغي', 409);
    const done = await releaseAfterService(client, order.id, user, { force: true });
    if (!done) throw new AppError(ErrorCodes.CONFLICT, 'لا توجد فاتورة منتظرة لهذا الطلب، ربما أُرسلت للخزنة بالفعل', 409);
    return done;
  }, user);
  outbox.notify();
  return sent;
}

/**
 * Give back part of what was paid on an invoice: a refund receipt, a credit note, the doctor's share
 * and provider cost follow. Only through a refund request from reception that the treasury approved
 * (decideCancellation); there is no direct refund.
 */
/**
 * Cash leaves the drawer only for money that came in as cash (F-REF-03): a cash refund is capped at what was
 * paid on the invoice in cash or from the patient's advance and not yet refunded in cash, so a card or transfer
 * payment cannot be turned into cash at the desk. It also needs that much cash in the drawer it is paid out of.
 * Card and transfer refunds keep the overall cap (what is paid on the invoice).
 */
async function assertRefundable(client, inv, method, amount, shift) {
  if (method !== 'cash') return;
  const { rows: [{ room }] } = await client.query(
    `SELECT GREATEST(0, COALESCE(SUM(CASE
              WHEN kind = 'payment' AND method IN ('cash', 'deposit') THEN amount
              WHEN kind = 'refund' AND method = 'cash' THEN -amount
              ELSE 0 END), 0))::numeric(14,2)::text AS room
       FROM payments WHERE invoice_id = $1`, [inv.id]);
  if (Money.compare(amount, room) > 0) {
    throw new AppError(ErrorCodes.CONFLICT,
      `لا يُرد ${amount} نقداً: المدفوع نقداً على الفاتورة ولم يُرد ${room}. الباقي يُرد بنفس طريقة دفعه (بطاقة أو تحويل)`, 409,
      { method, refundableInCash: room });
  }
  if (shift) {
    const { EXPECTED_SQL } = require('../cashier/cashier.service');
    const { rows: [{ expected }] } = await client.query(EXPECTED_SQL, [shift.id]);
    if (Money.compare(amount, expected || 0) > 0) {
      throw new AppError(ErrorCodes.FINANCIAL_LOCK,
        `الدرج فيه ${Money.normalize(expected || 0)} فقط ولا يكفي لرد ${amount} نقداً`, 409, { drawer: Money.normalize(expected || 0) });
    }
  }
}

async function applyRefund(client, inv, { amount, method, reason, shift, itemId = null }, user) {
    const invoiceId = inv.id;
    if (inv.status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ملغاة', 409);
    // Cash refunds are paid out of the treasury officer's drawer, so it must be open to show the cash leaving.
    if (method === 'cash' && !shift) {
      throw new AppError(ErrorCodes.FINANCIAL_LOCK, 'افتح وردية أولاً قبل رد أي مبلغ نقدي', 409);
    }
    const over = await client.query('SELECT $1::numeric > $2::numeric AS over', [amount, inv.paid_amount]);
    if (over.rows[0].over) {
      throw new AppError(ErrorCodes.CONFLICT, 'مبلغ الاسترداد أكبر من المدفوع', 409, { paidAmount: inv.paid_amount });
    }
    await assertRefundable(client, inv, method, Money.normalize(amount), shift);
    // Cash taken back out of a drawer counts against the refunder's open shift, if there is one
    const payment = await recordMovement(client, inv,
      { kind: 'refund', method, amount, reason, shiftId: shift?.id ?? null }, user);
    // The refunded amount is credited, not owed again (F-REV-01): what the patient owes falls by it.
    await ledger.postInvoiceCredit(client, {
      invoiceId, invoiceNumber: inv.invoice_number, amount, total: inv.total, vatTotal: inv.vat_total,
      branchId: inv.branch_id, createdBy: userId(user) });
    // A refund for one named service: that service is marked refunded, so the doctor's share and the
    // provider cost of it alone go back; the rest of the invoice keeps what it earned.
    if (itemId) {
      const marked = await client.query(
        `UPDATE invoice_items SET refunded_at = NOW(), refunded_amount = $3
          WHERE id = $1 AND invoice_id = $2 AND refunded_at IS NULL RETURNING id`, [itemId, invoiceId, amount]);
      if (!marked.rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'هذه الخدمة مستردة بالفعل', 409);
    }
    const upd = await client.query(
      `UPDATE invoices SET paid_amount = paid_amount - $2::numeric,
         credited_amount = credited_amount + $2::numeric,
         item_refunded_amount = item_refunded_amount + CASE WHEN $3::boolean THEN $2::numeric ELSE 0 END,
         status = CASE
           WHEN paid_amount - $2::numeric >= COALESCE(patient_share, total) - credited_amount - $2::numeric THEN 'paid'
           WHEN paid_amount - $2::numeric = 0 THEN 'approved'
           ELSE 'partial' END,
         version = version + 1
       WHERE id = $1 RETURNING *, GREATEST(0, COALESCE(patient_share, total) - credited_amount - paid_amount) AS remaining`, [invoiceId, amount, Boolean(itemId)]);
    await doctorStatement.releaseForInvoice(client, upd.rows[0], user);
    await audit.record(client, { user, action: 'invoice.refund', entity: 'invoice', entityId: invoiceId,
      before: { paidAmount: inv.paid_amount, status: inv.status },
      after: { paidAmount: upd.rows[0].paid_amount, status: upd.rows[0].status, receipt: payment.receipt_number, amount, reason } });
    await outbox.enqueue(client, DomainEvents.REFUND_ISSUED, {
      invoiceId, invoiceNumber: inv.invoice_number, receiptNumber: payment.receipt_number, amount, reason });
    return { invoice: upd.rows[0], payment };
}

async function approve(invoiceId, user, ifMatch) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const inv = await lockInvoice(client, invoiceId, user, ifMatch);
    if (inv.status !== 'sent') {
      throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ليست في انتظار الاعتماد', 409, { status: inv.status });
    }
    if (inv.created_by != null && inv.created_by === userId(user)) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك اعتماد فاتورة أنشأتها بنفسك', 403);
    }
    // Nothing left for the patient to pay (contract covers it all): there is no
    // collection step, so the invoice is settled on approval and the patient is
    // routed now. Otherwise it would sit at 'approved' and never reach the clinic.
    const nothingDue = !(patientDueAmount(inv) > 0);
    // Referred by a doctor or an employee: the patient pays nothing, the referrer is charged right after approval.
    const referred = !nothingDue && !!inv.referral_kind;
    let { rows } = await client.query(
      `UPDATE invoices SET status = $3, approved_at = NOW(), approved_by = $2, version = version + 1
       WHERE id = $1 RETURNING *, GREATEST(0, COALESCE(patient_share, total) - credited_amount - paid_amount) AS remaining`,
      [invoiceId, userId(user), nothingDue ? 'paid' : 'approved']);
    // Revenue and the receivable are recognised here, on approval, not when reception drafts the
    // invoice (F-REV-02): a returned or abandoned draft never reaches the books. Invoices drafted
    // before this rule already carry their accrual, which is not posted twice.
    await ledger.postInvoiceAccrual(client, {
      invoiceId, invoiceNumber: inv.invoice_number, total: inv.total, vatTotal: inv.vat_total,
      hospitalShare: inv.hospital_share || 0, branchId: inv.branch_id, createdBy: userId(user) });
    await audit.record(client, { user, action: 'invoice.approve', entity: 'invoice', entityId: invoiceId,
      before: { status: 'sent' }, after: { status: rows[0].status, total: inv.total } });
    await outbox.enqueue(client, DomainEvents.INVOICE_APPROVED, {
      invoiceId, invoiceNumber: inv.invoice_number, total: inv.total, patientId: inv.patient_id, visitId: inv.visit_id });
    // Settled on approval: the doctor's share and provider costs are earned now, not when the company pays its claim.
    if (referred) {
      const charged = await referralService.charge(client, { ...inv, ...rows[0] }, user);
      if (charged) rows = [charged];
    }
    const settled = nothingDue || referred;
    if (settled) await doctorStatement.releaseForInvoice(client, rows[0], user);
    const out = rowToInvoice(rows[0]);
    if (settled && inv.visit_id) {
      out.routing = await routeAfterPayment(client, {
        invoiceId, visitId: inv.visit_id, patientId: inv.patient_id, branchId: inv.branch_id, user
      });
    }
    return out;
  }, user);
  outbox.notify();
  return result;
}

async function returnInvoice(invoiceId, reason, user, ifMatch) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const inv = await lockInvoice(client, invoiceId, user, ifMatch);
    if (inv.status !== 'sent') {
      throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ليست في انتظار الاعتماد', 409, { status: inv.status });
    }
    const { rows } = await client.query(
      `UPDATE invoices SET status = 'returned', returned_at = NOW(), returned_by = $2, return_reason = $3, version = version + 1
       WHERE id = $1 RETURNING *, GREATEST(0, COALESCE(patient_share, total) - credited_amount - paid_amount) AS remaining`, [invoiceId, userId(user), reason]);
    await audit.record(client, { user, action: 'invoice.return', entity: 'invoice', entityId: invoiceId,
      before: { status: 'sent' }, after: { status: 'returned', reason } });
    await outbox.enqueue(client, DomainEvents.INVOICE_RETURNED, {
      invoiceId, invoiceNumber: inv.invoice_number, reason, createdBy: inv.created_by });
    return rowToInvoice(rows[0]);
  }, user);
  outbox.notify();
  return result;
}

/** Undo what an invoice set in motion, so nothing is served or stuck after it is voided. */
async function releaseVoidedInvoice(client, inv, user = null) {
  // Reverse any doctor share / provider cost released for it (an invoice settled with nothing due has some).
  await doctorStatement.releaseForInvoice(client, { ...inv, status: 'voided' }, user);
  const note = `auto from invoice:${inv.id}`;
  const started = await client.query(
    `SELECT 1 FROM clinical_orders WHERE ((visit_id = $1 AND notes = $2) OR invoice_id = $3)
        AND status NOT IN ('pending','paid','cancelled')`,
    [inv.visit_id, note, inv.id]);
  if (started.rows[0]) {
    throw new AppError(ErrorCodes.CONFLICT, 'بدأ تنفيذ المعمل أو الأشعة لهذه الفاتورة، لا يمكن إلغاؤها', 409);
  }
  await client.query("UPDATE clinical_orders SET status = 'cancelled' WHERE visit_id = $1 AND notes = $2", [inv.visit_id, note]);
  // The doctor's own request this invoice paid for is still wanted: it waits for payment again.
  await client.query(
    "UPDATE clinical_orders SET status = 'pending', invoice_id = NULL WHERE invoice_id = $1 AND status IN ('pending', 'paid')", [inv.id]);
  await client.query(
    `UPDATE visits SET queue_status = 'cancelled', status = 'cancelled'
      WHERE id = $1 AND visit_type = 'clinic' AND queue_status IN ('waiting', 'awaiting_payment')
        AND NOT EXISTS (SELECT 1 FROM invoices WHERE visit_id = $1 AND status <> 'voided')`, [inv.visit_id]);
  await client.query('UPDATE encounter_charges SET invoice_id = NULL WHERE invoice_id = $1', [inv.id]);
  await client.query('UPDATE er_tickets SET invoice_id = NULL, payment_requested_at = NULL WHERE invoice_id = $1', [inv.id]);
  await client.query(
    'UPDATE admissions SET final_invoice_id = NULL, final_invoice_requested_at = NULL WHERE final_invoice_id = $1', [inv.id]);
}

/**
 * Reception asks; the treasury decides. Until it approves, the invoice stays exactly as it was.
 * For a paid invoice the treasury confirms the original receipt is back in hand, and the refund
 * and the cancellation happen in one transaction.
 */
async function requestCancellation(invoiceId, reason, user, { amount = null, itemId = null } = {}) {
  requireDb();
  const request = await withTransaction(async (client) => {
    const inv = await lockInvoice(client, invoiceId, user);
    if (inv.status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ملغاة بالفعل', 409);
    if (inv.referral_kind && inv.referral_amount != null) {
      throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة محمّلة على الجهة المحوِّلة ولا تُلغى أو تُسترد من هنا، راجع المحاسبة', 409);
    }
    // Refund of one service: the amount is what the patient paid for it (after discount, their share under a contract)
    if (itemId) {
      const { rows: [item] } = await client.query(
        `SELECT ii.id, ii.refunded_at,
                COALESCE(ii.patient_share, round(ii.amount * ii.quantity * (100 - COALESCE(i.discount_percent, 0)) / 100
                                                 * (1 + COALESCE(ii.vat_rate, 0) / 100), 2)) AS value
           FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE ii.id = $1 AND ii.invoice_id = $2`, [itemId, invoiceId]);
      if (!item) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الخدمة ليست على هذه الفاتورة', 400, { fields: ['itemId'] });
      if (item.refunded_at) throw new AppError(ErrorCodes.CONFLICT, 'هذه الخدمة مستردة بالفعل', 409);
      if (!(Number(item.value) > 0)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يوجد مبلغ دفعه المريض لهذه الخدمة', 400, { fields: ['itemId'] });
      if (Number(item.value) > Number(inv.paid_amount)) {
        throw new AppError(ErrorCodes.CONFLICT, `قيمة الخدمة ${item.value} أكبر من المدفوع (${inv.paid_amount})`, 409, { paidAmount: inv.paid_amount });
      }
      amount = item.value;
    }
    // With an amount it asks to give that much back and keep the invoice; without, to cancel it all.
    const kind = amount != null ? 'refund' : 'cancel';
    if (kind === 'refund' && !(Number(amount) > 0 && Number(amount) <= Number(inv.paid_amount))) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, `مبلغ الاسترداد بين 0 والمدفوع (${inv.paid_amount})`, 400, { fields: ['amount'], paidAmount: inv.paid_amount });
    }
    // Paid/partially-paid invoices can be requested too; cashier refunds then approves.
    const pending = await client.query(
      "SELECT 1 FROM invoice_cancel_requests WHERE invoice_id = $1 AND status = 'pending'", [invoiceId]);
    if (pending.rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'يوجد طلب إلغاء أو استرداد قيد المراجعة لهذه الفاتورة', 409);
    const { rows } = await client.query(
      `INSERT INTO invoice_cancel_requests (invoice_id, reason, requested_by, branch_id, kind, amount, item_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [invoiceId, reason, userId(user), inv.branch_id, kind, kind === 'refund' ? amount : null, itemId || null]);
    await audit.record(client, { user, action: kind === 'refund' ? 'invoice.refund_request' : 'invoice.cancel_request', entity: 'invoice', entityId: invoiceId,
      after: { requestId: rows[0].id, reason, status: inv.status, ...(kind === 'refund' ? { amount, itemId } : {}) } });
    await outbox.enqueue(client, DomainEvents.INVOICE_CANCEL_REQUESTED, {
      invoiceId, invoiceNumber: inv.invoice_number, requestId: rows[0].id, reason, branchId: inv.branch_id });
    return rows[0];
  }, user);
  outbox.notify();
  return rowToCancelRequest(request);
}

const rowToCancelRequest = (r) => ({
  id: r.id, invoiceId: r.invoice_id, reason: r.reason, status: r.status,
  kind: r.kind || 'cancel', amount: r.amount ?? null, itemId: r.item_id ?? null, itemDescription: r.item_description || null,
  requestedBy: r.requested_by, requestedByName: r.requested_by_name, requestedAt: r.requested_at,
  decidedBy: r.decided_by, decidedAt: r.decided_at, decisionNote: r.decision_note,
  invoiceNumber: r.invoice_number, invoiceStatus: r.invoice_status, total: r.total,
  paidAmount: r.paid_amount, patientName: r.patient_name, patientMrn: r.patient_mrn
});

async function listCancelRequests({ status = 'pending', limit = 50 } = {}, user) {
  requireDb();
  const params = [branchOf(user), String(status).split(',').filter(Boolean)];
  params.push(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200));
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT c.*, i.invoice_number, i.status AS invoice_status, i.total, i.paid_amount, i.patient_id,
              p.full_name AS patient_name, p.mrn AS patient_mrn, u.full_name AS requested_by_name,
              ii.description AS item_description
       FROM invoice_cancel_requests c
       LEFT JOIN invoice_items ii ON ii.id = c.item_id
       JOIN invoices i ON i.id = c.invoice_id JOIN patients p ON p.id = i.patient_id
       LEFT JOIN users u ON u.id = c.requested_by
       WHERE c.branch_id = $1 AND c.status = ANY($2::text[])
       ORDER BY c.requested_at ASC LIMIT $3`, params);
    await audit.recordAccess(user, [...new Set(rows.map((r) => r.patient_id))], 'invoice.cancel_requests');
    return rows.map(rowToCancelRequest);
  });
}

async function decideCancellation(requestId, { approve, note = null, refundMethod = null, originalReceiptReturned = false, approvalUsername = null, approvalPassword = null, approvalCode = null }, user) {
  requireDb();
  // Cancelling a paid invoice hands money back from the drawer. A cashier holds both the drawer and
  // the cancellation decision, so a refund needs a supervisor (invoice:refund) as well (F-SOD-04):
  // the decider's own permission, or a supervisor's credentials given with the decision.
  const canRefund = hasPermission(user?.roles || [], 'invoice:refund');
  const refundApprover = approve && !canRefund && approvalUsername && approvalPassword
    ? await auth.verifyCredentials(approvalUsername, approvalPassword, 'invoice:refund', approvalCode) : null;
  if (refundApprover && Number(refundApprover.id) === Number(userId(user))) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'اعتماد الرد من مشرف غيرك', 403);
  }
  const result = await withTransaction(async (client) => {
    const cur = await client.query('SELECT * FROM invoice_cancel_requests WHERE id = $1 FOR UPDATE', [requestId]);
    const req = cur.rows[0];
    if (!req || req.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'طلب الإلغاء غير موجود', 404);
    if (req.status !== 'pending') {
      throw new AppError(ErrorCodes.CONFLICT, 'تم البت في هذا الطلب بالفعل', 409, { status: req.status });
    }
    if (req.requested_by === userId(user)) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك البت في طلب قدمته بنفسك', 403);
    }
    // If the decision may refund, acquire the shift lock before the invoice lock. A missing shift
    // remains acceptable until we know the invoice actually has money to return.
    const shift = approve && refundMethod ? await lockOpenShift(client, user.id) : null;
    const inv = await lockInvoice(client, req.invoice_id, user);
    let invoice = inv;
    let refundPayment = null;
    if (approve && req.kind === 'refund') {
      // Part of what was paid goes back; the invoice stays. Same checks as giving back on a cancellation.
      if (!refundMethod) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حدد طريقة رد المبلغ', 400, { fields: ['refundMethod'] });
      if (Number(req.amount) > Number(inv.paid_amount)) {
        throw new AppError(ErrorCodes.CONFLICT, `المطلوب رده ${req.amount} أكبر من المدفوع الآن ${inv.paid_amount}`, 409, { paidAmount: inv.paid_amount });
      }
      if (!canRefund && !refundApprover) {
        throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, `رد ${req.amount} يحتاج موافقة مشرف`, 403, { requiresApproval: true });
      }
      if (refundApprover && Number(refundApprover.id) === Number(req.requested_by)) {
        throw new AppError(ErrorCodes.FORBIDDEN, 'من طلب الاسترداد لا يعتمد رد مبلغه', 403);
      }
      if (refundMethod === 'cash' && !shift) throw new AppError(ErrorCodes.FINANCIAL_LOCK, 'افتح وردية أولاً قبل رد أي مبلغ نقدي', 409);
      const done = await applyRefund(client, inv, { amount: req.amount, method: refundMethod, reason: req.reason, shift, itemId: req.item_id }, user);
      invoice = done.invoice;
      refundPayment = done.payment;
    } else if (approve) {
      if (inv.status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ملغاة بالفعل', 409);
      if (Number(inv.paid_amount) > 0) {
        if (!refundMethod) {
          throw new AppError(ErrorCodes.CONFLICT, 'على الفاتورة مدفوعات، حدد طريقة رد المبلغ أو ارفض الطلب', 409,
            { paidAmount: inv.paid_amount });
        }
        if (originalReceiptReturned !== true) {
          throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أكد استلام الإيصال الأصلي من المريض', 400,
            { fields: ['originalReceiptReturned'] });
        }
        if (!canRefund && !refundApprover) {
          throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION,
            `الفاتورة مدفوع منها ${inv.paid_amount}؛ إلغاؤها يرد المبلغ ويحتاج موافقة مشرف`, 403, { requiresApproval: true });
        }
        if (refundApprover && Number(refundApprover.id) === Number(req.requested_by)) {
          throw new AppError(ErrorCodes.FORBIDDEN, 'من طلب الإلغاء لا يعتمد رد مبلغه', 403);
        }
        if (!shift) throw new AppError(ErrorCodes.FINANCIAL_LOCK, 'افتح وردية أولاً قبل رد أي مبلغ', 409);
        await assertRefundable(client, inv, refundMethod, Money.normalize(inv.paid_amount), shift);
        refundPayment = await recordMovement(client, inv, {
          kind: 'refund', method: refundMethod, amount: inv.paid_amount, reason: req.reason, shiftId: shift.id
        }, user);
        const zeroed = await client.query('UPDATE invoices SET paid_amount = 0 WHERE id = $1 RETURNING *', [inv.id]);
        await doctorStatement.releaseForInvoice(client, zeroed.rows[0], user);
        await outbox.enqueue(client, DomainEvents.REFUND_ISSUED, {
          invoiceId: inv.id, invoiceNumber: inv.invoice_number, receiptNumber: refundPayment.receipt_number,
          amount: inv.paid_amount, reason: req.reason });
      }
      await releaseVoidedInvoice(client, inv, user);
      const upd = await client.query(
        `UPDATE invoices SET status = 'voided', voided_at = NOW(), void_reason = $2, voided_by = $3, version = version + 1
         WHERE id = $1 RETURNING *, GREATEST(0, COALESCE(patient_share, total) - credited_amount - paid_amount) AS remaining`, [inv.id, req.reason, userId(user)]);
      invoice = upd.rows[0];
      await ledger.reverseInvoiceAccrual(client, {
        invoiceId: inv.id, invoiceNumber: inv.invoice_number, total: inv.total, vatTotal: inv.vat_total,
        branchId: inv.branch_id, createdBy: userId(user) });
    }
    const { rows } = await client.query(
      `UPDATE invoice_cancel_requests SET status = $2, decided_by = $3, decided_at = NOW(), decision_note = $4, refund_approved_by = $5
       WHERE id = $1 RETURNING *`, [requestId, approve ? 'approved' : 'rejected', userId(user), note, refundPayment ? (refundApprover ? refundApprover.id : userId(user)) : null]);
    const refundKind = req.kind === 'refund';
    await audit.record(client, { user, action: `invoice.${refundKind ? 'refund' : 'cancel'}_${approve ? 'approve' : 'reject'}`,
      entity: 'invoice', entityId: inv.id,
      before: { status: inv.status, paidAmount: inv.paid_amount },
      after: { status: invoice.status, requestId, reason: req.reason, note,
        refundReceipt: refundPayment?.receipt_number || null, originalReceiptReturned: Boolean(refundPayment) } });
    if (!(refundKind && approve)) {
      await outbox.enqueue(client, approve ? DomainEvents.INVOICE_VOIDED : DomainEvents.INVOICE_CANCEL_REJECTED, {
        invoiceId: inv.id, invoiceNumber: inv.invoice_number, requestId, reason: approve ? req.reason : note });
    }
    return { request: rowToCancelRequest(rows[0]), invoice: rowToInvoice(invoice),
      refund: refundPayment ? rowToPayment(refundPayment) : null };
  }, user);
  outbox.notify();
  return result;
}


/**
 * Reception reworks a returned invoice and sends it back to the treasury inbox.
 */
/**
 * Reception corrects a returned invoice before resending it: items, quantities, discount.
 * Only while nothing has been paid; the accrual is adjusted by the difference.
 */
async function editReturned(invoiceId, { items, discountPercent = 0, discountReason = null,
  approvalUsername = null, approvalPassword = null, approvalCode = null, priceApprovalUsername = null, priceApprovalPassword = null, priceApprovalCode = null }, user, ifMatch) {
  requireDb();
  const discount = await resolveDiscount(user, discountPercent, discountReason, approvalUsername, approvalPassword, approvalCode);
  const result = await withTransaction(async (client) => {
    const inv = await lockInvoice(client, invoiceId, user, ifMatch);
    if (inv.status !== 'returned') {
      throw new AppError(ErrorCodes.CONFLICT, 'التعديل متاح للفواتير المرتجعة فقط', 409, { status: inv.status });
    }
    if (Number(inv.paid_amount) > 0) {
      throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة عليها مدفوعات ولا يمكن تعديلها', 409, { paidAmount: inv.paid_amount });
    }
    const before = await client.query(
      'SELECT service_id, description, amount, quantity FROM invoice_items WHERE invoice_id = $1 ORDER BY id', [invoiceId]);
    await client.query('DELETE FROM invoice_items WHERE invoice_id = $1', [invoiceId]);
    await client.query(
      `UPDATE invoices SET discount_percent = $2, discount_reason = $3, discount_requested_by = $4,
         discount_approved_by = $5, version = version + 1 WHERE id = $1`,
      [invoiceId, discount.percent, discount.reason, userId(user), discount.approvedBy]);
    // An edit keeps the contract the invoice was issued under
    const contract = inv.contract_id
      ? await contracts.getContractById(client, inv.contract_id, user, { requireValid: false }) : null;
    const updated = await writeItemsAndTotals(client, {
      invoiceId, branchId: inv.branch_id, items, discountPercent: discount.percent, contract,
      priceApproval: { username: priceApprovalUsername, password: priceApprovalPassword, code: priceApprovalCode, verified: discount.approver || null } }, user);
    await ledger.adjustInvoiceAccrual(client, {
      invoiceId, invoiceNumber: inv.invoice_number, newTotal: updated.total, newVat: updated.vat_total,
      newHospitalShare: updated.hospital_share || 0,
      branchId: inv.branch_id, createdBy: userId(user) });
    await audit.record(client, { user, action: 'invoice.edit', entity: 'invoice', entityId: invoiceId,
      before: { items: before.rows, discountPercent: inv.discount_percent, total: inv.total },
      after: { items, discountPercent: discount.percent, total: updated.total, discountApprovedBy: discount.approvedBy } });
    return rowToInvoice({ ...updated, remaining: updated.patient_share });
  }, user);
  return result;
}

async function resendReturned(invoiceId, user, ifMatch) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const inv = await lockInvoice(client, invoiceId, user, ifMatch);
    if (inv.status !== 'returned') {
      throw new AppError(ErrorCodes.CONFLICT, 'إعادة الإرسال متاحة للفواتير المرتجعة فقط', 409, { status: inv.status });
    }
    const { rows } = await client.query(
      `UPDATE invoices SET status = 'sent', sent_at = NOW(),
         return_reason = NULL, returned_at = NULL, returned_by = NULL,
         version = version + 1
       WHERE id = $1 RETURNING *, GREATEST(0, COALESCE(patient_share, total) - credited_amount - paid_amount) AS remaining`, [invoiceId]);
    await audit.record(client, { user, action: 'invoice.resend', entity: 'invoice', entityId: invoiceId,
      before: { status: 'returned' }, after: { status: 'sent' } });
    await outbox.enqueue(client, DomainEvents.INVOICE_SENT, {
      invoiceId, invoiceNumber: inv.invoice_number, total: inv.total,
      patientId: inv.patient_id, visitId: inv.visit_id, resent: true });
    return rowToInvoice(rows[0]);
  }, user);
  outbox.notify();
  logger.info('Returned invoice resent', { invoice: result.invoiceNumber });
  return result;
}


/**
 * Cashier operations log: payments/refunds with invoice + patient context.
 * Filters: from, to (YYYY-MM-DD), method, kind, q (invoice/patient/receipt/book receipt)
 */
async function listCollections({ from, to, method, kind, q, limit = 100 } = {}, user) {
  requireDb();
  const where = ['p.branch_id = $1'];
  const params = [branchOf(user)];
  if (from) {
    params.push(from);
    where.push(`(p.created_at AT TIME ZONE 'Africa/Cairo')::date >= $${params.length}::date`);
  }
  if (to) {
    params.push(to);
    where.push(`(p.created_at AT TIME ZONE 'Africa/Cairo')::date <= $${params.length}::date`);
  }
  if (method) {
    params.push(method);
    where.push(`p.method = $${params.length}`);
  }
  if (kind) {
    params.push(kind);
    where.push(`p.kind = $${params.length}`);
  }
  if (q && String(q).trim()) {
    params.push(`%${String(q).trim()}%`);
    where.push(`(
      i.invoice_number ILIKE $${params.length}
      OR p.receipt_number ILIKE $${params.length}
      OR COALESCE(p.book_receipt_number,'') ILIKE $${params.length}
      OR COALESCE(pt.full_name,'') ILIKE $${params.length}
      OR COALESCE(pt.mrn,'') ILIKE $${params.length}
    )`);
  }
  params.push(Math.min(Math.max(parseInt(limit, 10) || 100, 1), 300));
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT p.*, i.invoice_number, i.total AS invoice_total, i.status AS invoice_status, i.patient_id,
              pt.full_name AS patient_name, pt.mrn AS patient_mrn,
              u.full_name AS cashier_name
         FROM payments p
         JOIN invoices i ON i.id = p.invoice_id
         JOIN patients pt ON pt.id = i.patient_id
         LEFT JOIN users u ON u.id = p.created_by
        WHERE ${where.join(' AND ')}
        ORDER BY p.created_at DESC
        LIMIT $${params.length}`, params);
    await audit.recordAccess(user, [...new Set(rows.map((r) => r.patient_id || null).filter(Boolean))], 'payment.list');
    return rows.map(rowToPayment);
  });
}

/** Today at this branch for the reception desk: patients, invoices sent, returned, waiting and collected (Cairo day). */
async function todaySummary(user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows: [r] } = await client.query(
      `WITH today AS (SELECT (NOW() AT TIME ZONE 'Africa/Cairo')::date AS d)
       SELECT
         (SELECT COUNT(DISTINCT v.patient_id) FROM visits v, today
           WHERE v.branch_id = $1 AND (v.opened_at AT TIME ZONE 'Africa/Cairo')::date = today.d) AS patients,
         (SELECT COUNT(*) FROM patients p, today
           WHERE p.branch_id = $1 AND (p.created_at AT TIME ZONE 'Africa/Cairo')::date = today.d) AS new_patients,
         (SELECT COUNT(*) FROM invoices i, today
           WHERE i.branch_id = $1 AND (i.created_at AT TIME ZONE 'Africa/Cairo')::date = today.d) AS invoices,
         (SELECT COUNT(*) FROM invoices i, today
           WHERE i.branch_id = $1 AND i.created_by = $2 AND (i.created_at AT TIME ZONE 'Africa/Cairo')::date = today.d) AS mine,
         (SELECT COALESCE(SUM(i.total), 0) FROM invoices i, today
           WHERE i.branch_id = $1 AND i.status <> 'voided' AND (i.created_at AT TIME ZONE 'Africa/Cairo')::date = today.d) AS billed,
         (SELECT COUNT(*) FROM invoices i WHERE i.branch_id = $1 AND i.status = 'returned') AS returned,
         (SELECT COUNT(*) FROM invoices i WHERE i.branch_id = $1 AND i.status = 'sent') AS waiting_cashier,
         (SELECT COALESCE(SUM(CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END), 0) FROM payments p, today
           WHERE p.branch_id = $1 AND (p.created_at AT TIME ZONE 'Africa/Cairo')::date = today.d) AS collected`,
      [branchOf(user), userId(user)]);
    return {
      patients: Number(r.patients), newPatients: Number(r.new_patients), invoices: Number(r.invoices), mine: Number(r.mine),
      billed: r.billed, returned: Number(r.returned), waitingCashier: Number(r.waiting_cashier), collected: r.collected
    };
  });
}

module.exports = { referralSources: referralService.listSources, todaySummary, resolveDiscount, createInvoice, getInvoice, listInvoices, approve, returnInvoice, editReturned, resendReturned, pay, settleNothingDue, listCollections,
  requestCancellation, listCancelRequests, decideCancellation, releaseAfterService, sendHeldToCashier };
