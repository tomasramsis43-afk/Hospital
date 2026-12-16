/**
 * EMR Service — Phase 3, persisted.
 * Rules from the plan:
 * - Templates per specialty, ICD-10-ready diagnosis codes
 * - Allergies always visible on the encounter screen
 * - Orders are linked to visit/patient and follow a status workflow
 * - No hard delete of clinical notes: `is_active` only, every change audited
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { hasPermission } = require('../../../../../packages/shared/roles');
const outbox = require('../../jobs/outbox-relay');

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'ملف المريض الطبي يحتاج قاعدة بيانات', 503);
}

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);

function clinicalScope(alias, user, params, patientExpr = `${alias}.patient_id`) {
  const branchParam = params.push(branchOf(user));
  const roles = user?.roles || [];
  if (roles.includes('super_admin') || roles.includes('medical_director')) {
    return `EXISTS (SELECT 1 FROM patients scope_branch_patient WHERE scope_branch_patient.id = ${patientExpr} AND scope_branch_patient.branch_id = $${branchParam})`;
  }
  if (alias === 'o' && roles.includes('lab_tech')) {
    return `o.order_type = 'lab' AND o.branch_id = $${branchParam}`;
  }
  if (alias === 'o' && roles.includes('radiology_tech')) {
    return `o.order_type = 'radiology' AND o.branch_id = $${branchParam}`;
  }
  const idParam = params.push(userId(user));
  const carePredicate = roles.includes('doctor')
    ? `(EXISTS (SELECT 1 FROM visits scope_v WHERE scope_v.patient_id = ${patientExpr} AND scope_v.branch_id = $${branchParam} AND (scope_v.doctor_id = $${idParam} OR scope_v.doctor_employee_id IN (SELECT le.id FROM employees le WHERE le.user_id = $${idParam})))
        OR EXISTS (SELECT 1 FROM referrals scope_r WHERE scope_r.patient_id = ${patientExpr} AND scope_r.branch_id = $${branchParam} AND scope_r.to_doctor_id = $${idParam} AND scope_r.status IN ('pending', 'accepted'))
        OR EXISTS (SELECT 1 FROM er_tickets scope_t WHERE scope_t.patient_id = ${patientExpr} AND scope_t.branch_id = $${branchParam}
                     AND scope_t.status NOT IN ('discharged', 'admitted', 'left')
                     AND (scope_t.doctor_id = $${idParam} OR scope_t.doctor_employee_id IN (SELECT le.id FROM employees le WHERE le.user_id = $${idParam})
                          OR EXISTS (SELECT 1 FROM er_ticket_doctors scope_td WHERE scope_td.ticket_id = scope_t.id AND scope_td.removed_at IS NULL
                                       AND (scope_td.doctor_user_id = $${idParam} OR scope_td.doctor_employee_id IN (SELECT le.id FROM employees le WHERE le.user_id = $${idParam}))))))`
    : roles.includes('nurse')
      ? `EXISTS (SELECT 1 FROM admissions scope_a WHERE scope_a.patient_id = ${patientExpr} AND scope_a.branch_id = $${branchParam} AND scope_a.status = 'active')`
      : 'FALSE';
  return `(${carePredicate} OR EXISTS (
    SELECT 1 FROM break_glass_events scope_bg
     WHERE scope_bg.user_id = $${idParam} AND scope_bg.patient_id = ${patientExpr}
       AND scope_bg.branch_id = $${branchParam} AND scope_bg.ended_at IS NULL
       AND scope_bg.started_at >= NOW() - INTERVAL '1 hour'
  ))`;
}

async function hasClinicalAccess(client, patientId, user) {
  const params = [];
  const scope = clinicalScope('scope_patient', user, params, 'scope_patient.id');
  const result = await client.query(`SELECT 1 FROM patients scope_patient WHERE scope_patient.id = $${params.push(patientId)} AND ${scope}`, params);
  return Boolean(result.rows[0]);
}

async function ensureClinicalAccess(client, patientId, user) {
  if (!(await hasClinicalAccess(client, patientId, user))) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'لا يوجد تكليف علاجي يسمح بالوصول إلى هذا الملف', 403);
  }
}

/**
 * Results and reports are clinical data, read under the same care relationship as notes: the department
 * that produces them (deptPermission, e.g. lab:result) reads them for its work; anyone else needs a care
 * relationship with the patient (or break-glass), as clinicalScope defines it.
 */
async function ensureResultAccess(client, patientId, user, deptPermission) {
  const mine = user?.roles || [];
  if (deptPermission && (hasPermission(mine, deptPermission) || (user?.tempPermissions || []).includes(deptPermission))) return;
  await ensureClinicalAccess(client, patientId, user);
}

const rowToNote = (r) => ({
  id: r.id,
  visitId: r.visit_id,
  patientId: r.patient_id,
  chiefComplaint: r.chief_complaint,
  history: r.history,
  examination: r.examination,
  diagnosis: r.diagnosis || [],
  plan: r.plan,
  specialty: r.specialty,
  doctorId: r.doctor_id,
  doctorName: r.doctor_name || null,
  createdAt: r.created_at,
  isActive: r.is_active
});

const rowToOrder = (r) => ({
  id: r.id,
  visitId: r.visit_id,
  patientId: r.patient_id,
  orderType: r.order_type,
  items: r.items || [],
  priority: r.priority,
  status: r.status,
  notes: r.notes,
  // Sent by reception before payment: its invoice waits for the department to send it to the treasury
  heldInvoiceNumber: r.held_invoice_number || null,
  orderedBy: r.ordered_by,
  orderedByName: r.ordered_by_name || null,
  orderedAt: r.ordered_at,
  patientName: r.patient_name,
  mrn: r.mrn,
  visitNumber: r.visit_number
});

async function loadVisit(client, visitId, user, forUpdate = false) {
  const { rows } = await client.query(
    `SELECT id, patient_id, branch_id, status FROM visits WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
    [visitId]);
  const visit = rows[0];
  if (!visit || visit.branch_id !== branchOf(user)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
  }
  return visit;
}

/**
 * Create a clinical note. Notes are appended; an existing note is never overwritten.
 */
async function createNote(data, user) {
  requireDb();
  const {
    visitId, chiefComplaint = '', history = '', examination = '',
    diagnosis = [], plan = '', specialty = 'عام'
  } = data;
  if (!visitId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الزيارة مطلوبة', 400);

  const note = await withTransaction(async (client) => {
    const visit = await loadVisit(client, visitId, user, true);
    await ensureClinicalAccess(client, visit.patient_id, user);
    const { rows } = await client.query(
      `INSERT INTO emr_notes (visit_id, patient_id, chief_complaint, history, examination,
         diagnosis, plan, specialty, doctor_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [visit.id, visit.patient_id, chiefComplaint, history, examination,
        diagnosis, plan, specialty, userId(user)]);
    await audit.record(client, {
      user, action: 'emr.note.create', entity: 'emr_note', entityId: rows[0].id,
      after: { visitId: visit.id, patientId: visit.patient_id, specialty }
    });
    await outbox.enqueue(client, DomainEvents.EMR_NOTE_CREATED, {
      noteId: rows[0].id, visitId: visit.id, patientId: visit.patient_id
    });
    return rowToNote({ ...rows[0], doctor_name: user?.fullName || user?.username });
  }, user);
  outbox.notify();
  logger.info('EMR note created', { noteId: note.id, visitId, specialty });
  return note;
}

/**
 * A lab or radiology order on a visit that belongs to an open ER ticket or a current admission is
 * not paid at reception: each item becomes a charge on that account (settled at the ER batch or the
 * discharge invoice) and the order opens ready for the department. Every item must be a catalog
 * service (resolved by code in resolveCatalogItems); otherwise nothing changes and the order waits
 * for payment as before.
 * Returns 'er' | 'admission' when charged, null otherwise.
 */
async function chargeToEncounter(client, order, visit, items, user) {
  if (!['lab', 'radiology'].includes(order.order_type)) return null;
  const { rows: [er] } = await client.query(
    `SELECT id FROM er_tickets WHERE visit_id = $1 AND status NOT IN ('discharged', 'admitted', 'left')
      ORDER BY id DESC LIMIT 1`, [visit.id]);
  const { rows: [adm] } = er ? { rows: [] } : await client.query(
    `SELECT id FROM admissions WHERE visit_id = $1 AND discharged_at IS NULL AND final_invoice_id IS NULL
      ORDER BY id DESC LIMIT 1`, [visit.id]);
  if (!er && !adm) return null;
  if (items.some((i) => !(Number(i.serviceId) > 0))) return null;
  // The ordering doctor gave the service and earns its share.
  const isDoctor = (user?.roles || []).includes('doctor');
  for (const item of items) {
    await client.query(
      `INSERT INTO encounter_charges (branch_id, patient_id, er_ticket_id, admission_id, service_id, quantity,
         charge_type, note, created_by, doctor_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [visit.branch_id || branchOf(user), visit.patient_id, er ? er.id : null, adm ? adm.id : null,
        Number(item.serviceId), Number(item.quantity) > 0 ? Number(item.quantity) : 1,
        order.order_type, `order:${order.id}`, userId(user), isDoctor ? userId(user) : null]);
  }
  await client.query("UPDATE clinical_orders SET status = 'paid' WHERE id = $1", [order.id]);
  return er ? 'er' : 'admission';
}

/**
 * Ties each requested item to the service catalogue, so the order carries the service it is billed
 * as: by code (what the doctor's picker sends), or for an older client that sends a name only, by an
 * exact name that fits a single active service of that kind. An item that matches nothing is kept as
 * typed (it is ordered but cannot be charged or matched to a payment). A code of a service of another
 * kind is refused, so a lab request never bills an X-ray.
 */
async function resolveCatalogItems(client, items, orderType, branchId) {
  const norm = (v) => String(v || '').trim().toLowerCase();
  const codes = items.map((i) => norm(i.code)).filter(Boolean);
  const { rows: services } = await client.query(
    `SELECT DISTINCT ON (lower(trim(code))) id, code, name_ar, name_en, category
       FROM services WHERE branch_id = $1 AND is_active AND (category = $2 OR lower(trim(code)) = ANY($3::text[]))
      ORDER BY lower(trim(code)), effective_from DESC NULLS LAST, id DESC`, [branchId, orderType, codes]);
  const byCode = new Map(services.map((s) => [norm(s.code), s]));
  return items.map((item) => {
    const code = norm(item.code);
    let svc = code ? byCode.get(code) : null;
    if (svc && svc.category !== orderType) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, `الخدمة «${svc.name_ar}» ليست من نوع هذا الطلب`, 400, { fields: ['items'] });
    }
    if (!svc && !code && norm(item.name)) {
      const hits = services.filter((s) => s.category === orderType
        && (norm(s.name_ar) === norm(item.name) || norm(s.name_en) === norm(item.name)));
      if (hits.length === 1) svc = hits[0];
    }
    if (!svc) return item;
    return { ...item, code: svc.code, name: String(item.name || '').trim() || svc.name_ar, serviceId: svc.id };
  });
}

/**
 * Create a clinical order (lab / radiology / procedure).
 */
async function createOrder(data, user) {
  requireDb();
  const { visitId, orderType, items = [], priority = 'normal', notes = '' } = data;
  if (!visitId || !orderType || !Array.isArray(items) || items.length === 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات الطلب غير مكتملة', 400, {
      fields: ['visitId', 'orderType', 'items']
    });
  }
  if (!['lab', 'radiology', 'procedure'].includes(orderType)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نوع الطلب غير معروف', 400, { fields: ['orderType'] });
  }

  const order = await withTransaction(async (client) => {
    const visit = await loadVisit(client, visitId, user, true);
    await ensureClinicalAccess(client, visit.patient_id, user);
    const lines = await resolveCatalogItems(client, items, orderType, visit.branch_id || branchOf(user));
    const { rows } = await client.query(
      `INSERT INTO clinical_orders (visit_id, patient_id, order_type, items, priority, notes, ordered_by, branch_id)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8) RETURNING *`,
      [visit.id, visit.patient_id, orderType, JSON.stringify(lines), priority, notes,
        userId(user), visit.branch_id || branchOf(user)]);
    // ER and inpatient requests go to the department straight away and are billed on the case account.
    const billed = await chargeToEncounter(client, rows[0], visit, lines, user);
    if (billed) rows[0].status = 'paid';
    await audit.record(client, {
      user, action: 'order.create', entity: 'clinical_order', entityId: rows[0].id,
      after: { visitId: visit.id, patientId: visit.patient_id, orderType, priority, items: lines, billedTo: billed }
    });
    await outbox.enqueue(client, DomainEvents.ORDER_CREATED, {
      orderId: rows[0].id, visitId: visit.id, patientId: visit.patient_id, orderType, priority
    });
    return rowToOrder({ ...rows[0], ordered_by_name: user?.fullName || user?.username });
  }, user);
  outbox.notify();
  logger.info('Clinical order created', { orderId: order.id, orderType, priority });
  return order;
}

/**
 * Longitudinal notes for one patient, newest first.
 */
async function getPatientNotes(patientId, limit = 20, user) {
  requireDb();
  const params = [patientId, Math.min(Number(limit) || 20, 100)];
  const scope = clinicalScope('n', user, params);
  const { rows } = await getPool().query(
    `SELECT n.*, u.full_name AS doctor_name
       FROM emr_notes n LEFT JOIN users u ON u.id = n.doctor_id
      WHERE n.patient_id = $1 AND n.is_active = true AND ${scope}
      ORDER BY n.created_at DESC LIMIT $2`, params);
  if (user) await audit.recordAccess(user, [patientId], 'emr.view');
  return rows.map(rowToNote);
}

/**
 * Notes written during one visit.
 */
async function getVisitNotes(visitId, user) {
  requireDb();
  const params = [visitId];
  const scope = clinicalScope('n', user, params);
  const { rows } = await getPool().query(
    `SELECT n.*, u.full_name AS doctor_name
       FROM emr_notes n LEFT JOIN users u ON u.id = n.doctor_id
      WHERE n.visit_id = $1 AND n.is_active = true AND ${scope}
      ORDER BY n.created_at ASC`, params);
  if (user && rows[0]) await audit.recordAccess(user, [rows[0].patient_id], 'emr.view');
  return rows.map(rowToNote);
}

/**
 * Orders for a visit.
 */
async function getVisitOrders(visitId, user) {
  requireDb();
  const params = [visitId];
  const scope = clinicalScope('o', user, params);
  const { rows } = await getPool().query(
    `SELECT o.*, u.full_name AS ordered_by_name
       FROM clinical_orders o LEFT JOIN users u ON u.id = o.ordered_by
      WHERE o.visit_id = $1 AND ${scope}
      ORDER BY o.ordered_at ASC`, params);
  if (user && rows[0]) await audit.recordAccess(user, [rows[0].patient_id], 'order.view');
  return rows.map(rowToOrder);
}

/**
 * Full encounter for the doctor screen: visit, patient (with allergies), notes and orders.
 */
async function getEncounter(visitId, user) {
  requireDb();
  const pool = getPool();
  const params = [visitId];
  const scope = clinicalScope('v', user, params);
  const { rows } = await pool.query(
    `SELECT v.id, v.visit_number, v.patient_id, v.specialty, v.status, v.queue_status,
            v.opened_at, v.branch_id,
            p.mrn, p.full_name, p.phone, p.date_of_birth, p.gender, p.blood_type, p.allergies,
            COALESCE(u.full_name, e.full_name) AS doctor_name
       FROM visits v
       JOIN patients p ON p.id = v.patient_id AND p.branch_id = v.branch_id
       LEFT JOIN users u ON u.id = v.doctor_id
       LEFT JOIN employees e ON e.id = v.doctor_employee_id
      WHERE v.id = $1 AND ${scope}`, params);
  const visit = rows[0];
  if (!visit || visit.branch_id !== branchOf(user)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
  }
  const [notes, orders] = await Promise.all([
    getVisitNotes(visitId, user),
    getVisitOrders(visitId, user)
  ]);
  return {
    visit: {
      id: visit.id, visitNumber: visit.visit_number, patientId: visit.patient_id,
      specialty: visit.specialty, status: visit.status, queueStatus: visit.queue_status,
      openedAt: visit.opened_at, doctorName: visit.doctor_name
    },
    patient: {
      id: visit.patient_id, mrn: visit.mrn, fullName: visit.full_name, phone: visit.phone,
      dateOfBirth: visit.date_of_birth, gender: visit.gender, bloodType: visit.blood_type,
      allergies: visit.allergies || []
    },
    notes,
    orders
  };
}

/**
 * Lab / radiology worklist: paid or in-progress orders for the branch.
 */
async function getWorklist(orderType, statuses, user) {
  requireDb();
  const allowed = (statuses && statuses.length ? statuses : ['paid', 'in_progress'])
    .filter((s) => ['pending', 'paid', 'in_progress', 'completed', 'cancelled'].includes(s));
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT o.*, u.full_name AS ordered_by_name, p.full_name AS patient_name, p.mrn, v.visit_number,
              (SELECT i.invoice_number FROM invoices i
                WHERE i.status = 'draft' AND (o.notes = 'auto from invoice:' || i.id::text OR o.invoice_id = i.id)) AS held_invoice_number
         FROM clinical_orders o
         JOIN patients p ON p.id = o.patient_id
         JOIN visits v ON v.id = o.visit_id
         LEFT JOIN users u ON u.id = o.ordered_by
        WHERE o.branch_id = $1 AND o.order_type = $2 AND o.status = ANY($3)
        ORDER BY CASE o.priority WHEN 'stat' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END,
                 o.ordered_at`, [branchOf(user), orderType, allowed]);
    return rows.map(rowToOrder);
  });
}


async function addAttachment(data, user) {
  requireDb();
  const {
    patientId, visitId = null, noteId = null,
    fileName, contentType = 'application/octet-stream',
    sizeBytes = 0, storageKey, description = null
  } = data;
  if (!patientId || !fileName || !storageKey) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المريض واسم الملف ومفتاح التخزين مطلوبة', 400);
  }
  return withTransaction(async (client) => {
    const branchId = branchOf(user);
    // another branch's patient looks like it does not exist (404) before the care-team check (403)
    const patient = await client.query(
      'SELECT id FROM patients WHERE id = $1 AND branch_id = $2 AND is_active = true',
      [patientId, branchId]);
    if (!patient.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    await ensureClinicalAccess(client, patientId, user);
    if (visitId) {
      const visit = await client.query(
        'SELECT id FROM visits WHERE id = $1 AND patient_id = $2 AND branch_id = $3',
        [visitId, patientId, branchId]);
      if (!visit.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
    }
    if (noteId) {
      const note = await client.query(
        `SELECT n.id FROM emr_notes n JOIN visits v ON v.id = n.visit_id
          WHERE n.id = $1 AND n.patient_id = $2 AND v.branch_id = $3 AND n.is_active = true`,
        [noteId, patientId, branchId]);
      if (!note.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الملاحظة الطبية غير موجودة', 404);
    }
    const { rows } = await client.query(
      `INSERT INTO emr_attachments
         (patient_id, visit_id, note_id, file_name, content_type, size_bytes, storage_key, description, uploaded_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [patientId, visitId, noteId, fileName, contentType, Number(sizeBytes) || 0, storageKey, description, user?.id ?? null, branchId]);
    const a = rows[0];
    await audit.record(client, { user, action: 'emr.attachment_add', entity: 'emr_attachment', entityId: a.id,
      after: { patientId, fileName } });
    return {
      id: a.id, patientId: a.patient_id, visitId: a.visit_id, noteId: a.note_id,
      fileName: a.file_name, contentType: a.content_type, sizeBytes: a.size_bytes,
      storageKey: a.storage_key, description: a.description, createdAt: a.created_at
    };
  }, user);
}

async function listAttachments(patientId, user) {
  requireDb();
  const params = [patientId];
  const scope = clinicalScope('a', user, params);
  const branchParam = params.push(branchOf(user));
  const { rows } = await getPool().query(
    `SELECT * FROM emr_attachments a WHERE a.patient_id = $1 AND a.branch_id = $${branchParam} AND ${scope} ORDER BY a.created_at DESC LIMIT 100`, params);
  if (user) await audit.recordAccess(user, [patientId], 'emr.attachments');
  return rows.map((a) => ({
    id: a.id, patientId: a.patient_id, visitId: a.visit_id, noteId: a.note_id,
    fileName: a.file_name, contentType: a.content_type, sizeBytes: a.size_bytes,
    storageKey: a.storage_key, description: a.description, createdAt: a.created_at
  }));
}

async function checkDrugInteractions(drugs = []) {
  requireDb();
  const names = [...new Set((drugs || []).map((d) => String(d).trim().toLowerCase()).filter(Boolean))];
  if (names.length < 2) return [];
  const { rows } = await getPool().query(
    `SELECT drug_a, drug_b, severity, description FROM drug_interactions
      WHERE active = true AND (
        (LOWER(drug_a) = ANY($1::text[]) AND LOWER(drug_b) = ANY($1::text[]))
      )`, [names]);
  return rows.map((r) => ({
    drugA: r.drug_a, drugB: r.drug_b, severity: r.severity, description: r.description
  }));
}

module.exports = {
  ensureClinicalAccess,
  hasClinicalAccess,
  ensureResultAccess,
  addAttachment,
  listAttachments,
  checkDrugInteractions,
  createNote,
  createOrder,
  getPatientNotes,
  getVisitNotes,
  getVisitOrders,
  getEncounter,
  getWorklist
};
