/**
 * Pharmacy Service — Phase 8.
 * Rules from the plan:
 * - Dispensing takes stock FEFO inside the same transaction as the dispense record
 * - Allergy and drug-interaction checks run before stock moves; a major warning blocks the dispense
 *   unless the pharmacist records an override reason (kept permanently with the dispense)
 * - Dispense records are append-only
 * - A FHIR MedicationDispense view is available for external systems
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
const inventory = require('../inventory/inventory.service');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const INTERACTION_WINDOW_DAYS = 30;

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الصيدلية تحتاج قاعدة بيانات', 503);
}

const norm = (s) => String(s || '').trim().toLowerCase();
const pairOf = (a, b) => (norm(a) < norm(b) ? [norm(a), norm(b)] : [norm(b), norm(a)]);

const rowToInteraction = (r) => ({
  id: r.id, genericA: r.generic_a, genericB: r.generic_b, severity: r.severity, note: r.note, createdAt: r.created_at
});

const rowToDispense = (r) => ({
  id: r.id, patientId: r.patient_id, visitId: r.visit_id, itemId: r.item_id,
  itemName: r.item_name, genericName: r.generic_name, unit: r.unit,
  quantity: r.quantity, batches: r.batches, warnings: r.warnings, overrideReason: r.override_reason,
  prescribedBy: r.prescribed_by, dispensedBy: r.dispensed_by, dispensedAt: r.dispensed_at, branchId: r.branch_id
});

const DISPENSE_SELECT = `
  SELECT d.*, i.name AS item_name, i.generic_name, i.unit
    FROM pharmacy_dispenses d JOIN inventory_items i ON i.id = d.item_id`;

async function checkSafety(client, patient, item, user) {
  const warnings = [];
  const names = [norm(item.name), norm(item.generic_name)].filter(Boolean);

  for (const allergy of patient.allergies || []) {
    const a = norm(allergy);
    if (a && names.some((n) => n.includes(a) || a.includes(n))) {
      warnings.push({ type: 'allergy', severity: 'major', message: `المريض لديه حساسية: ${allergy}` });
    }
  }

  const generic = norm(item.generic_name);
  if (!generic) {
    warnings.push({ type: 'unchecked', severity: 'minor', message: 'الصنف بلا اسم علمي، لم يُفحص التداخل الدوائي' });
    return warnings;
  }
  const { rows: recent } = await client.query(
    `SELECT DISTINCT lower(i.generic_name) AS generic
       FROM pharmacy_dispenses d JOIN inventory_items i ON i.id = d.item_id
      WHERE d.patient_id = $1 AND i.generic_name IS NOT NULL
        AND d.dispensed_at > NOW() - make_interval(days => $2)`, [patient.id, INTERACTION_WINDOW_DAYS]);
  const pairs = recent.filter((r) => r.generic !== generic).map((r) => pairOf(generic, r.generic));
  if (pairs.length) {
    const { rows } = await client.query(
      `SELECT * FROM drug_interactions
        WHERE branch_id = $1 AND (generic_a, generic_b) IN (SELECT unnest($2::text[]), unnest($3::text[]))`,
      [branchOf(user), pairs.map((p) => p[0]), pairs.map((p) => p[1])]);
    for (const r of rows) {
      warnings.push({
        type: 'interaction', severity: r.severity, interactionId: r.id,
        message: `تداخل دوائي (${r.generic_a} + ${r.generic_b})${r.note ? `: ${r.note}` : ''}`
      });
    }
  }
  return warnings;
}

async function dispense(data, user) {
  requireDb();
  const { patientId, visitId = null, itemId, quantity, overrideReason = null, prescribedBy = null } = data;

  const result = await withTransaction(async (client) => {
    const { rows: [patient] } = await client.query(
      'SELECT id, branch_id, allergies FROM patients WHERE id = $1 AND is_active = true', [patientId]);
    if (!patient || patient.branch_id !== branchOf(user)) {
      throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    }
    const item = await inventory.lockItem(client, itemId, user);
    if (!item.active) throw new AppError(ErrorCodes.CONFLICT, 'الصنف موقوف', 409);
    if (item.category !== 'drug') {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الصنف ليس دواءً', 400, { fields: ['itemId'] });
    }

    const warnings = await checkSafety(client, patient, item, user);
    const blocking = warnings.filter((w) => w.severity === 'major');
    if (blocking.length && !overrideReason) {
      throw new AppError(ErrorCodes.CONFLICT, 'تحذير دوائي: يلزم سبب للتجاوز أو إلغاء الصرف', 409, { warnings });
    }

    const { rows: [{ id }] } = await client.query(
      "SELECT nextval(pg_get_serial_sequence('pharmacy_dispenses', 'id')) AS id");
    const stock = await inventory.consume(client, user, item, quantity, 'dispense', {
      reason: 'صرف دواء', refType: 'pharmacy_dispense', refId: Number(id)
    });
    const { rows: [row] } = await client.query(
      `INSERT INTO pharmacy_dispenses (id, patient_id, visit_id, item_id, quantity, batches, warnings,
         override_reason, prescribed_by, dispensed_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [id, patientId, visitId, itemId, quantity, JSON.stringify(stock.allocations), JSON.stringify(warnings),
        blocking.length ? overrideReason : null, prescribedBy, userId(user), branchOf(user)]);
    await audit.record(client, {
      user, action: blocking.length ? 'pharmacy.dispense_override' : 'pharmacy.dispense',
      entity: 'pharmacy_dispense', entityId: row.id,
      after: { patientId, itemId, quantity, warnings, overrideReason: blocking.length ? overrideReason : null }
    });
    await outbox.enqueue(client, DomainEvents.PHARMACY_DISPENSED, {
      dispenseId: row.id, patientId, itemId, quantity, balance: stock.balance
    });
    return { ...rowToDispense({ ...row, item_name: item.name, generic_name: item.generic_name, unit: item.unit }), balance: stock.balance };
  }, user);

  await audit.recordAccess(user, [patientId], 'pharmacy.dispense').catch(() => {});
  return result;
}

async function getDispense(id, user) {
  requireDb();
  const { rows } = await getPool().query(`${DISPENSE_SELECT} WHERE d.id = $1 AND d.branch_id = $2`, [id, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'سجل الصرف غير موجود', 404);
  await audit.recordAccess(user, [rows[0].patient_id], 'pharmacy.dispense.view').catch(() => {});
  return rowToDispense(rows[0]);
}

async function listPatientDispenses(patientId, limit, user) {
  requireDb();
  const { rows } = await getPool().query(
    `${DISPENSE_SELECT} WHERE d.patient_id = $1 AND d.branch_id = $2 ORDER BY d.id DESC LIMIT $3`,
    [patientId, branchOf(user), Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200)]);
  await audit.recordAccess(user, [patientId], 'pharmacy.dispense.list').catch(() => {});
  return rows.map(rowToDispense);
}

/** HL7 FHIR R4 MedicationDispense for external pharmacy/EHR systems. */
async function getFhirDispense(id, user) {
  const d = await getDispense(id, user);
  return {
    resourceType: 'MedicationDispense',
    id: String(d.id),
    status: 'completed',
    medicationCodeableConcept: { text: d.genericName ? `${d.itemName} (${d.genericName})` : d.itemName },
    subject: { reference: `Patient/${d.patientId}` },
    ...(d.visitId && { context: { reference: `Encounter/${d.visitId}` } }),
    quantity: { value: Number(d.quantity), unit: d.unit },
    whenHandedOver: new Date(d.dispensedAt).toISOString(),
    ...(d.dispensedBy && { performer: [{ actor: { reference: `Practitioner/${d.dispensedBy}` } }] })
  };
}

async function listInteractions(user) {
  requireDb();
  const { rows } = await getPool().query(
    'SELECT * FROM drug_interactions WHERE branch_id = $1 ORDER BY generic_a, generic_b', [branchOf(user)]);
  return rows.map(rowToInteraction);
}

async function upsertInteraction(data, user) {
  requireDb();
  const [a, b] = pairOf(data.genericA, data.genericB);
  if (a === b) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الدواءان متطابقان', 400);
  return withTransaction(async (client) => {
    const { rows: [row] } = await client.query(
      `INSERT INTO drug_interactions (generic_a, generic_b, severity, note, created_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (generic_a, generic_b, branch_id)
       DO UPDATE SET severity = EXCLUDED.severity, note = EXCLUDED.note
       RETURNING *`,
      [a, b, data.severity, data.note || null, userId(user), branchOf(user)]);
    await audit.record(client, {
      user, action: 'pharmacy.interaction_set', entity: 'drug_interaction', entityId: row.id, after: rowToInteraction(row)
    });
    return rowToInteraction(row);
  }, user);
}

async function removeInteraction(id, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: [row] } = await client.query(
      'DELETE FROM drug_interactions WHERE id = $1 AND branch_id = $2 RETURNING *', [id, branchOf(user)]);
    if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'التداخل غير موجود', 404);
    await audit.record(client, {
      user, action: 'pharmacy.interaction_remove', entity: 'drug_interaction', entityId: id, before: rowToInteraction(row)
    });
    return { removed: true };
  }, user);
}

module.exports = {
  dispense, getDispense, listPatientDispenses, getFhirDispense,
  listInteractions, upsertInteraction, removeInteraction
};
