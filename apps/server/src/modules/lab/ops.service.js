/**
 * Lab operations: turnaround/overdue tracking, tube labels, secure result links,
 * and reagent consumption per test. Nothing here edits or deletes a result.
 */
const crypto = require('crypto');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const stock = require('../inventory/stock');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'المعمل يحتاج قاعدة بيانات', 503);
}

// ---------- Turnaround time ----------
// The order is due when its slowest test (by catalogue TAT) has passed its limit since the sample was received.
function dueMinutes(items, tatByName) {
  const mins = (items || []).map((i) => tatByName.get(i?.name)).filter((m) => Number.isFinite(m));
  return mins.length ? Math.max(...mins) : null;
}

function overdueOf(samples, tatByName, now = Date.now()) {
  return samples.map((s) => {
    const due = dueMinutes(s.items, tatByName);
    if (due == null) return null;
    const elapsed = Math.floor((now - new Date(s.received_at).getTime()) / 60000);
    return elapsed > due ? { ...s, tatMinutes: due, elapsedMinutes: elapsed, lateMinutes: elapsed - due } : null;
  }).filter(Boolean);
}

async function listOverdue(user) {
  requireDb();
  const { rows: samples } = await getPool().query(
    `SELECT s.id, s.order_id, s.barcode, s.received_at, o.items, p.full_name AS patient_name, p.mrn
       FROM lab_samples s
       JOIN clinical_orders o ON o.id = s.order_id
       JOIN patients p ON p.id = s.patient_id
      WHERE s.branch_id = $1 AND s.status IN ('received','processing')`, [branchOf(user)]);
  const { rows: tests } = await getPool().query('SELECT name, tat_minutes FROM lab_tests WHERE active AND tat_minutes IS NOT NULL');
  const tatByName = new Map(tests.map((t) => [t.name, t.tat_minutes]));
  return overdueOf(samples, tatByName)
    .sort((a, b) => b.lateMinutes - a.lateMinutes)
    .map((s) => ({
      sampleId: s.id, orderId: s.order_id, barcode: s.barcode, patientName: s.patient_name, mrn: s.mrn,
      receivedAt: s.received_at, tatMinutes: s.tatMinutes, elapsedMinutes: s.elapsedMinutes, lateMinutes: s.lateMinutes
    }));
}

// ---------- Tube label ----------
async function sampleLabel(sampleId, user) {
  requireDb();
  const { rows: [s] } = await getPool().query(
    `SELECT s.id, s.barcode, s.sample_type, s.received_at, p.id AS patient_id, p.full_name, p.mrn, o.items
       FROM lab_samples s JOIN patients p ON p.id = s.patient_id JOIN clinical_orders o ON o.id = s.order_id
      WHERE s.id = $1 AND s.branch_id = $2`, [sampleId, branchOf(user)]);
  if (!s) throw new AppError(ErrorCodes.NOT_FOUND, 'العينة غير موجودة', 404);
  await audit.recordAccess(user, [s.patient_id], 'lab.sample.label');
  return {
    sampleId: s.id, barcode: s.barcode, sampleType: s.sample_type, receivedAt: s.received_at,
    patientName: s.full_name, mrn: s.mrn, tests: (s.items || []).map((i) => i.name).filter(Boolean)
  };
}

// ---------- Secure result links ----------
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

async function latestOfOrder(client, orderId) {
  const { rows: [r] } = await client.query(
    `SELECT r.*, p.full_name AS patient_name, p.mrn, uv.full_name AS verified_by_name
       FROM lab_results r JOIN patients p ON p.id = r.patient_id LEFT JOIN users uv ON uv.id = r.verified_by
      WHERE r.order_id = $1 ORDER BY r.version DESC LIMIT 1`, [orderId]);
  return r;
}

async function createReportLink(resultId, days, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: [res] } = await client.query(
      'SELECT id, order_id, patient_id FROM lab_results WHERE id = $1 AND branch_id = $2', [resultId, branchOf(user)]);
    if (!res) throw new AppError(ErrorCodes.NOT_FOUND, 'النتيجة غير موجودة', 404);
    const latest = await latestOfOrder(client, res.order_id);
    if (latest.status !== 'verified') {
      throw new AppError(ErrorCodes.CONFLICT, 'لا يُرسل رابط إلا لنتيجة معتمدة', 409, { status: latest.status });
    }
    const token = crypto.randomBytes(24).toString('base64url');
    const { rows: [l] } = await client.query(
      `INSERT INTO lab_report_links (token_hash, order_id, patient_id, created_by, expires_at, branch_id)
       VALUES ($1,$2,$3,$4, NOW() + ($5 || ' days')::interval, $6) RETURNING id, expires_at`,
      [hashToken(token), res.order_id, res.patient_id, userId(user), String(days), branchOf(user)]);
    await audit.record(client, {
      user, action: 'lab.report_link.create', entity: 'lab_result', entityId: resultId,
      after: { linkId: l.id, expiresAt: l.expires_at }
    });
    return { linkId: l.id, token, path: `/screens/lab-verify/?t=${token}`, expiresAt: l.expires_at };
  }, user);
}

async function revokeOrderLinks(orderId, user) {
  requireDb();
  const { rowCount } = await getPool().query(
    'UPDATE lab_report_links SET revoked_at = NOW() WHERE order_id = $1 AND branch_id = $2 AND revoked_at IS NULL',
    [orderId, branchOf(user)]);
  await audit.record(getPool(), { user, action: 'lab.report_link.revoke', entity: 'clinical_order', entityId: orderId, after: { revoked: rowCount } });
  return { revoked: rowCount };
}

// Public: the token is the credential. Always the latest version; a pending correction hides results.
async function verifyByToken(token) {
  requireDb();
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(String(token || ''))) throw new AppError(ErrorCodes.NOT_FOUND, 'الرابط غير صالح', 404);
  const { rows: [l] } = await getPool().query('SELECT * FROM lab_report_links WHERE token_hash = $1', [hashToken(token)]);
  if (!l || l.revoked_at || new Date(l.expires_at) < new Date()) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الرابط غير صالح أو منتهي', 404);
  }
  const r = await latestOfOrder(getPool(), l.order_id);
  logger.info('Lab report link opened', { linkId: l.id, orderId: l.order_id });
  if (!r || r.status !== 'verified') {
    return { status: 'pending', message: 'النتيجة قيد المراجعة ولا يمكن عرضها الآن' };
  }
  return {
    status: 'verified', version: r.version,
    patient: { name: r.patient_name, mrn: r.mrn },
    tests: r.tests, verifiedBy: r.verified_by_name, verifiedAt: r.verified_at, expiresAt: l.expires_at
  };
}

// ---------- Reagent consumption ----------
async function listConsumableItems(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT id, sku, name, unit, quantity FROM inventory_items
      WHERE branch_id = $1 AND is_active AND category IN ('consumable','supply','general') ORDER BY name`, [branchOf(user)]);
  return rows.map((r) => ({ id: Number(r.id), sku: r.sku, name: r.name, unit: r.unit, quantity: Number(r.quantity) }));
}

async function getConsumables(testId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT c.inventory_item_id, c.quantity, i.sku, i.name, i.unit
       FROM lab_test_consumables c JOIN inventory_items i ON i.id = c.inventory_item_id
      WHERE c.test_id = $1 AND i.branch_id = $2 ORDER BY i.name`, [testId, branchOf(user)]);
  return rows.map((r) => ({ itemId: Number(r.inventory_item_id), sku: r.sku, name: r.name, unit: r.unit, quantity: Number(r.quantity) }));
}

async function setConsumables(testId, items, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: [t] } = await client.query('SELECT id FROM lab_tests WHERE id = $1', [testId]);
    if (!t) throw new AppError(ErrorCodes.NOT_FOUND, 'التحليل غير موجود', 404);
    const ids = [...new Set(items.map((i) => i.itemId))];
    if (ids.length !== items.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'صنف مكرر', 400, { fields: ['items'] });
    if (ids.length) {
      const { rows: found } = await client.query(
        'SELECT id FROM inventory_items WHERE id = ANY($1) AND branch_id = $2 AND is_active', [ids, branchOf(user)]);
      if (found.length !== ids.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'صنف غير موجود في المخزن', 400, { fields: ['items'] });
    }
    await client.query('DELETE FROM lab_test_consumables WHERE test_id = $1', [testId]);
    for (const i of items) {
      await client.query('INSERT INTO lab_test_consumables (test_id, inventory_item_id, quantity) VALUES ($1,$2,$3)', [testId, i.itemId, i.quantity]);
    }
    await audit.record(client, { user, action: 'lab.consumables_save', entity: 'lab_test', entityId: testId, after: { items } });
    return items;
  }, user);
}

// Reagents used by catalogue tests that are at their minimum or have a lot expiring soon.
async function consumableAlerts(user, withinDays = 60) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT i.name, i.sku, i.unit, i.quantity, i.min_stock, to_char(MIN(l.expiry_date::date), 'YYYY-MM-DD') AS expiry
       FROM inventory_items i
       LEFT JOIN inventory_lots l ON l.item_id = i.id AND l.quantity > 0
            AND l.expiry_date IS NOT NULL AND l.expiry_date::date <= CURRENT_DATE + $2::int
      WHERE i.branch_id = $1 AND i.is_active AND i.id IN (SELECT inventory_item_id FROM lab_test_consumables)
      GROUP BY i.id
     HAVING i.quantity <= i.min_stock OR MIN(l.expiry_date::date) IS NOT NULL
      ORDER BY i.name`, [branchOf(user), withinDays]);
  return rows.map((r) => ({
    name: r.name, sku: r.sku, unit: r.unit, quantity: Number(r.quantity),
    low: Number(r.quantity) <= Number(r.min_stock), expiry: r.expiry
  }));
}

/**
 * Called inside the result transaction. Draws each entered test's reagents once (first version only).
 * Never blocks the result: a shortage is recorded in the audit log and the lab is told which item ran short.
 */
async function consumeForResult(client, { resultId, version, tests, branchId, user }) {
  if (version !== 1) return { shortages: [], low: [] };
  const testIds = [...new Set(tests.map((t) => Number(/^T(\d+)$/.exec(t.code || '')?.[1])).filter(Boolean))];
  if (!testIds.length) return { shortages: [], low: [] };
  const { rows: needs } = await client.query(
    `SELECT inventory_item_id AS item_id, SUM(quantity) AS qty FROM lab_test_consumables
      WHERE test_id = ANY($1) GROUP BY inventory_item_id ORDER BY inventory_item_id`, [testIds]);
  const shortages = [];
  const low = [];
  for (const n of needs) {
    const { rows: [item] } = await client.query(
      'SELECT * FROM inventory_items WHERE id = $1 AND branch_id = $2 AND is_active FOR UPDATE', [n.item_id, branchId]);
    if (!item) continue;
    const qty = Number(n.qty);
    if (Number(item.quantity) < qty) {
      shortages.push({ sku: item.sku, name: item.name, needed: qty, available: Number(item.quantity) });
      continue;
    }
    // Reagents come out of their lots, earliest expiry first and never expired ones, and their cost
    // is booked as consumed supplies (F-INV-04). takeFromLots only reads before it refuses, so a
    // refusal leaves the transaction usable and is recorded as a shortage.
    let out;
    try {
      out = await stock.takeFromLots(client, { item, quantity: qty, allowUnlotted: true });
    } catch (err) {
      if (!(err instanceof AppError) || err.statusCode !== 409) throw err;
      shortages.push({ sku: item.sku, name: item.name, needed: qty, available: Math.max(0, Math.round((qty - Number(err.details?.missing || 0)) * 1000) / 1000) });
      continue;
    }
    const balance = Number(out.balanceAfter);
    const mv = await stock.recordMovement(client, {
      itemId: item.id, lotId: out.takes.length === 1 ? out.takes[0].lotId : null, type: 'out', quantity: qty,
      balanceAfter: balance, reason: 'استهلاك معمل', referenceType: 'lab_result', referenceId: resultId,
      branchId, userId: userId(user)
    });
    await stock.postStock(client, {
      amount: out.value, debit: stock.StockAccounts.SUPPLIES_CONSUMED, credit: stock.StockAccounts.INVENTORY,
      description: `استهلاك معمل ${item.name}`, branchId, userId: userId(user), referenceType: 'stock_issue', referenceId: mv.id
    });
    if (balance <= Number(item.min_stock)) low.push({ sku: item.sku, name: item.name, quantity: balance, minStock: Number(item.min_stock) });
  }
  if (shortages.length) {
    await audit.record(client, { user, action: 'lab.consumable.shortage', entity: 'lab_result', entityId: resultId, after: { shortages } });
  }
  await client.query('UPDATE lab_results SET consumed_at = NOW() WHERE id = $1', [resultId]);
  return { shortages, low };
}

function publishLow(low) {
  for (const l of low) eventBus.publish(DomainEvents.STOCK_LOW, l);
}

module.exports = {
  listOverdue, overdueOf, dueMinutes, sampleLabel, createReportLink, revokeOrderLinks, verifyByToken,
  listConsumableItems, consumableAlerts, getConsumables, setConsumables, consumeForResult, publishLow
};
