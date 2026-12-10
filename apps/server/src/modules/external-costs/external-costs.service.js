/**
 * External providers of a service (dental labs etc.): their price list per service, choosing the provider
 * of an invoiced line, correcting one line's cost or doctor share, and what each provider is owed.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const doctorStatement = require('../doctor-statement/doctor-statement.service');

const branchOf = (user) => user?.branchId || 1;

async function listCosts(user) {
  const { rows } = await getPool().query(
    `SELECT c.service_id, p.id AS provider_id, p.name, c.cost
       FROM service_costs c JOIN service_providers p ON p.id = c.provider_id
      WHERE p.branch_id = $1 ORDER BY c.service_id, p.name`, [branchOf(user)]);
  return rows.map((r) => ({ serviceId: r.service_id, providerId: r.provider_id, name: r.name, cost: r.cost }));
}

/** Replace the providers of one service. Lines already invoiced keep the cost they were given. */
async function saveServiceProviders(serviceId, { providers }, user) {
  return withTransaction(async (client) => {
    const { rows: [service] } = await client.query(
      'SELECT id FROM services WHERE id = $1 AND branch_id = $2 FOR UPDATE', [serviceId, branchOf(user)]);
    if (!service) throw new AppError(ErrorCodes.NOT_FOUND, 'الخدمة غير موجودة', 404);
    const before = (await client.query('SELECT provider_id, cost FROM service_costs WHERE service_id = $1', [serviceId])).rows;
    await client.query('DELETE FROM service_costs WHERE service_id = $1', [serviceId]);
    for (const { name, cost } of providers) {
      const { rows: [p] } = await client.query(
        `INSERT INTO service_providers (name, branch_id) VALUES ($1, $2)
         ON CONFLICT (branch_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [name.trim(), branchOf(user)]);
      await client.query(
        `INSERT INTO service_costs (service_id, provider_id, cost, updated_by) VALUES ($1,$2,$3,$4)
         ON CONFLICT (service_id, provider_id) DO UPDATE SET cost = EXCLUDED.cost`, [serviceId, p.id, cost, user.id]);
    }
    await audit.record(client, { user, action: 'service.providers_changed', entity: 'service', entityId: serviceId,
      before: { providers: before }, after: { providers } });
    return { serviceId, providers: providers.length };
  }, user);
}

/** Invoice lines that carry a cost, wait for a provider, or (all=true) any line, newest first. */
async function listItems({ pending = false, all = false, invoiceId = null, q = '' } = {}, user) {
  const { rows } = await getPool().query(
    `SELECT ii.id, ii.invoice_id, i.invoice_number, i.status, i.created_at, p.full_name AS patient_name,
            ii.service_id, ii.description, ii.amount * ii.quantity AS line_total, ii.quantity, ii.needs_provider,
            ii.provider_id, sp.name AS provider_name, ii.external_cost, ii.doctor_waived,
            l.employee_id, e.full_name AS doctor_name, l.share_amount, l.share_type, l.share_value,
            (SELECT json_agg(json_build_object('providerId', c.provider_id, 'name', x.name, 'cost', c.cost) ORDER BY x.name)
               FROM service_costs c JOIN service_providers x ON x.id = c.provider_id WHERE c.service_id = ii.service_id) AS options
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       JOIN patients p ON p.id = i.patient_id
       LEFT JOIN service_providers sp ON sp.id = ii.provider_id
       LEFT JOIN doctor_share_lines l ON l.invoice_item_id = ii.id
       LEFT JOIN employees e ON e.id = l.employee_id
      WHERE i.branch_id = $1 AND i.status NOT IN ('voided')
        AND ($2::boolean IS FALSE OR ii.needs_provider)
        AND ($3::boolean OR ii.needs_provider OR ii.external_cost IS NOT NULL)
        AND ($4::int IS NULL OR i.id = $4)
        AND ($5 = '' OR i.invoice_number ILIKE '%' || $5 || '%' OR p.full_name ILIKE '%' || $5 || '%' OR ii.description ILIKE '%' || $5 || '%')
      ORDER BY i.created_at DESC, ii.id DESC LIMIT 300`,
    [branchOf(user), pending, all, invoiceId, q]);
  return rows.map((r) => ({
    itemId: r.id, invoiceId: r.invoice_id, invoiceNumber: r.invoice_number, status: r.status, date: r.created_at,
    patientName: r.patient_name, description: r.description, quantity: r.quantity, lineTotal: r.line_total,
    needsProvider: r.needs_provider, providerId: r.provider_id, providerName: r.provider_name, cost: r.external_cost,
    doctorWaived: r.doctor_waived, doctorName: r.doctor_name, doctorShare: r.share_amount,
    shareType: r.share_type, shareValue: r.share_value, options: r.options || []
  }));
}

async function lockItem(client, itemId, user) {
  const { rows: [item] } = await client.query(
    `SELECT ii.*, i.status AS invoice_status FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
      WHERE ii.id = $1 AND i.branch_id = $2 FOR UPDATE OF ii, i`, [itemId, branchOf(user)]);
  if (!item) throw new AppError(ErrorCodes.NOT_FOUND, 'بند الفاتورة غير موجود', 404);
  if (item.invoice_status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ملغاة', 409);
  return item;
}

async function resettle(client, invoiceId, user) {
  await doctorStatement.syncInvoiceLines(client, invoiceId, user);
  const { rows: [inv] } = await client.query('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
  await doctorStatement.releaseForInvoice(client, inv, user);
}

const listedCost = async (client, item, providerId) => {
  const { rows: [r] } = await client.query(
    'SELECT cost * $3::int AS total FROM service_costs WHERE service_id = $1 AND provider_id = $2',
    [item.service_id, providerId, item.quantity]);
  return r?.total ?? null;
};

/** The cashier (or the accounts desk) picks the provider from the service's list, at the listed cost. */
async function chooseProvider(itemId, { providerId }, user, { canChange }) {
  return withTransaction(async (client) => {
    const item = await lockItem(client, itemId, user);
    if (!item.needs_provider && !canChange) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'تم تحديد المورد، تغييره من الحسابات', 403);
    }
    const cost = await listedCost(client, item, providerId);
    if (cost == null) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المورد ليس ضمن موردي الخدمة', 400, { fields: ['providerId'] });
    await client.query(
      'UPDATE invoice_items SET provider_id = $2, external_cost = $3, needs_provider = false WHERE id = $1',
      [itemId, providerId, cost]);
    await audit.record(client, { user, action: 'invoice_item.provider', entity: 'invoice_item', entityId: itemId,
      before: { providerId: item.provider_id, cost: item.external_cost }, after: { providerId, cost } });
    await resettle(client, item.invoice_id, user);
    return { itemId, providerId, cost };
  }, user);
}

/** Accounts manager: provider, cost, doctor or share of this one line only. The price list is not touched. */
async function setItemTerms(itemId, { providerId, cost, shareType, shareValue, doctorEmployeeId, reason }, user) {
  if ((shareType == null) !== (shareValue == null)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حدد نوع النسبة وقيمتها معاً', 400, { fields: ['shareValue'] });
  }
  if (shareType === 'percent' && Number(shareValue) > 100) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'النسبة لا تزيد عن 100', 400, { fields: ['shareValue'] });
  }
  return withTransaction(async (client) => {
    const item = await lockItem(client, itemId, user);
    if (item.doctor_waived && shareType) {
      throw new AppError(ErrorCodes.CONFLICT, 'الطبيب متنازل عن نصيبه في هذا البند', 409);
    }
    const nextProvider = providerId ?? item.provider_id;
    let nextCost = cost ?? item.external_cost;
    if (cost == null && providerId && providerId !== item.provider_id) nextCost = await listedCost(client, item, providerId);
    if (item.needs_provider && (!nextProvider || nextCost == null)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حدد المورد وتكلفته أولاً', 400, { fields: ['providerId'] });
    }
    if (nextCost != null && !nextProvider) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حدد المورد صاحب التكلفة', 400, { fields: ['providerId'] });
    }
    await client.query(
      `UPDATE invoice_items SET provider_id = $2, external_cost = $3, needs_provider = false,
         share_override_type = COALESCE($4, share_override_type), share_override_value = COALESCE($5, share_override_value),
         doctor_employee_id = COALESCE($6, doctor_employee_id) WHERE id = $1`,
      [itemId, nextProvider, nextCost, shareType ?? null, shareValue ?? null, doctorEmployeeId ?? null]);
    await audit.record(client, { user, action: 'invoice_item.terms', entity: 'invoice_item', entityId: itemId,
      before: { providerId: item.provider_id, cost: item.external_cost, shareType: item.share_override_type, shareValue: item.share_override_value },
      after: { providerId: nextProvider, cost: nextCost, shareType, shareValue, doctorEmployeeId, reason } });
    await resettle(client, item.invoice_id, user);
    return { itemId };
  }, user);
}

/** Each provider: cost due from collected invoices, paid through the treasury, and what remains. */
async function listProviders(user) {
  const { rows } = await getPool().query(
    `SELECT p.id, p.name,
            COALESCE((SELECT SUM(ii.cost_released) FROM invoice_items ii WHERE ii.provider_id = p.id), 0) AS due,
            COALESCE((SELECT SUM(e.amount) FROM cash_expense_requests e WHERE e.provider_id = p.id AND e.status = 'approved'), 0) AS paid
       FROM service_providers p WHERE p.branch_id = $1 ORDER BY p.name`, [branchOf(user)]);
  return rows.map((r) => ({ id: r.id, name: r.name, due: r.due, paid: r.paid, remaining: (Number(r.due) - Number(r.paid)).toFixed(2) }));
}

async function providerStatement(providerId, user) {
  const provider = (await listProviders(user)).find((p) => p.id === providerId);
  if (!provider) throw new AppError(ErrorCodes.NOT_FOUND, 'المورد غير موجود', 404);
  const { rows } = await getPool().query(
    `SELECT i.created_at AS date, i.invoice_number AS reference, ii.description, p.full_name AS party,
            ii.external_cost AS cost, ii.cost_released AS due, NULL::numeric AS paid
       FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id JOIN patients p ON p.id = i.patient_id
      WHERE ii.provider_id = $1 AND i.status IN ('approved', 'partial', 'paid')
     UNION ALL
     SELECT e.decided_at, e.request_number, e.reason, NULL, NULL, NULL, e.amount
       FROM cash_expense_requests e WHERE e.provider_id = $1 AND e.status = 'approved'
     ORDER BY date`, [providerId]);
  return { provider, movements: rows };
}

module.exports = { listCosts, saveServiceProviders, listItems, chooseProvider, setItemTerms, listProviders, providerStatement };
