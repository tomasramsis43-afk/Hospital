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
<<<<<<< Updated upstream
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
=======
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
const { normalizeArabic } = require('../../core/arabic/normalize');
>>>>>>> Stashed changes

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'ملف المريض الطبي يحتاج قاعدة بيانات', 503);
}

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);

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
    const { rows } = await client.query(
      `INSERT INTO clinical_orders (visit_id, patient_id, order_type, items, priority, notes, ordered_by, branch_id)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8) RETURNING *`,
      [visit.id, visit.patient_id, orderType, JSON.stringify(items), priority, notes,
        userId(user), visit.branch_id || branchOf(user)]);
    await audit.record(client, {
      user, action: 'order.create', entity: 'clinical_order', entityId: rows[0].id,
      after: { visitId: visit.id, patientId: visit.patient_id, orderType, priority, items }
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
  const { rows } = await getPool().query(
    `SELECT n.*, u.full_name AS doctor_name
       FROM emr_notes n LEFT JOIN users u ON u.id = n.doctor_id
      WHERE n.patient_id = $1 AND n.is_active = true
      ORDER BY n.created_at DESC LIMIT $2`, [patientId, Math.min(Number(limit) || 20, 100)]);
  if (user) await audit.recordAccess(user, [patientId], 'emr.view');
  return rows.map(rowToNote);
}

/**
 * Notes written during one visit.
 */
async function getVisitNotes(visitId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT n.*, u.full_name AS doctor_name
       FROM emr_notes n LEFT JOIN users u ON u.id = n.doctor_id
      WHERE n.visit_id = $1 AND n.is_active = true
      ORDER BY n.created_at ASC`, [visitId]);
  if (user && rows[0]) await audit.recordAccess(user, [rows[0].patient_id], 'emr.view');
  return rows.map(rowToNote);
}

/**
 * Orders for a visit.
 */
async function getVisitOrders(visitId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT o.*, u.full_name AS ordered_by_name
       FROM clinical_orders o LEFT JOIN users u ON u.id = o.ordered_by
      WHERE o.visit_id = $1
      ORDER BY o.ordered_at ASC`, [visitId]);
  if (user && rows[0]) await audit.recordAccess(user, [rows[0].patient_id], 'order.view');
  return rows.map(rowToOrder);
}

/**
 * Full encounter for the doctor screen: visit, patient (with allergies), notes and orders.
 */
async function getEncounter(visitId, user) {
  requireDb();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT v.id, v.visit_number, v.patient_id, v.specialty, v.status, v.queue_status,
            v.opened_at, v.branch_id,
            p.mrn, p.full_name, p.phone, p.date_of_birth, p.gender, p.blood_type, p.allergies,
            u.full_name AS doctor_name
       FROM visits v
       JOIN patients p ON p.id = v.patient_id
       LEFT JOIN users u ON u.id = v.doctor_id
      WHERE v.id = $1`, [visitId]);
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
  const { rows } = await getPool().query(
    `SELECT o.*, u.full_name AS ordered_by_name, p.full_name AS patient_name, p.mrn, v.visit_number
       FROM clinical_orders o
       JOIN patients p ON p.id = o.patient_id
       JOIN visits v ON v.id = o.visit_id
       LEFT JOIN users u ON u.id = o.ordered_by
      WHERE o.branch_id = $1 AND o.order_type = $2 AND o.status = ANY($3)
      ORDER BY CASE o.priority WHEN 'stat' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END,
               o.ordered_at`, [branchOf(user), orderType, allowed]);
  return rows.map(rowToOrder);
}

// ---------------- PostgreSQL implementation (Phase 3) ----------------

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const SENIOR = ['super_admin', 'medical_director'];

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'قاعدة البيانات غير متصلة', 503);
}

function rowToNote(r) {
  return {
    id: r.id, visitId: r.visit_id, patientId: r.patient_id, parentNoteId: r.parent_note_id,
    chiefComplaint: r.chief_complaint, history: r.history, examination: r.examination,
    diagnosis: r.diagnosis || [], icdCodes: r.icd_codes || [], plan: r.plan, specialty: r.specialty,
    doctorId: r.doctor_id, doctorName: r.doctor_name, status: r.status, version: r.version,
    signedAt: r.signed_at, createdAt: r.created_at, updatedAt: r.updated_at
  };
}

function rowToOrder(r) {
  return {
    id: r.id, visitId: r.visit_id, patientId: r.patient_id, orderType: r.order_type, items: r.items,
    priority: r.priority, status: r.status, notes: r.notes, orderedBy: r.ordered_by, orderedAt: r.ordered_at,
    version: r.version, cancelledAt: r.cancelled_at, cancelReason: r.cancel_reason, completedAt: r.completed_at
  };
}

// Lock an open visit that this user is allowed to treat
async function lockVisitForDoctor(client, visitId, user) {
  const { rows: [v] } = await client.query('SELECT * FROM visits WHERE id = $1 FOR UPDATE', [visitId]);
  if (!v || v.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
  if (v.status !== 'open') throw new AppError(ErrorCodes.CONFLICT, 'الزيارة مغلقة', 409);
  const senior = (user.roles || []).some((r) => SENIOR.includes(r));
  if (v.doctor_id && v.doctor_id !== userId(user) && !senior) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'الزيارة مسندة لطبيب آخر', 403);
  }
  return v;
}

async function searchIcd10(q, limit = 20) {
  requireDb();
  const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);
  const term = normalizeArabic(q);
  if (!term) return [];
  const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
  const { rows } = await getPool().query(
    `SELECT code, title_en, title_ar, chapter FROM icd10_codes
     WHERE search_text LIKE $1
     ORDER BY (lower(code) = $2) DESC, (lower(code) LIKE $3) DESC, code LIMIT $4`,
    [like, term, `${term.replace(/[\\%_]/g, '\\$&')}%`, lim]);
  return rows.map((r) => ({ code: r.code, titleEn: r.title_en, titleAr: r.title_ar, chapter: r.chapter }));
}

async function resolveIcd(client, codes) {
  const unique = [...new Set(codes || [])];
  if (!unique.length) return { codes: [], titles: [] };
  const { rows } = await client.query(
    'SELECT code, title_en, title_ar FROM icd10_codes WHERE code = ANY($1::text[])', [unique]);
  const found = new Map(rows.map((r) => [r.code, r]));
  const missing = unique.filter((c) => !found.has(c));
  if (missing.length) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, `كود تشخيص غير معروف: ${missing.join('، ')}`, 400, { fields: ['icdCodes'] });
  }
  return { codes: unique, titles: unique.map((c) => found.get(c).title_ar || found.get(c).title_en) };
}

// Create or update the visit's draft note. A signed note is never edited.
async function saveVisitNote(visitId, data, user, expectedVersion) {
  requireDb();
  const note = await withTransaction(async (client) => {
    const visit = await lockVisitForDoctor(client, visitId, user);
    const { codes, titles } = await resolveIcd(client, data.icdCodes);
    const diagnosis = [...new Set([...(data.diagnosis || []), ...titles])];
    const { rows: [existing] } = await client.query(
      'SELECT * FROM emr_notes WHERE visit_id = $1 AND parent_note_id IS NULL FOR UPDATE', [visitId]);
    let row;
    if (!existing) {
      const res = await client.query(
        `INSERT INTO emr_notes (visit_id, patient_id, chief_complaint, history, examination, diagnosis, icd_codes, plan, specialty, doctor_id, branch_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [visitId, visit.patient_id, data.chiefComplaint || null, data.history || null, data.examination || null,
          diagnosis, codes, data.plan || null, visit.specialty, userId(user), visit.branch_id]);
      row = res.rows[0];
      await audit.record(client, { user, action: 'emr.note.create', entity: 'emr_note', entityId: row.id, after: { visitId } });
    } else {
      if (existing.status === 'signed') {
        throw new AppError(ErrorCodes.CONFLICT, 'الملاحظة موقعة ولا يمكن تعديلها. أضف ملحقاً بدلاً من ذلك', 409);
      }
      if (existing.doctor_id !== userId(user) && !(user.roles || []).some((r) => SENIOR.includes(r))) {
        throw new AppError(ErrorCodes.FORBIDDEN, 'الملاحظة تخص طبيباً آخر', 403);
      }
      if (expectedVersion !== undefined && expectedVersion !== existing.version) {
        throw new AppError(ErrorCodes.OPTIMISTIC_LOCK, 'الملاحظة تغيرت منذ آخر عرض، أعد التحميل', 412, { version: existing.version });
      }
      const res = await client.query(
        `UPDATE emr_notes SET chief_complaint=$2, history=$3, examination=$4, diagnosis=$5, icd_codes=$6, plan=$7,
           version = version + 1, updated_at = NOW() WHERE id = $1 RETURNING *`,
        [existing.id, data.chiefComplaint || null, data.history || null, data.examination || null, diagnosis, codes, data.plan || null]);
      row = res.rows[0];
      await audit.record(client, { user, action: 'emr.note.update', entity: 'emr_note', entityId: row.id,
        before: { version: existing.version }, after: { version: row.version } });
    }
    return row;
  });
  return rowToNote(note);
}

async function signNote(noteId, user) {
  requireDb();
  const row = await withTransaction(async (client) => {
    const { rows: [n] } = await client.query('SELECT * FROM emr_notes WHERE id = $1 FOR UPDATE', [noteId]);
    if (!n || n.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الملاحظة غير موجودة', 404);
    if (n.parent_note_id) throw new AppError(ErrorCodes.CONFLICT, 'الملحق موقع تلقائياً', 409);
    if (n.status === 'signed') throw new AppError(ErrorCodes.CONFLICT, 'الملاحظة موقعة مسبقاً', 409);
    if (n.doctor_id !== userId(user)) throw new AppError(ErrorCodes.FORBIDDEN, 'التوقيع للطبيب كاتب الملاحظة فقط', 403);
    if (!n.chief_complaint || !(n.icd_codes || []).length) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الشكوى الرئيسية وتشخيص واحد على الأقل مطلوبان قبل التوقيع', 400);
    }
    const res = await client.query(
      `UPDATE emr_notes SET status = 'signed', signed_at = NOW(), signed_by = $2, version = version + 1, updated_at = NOW()
       WHERE id = $1 RETURNING *`, [noteId, userId(user)]);
    await audit.record(client, { user, action: 'emr.note.sign', entity: 'emr_note', entityId: noteId, after: { visitId: n.visit_id } });
    await outbox.enqueue(client, 'emr.note_signed', { noteId, visitId: n.visit_id, patientId: n.patient_id, icdCodes: n.icd_codes });
    return res.rows[0];
  });
  outbox.notify();
  return rowToNote(row);
}

// Corrections after signing: a new signed row linked to the original, nothing is overwritten
async function addAddendum(noteId, text, user) {
  requireDb();
  const row = await withTransaction(async (client) => {
    const { rows: [n] } = await client.query('SELECT * FROM emr_notes WHERE id = $1 FOR UPDATE', [noteId]);
    if (!n || n.branch_id !== branchOf(user) || n.parent_note_id) throw new AppError(ErrorCodes.NOT_FOUND, 'الملاحظة غير موجودة', 404);
    if (n.status !== 'signed') throw new AppError(ErrorCodes.CONFLICT, 'الملحق يضاف على ملاحظة موقعة فقط', 409);
    const res = await client.query(
      `INSERT INTO emr_notes (visit_id, patient_id, parent_note_id, plan, specialty, doctor_id, branch_id, status, signed_at, signed_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'signed',NOW(),$6) RETURNING *`,
      [n.visit_id, n.patient_id, n.id, text, n.specialty, userId(user), n.branch_id]);
    await audit.record(client, { user, action: 'emr.note.addendum', entity: 'emr_note', entityId: res.rows[0].id, after: { parent: n.id } });
    return res.rows[0];
  });
  return rowToNote(row);
}

async function createClinicalOrder(visitId, data, user) {
  requireDb();
  const order = await withTransaction(async (client) => {
    const visit = await lockVisitForDoctor(client, visitId, user);
    const res = await client.query(
      `INSERT INTO clinical_orders (visit_id, patient_id, order_type, items, priority, notes, ordered_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [visitId, visit.patient_id, data.orderType, JSON.stringify(data.items), data.priority || 'normal',
        data.notes || null, userId(user), visit.branch_id]);
    const o = res.rows[0];
    await audit.record(client, { user, action: 'order.create', entity: 'clinical_order', entityId: o.id,
      after: { visitId, orderType: o.order_type, count: data.items.length } });
    await outbox.enqueue(client, DomainEvents.ORDER_CREATED, {
      orderId: o.id, visitId, patientId: o.patient_id, orderType: o.order_type, priority: o.priority, branchId: o.branch_id
    });
    return o;
  });
  outbox.notify();
  return rowToOrder(order);
}

async function cancelClinicalOrder(orderId, reason, user) {
  requireDb();
  const row = await withTransaction(async (client) => {
    const { rows: [o] } = await client.query('SELECT * FROM clinical_orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!o || o.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الطلب غير موجود', 404);
    const senior = (user.roles || []).some((r) => SENIOR.includes(r));
    if (o.ordered_by !== userId(user) && !senior) throw new AppError(ErrorCodes.FORBIDDEN, 'الإلغاء لصاحب الطلب فقط', 403);
    if (o.status !== 'pending') throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن إلغاء طلب بعد السداد أو بدء التنفيذ', 409);
    const res = await client.query(
      `UPDATE clinical_orders SET status = 'cancelled', cancelled_at = NOW(), cancel_reason = $2, version = version + 1
       WHERE id = $1 RETURNING *`, [orderId, reason]);
    await audit.record(client, { user, action: 'order.cancel', entity: 'clinical_order', entityId: orderId, after: { reason } });
    return res.rows[0];
  });
  return rowToOrder(row);
}

async function listVisitOrders(visitId, user) {
  requireDb();
  const { rows: [v] } = await getPool().query('SELECT id, patient_id, branch_id FROM visits WHERE id = $1', [visitId]);
  if (!v || v.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
  const { rows } = await getPool().query('SELECT * FROM clinical_orders WHERE visit_id = $1 ORDER BY id', [visitId]);
  await audit.recordAccess(user, [v.patient_id], 'orders.view');
  return rows.map(rowToOrder);
}

// Visit closes only once its note is signed
async function completeVisit(visitId, user) {
  requireDb();
  const row = await withTransaction(async (client) => {
    const visit = await lockVisitForDoctor(client, visitId, user);
    const { rows: [n] } = await client.query(
      'SELECT status FROM emr_notes WHERE visit_id = $1 AND parent_note_id IS NULL', [visitId]);
    if (!n || n.status !== 'signed') throw new AppError(ErrorCodes.CONFLICT, 'وقّع الملاحظة الطبية قبل إنهاء الزيارة', 409);
    const res = await client.query(
      `UPDATE visits SET status = 'completed', queue_status = 'done', closed_at = NOW() WHERE id = $1 RETURNING *`, [visit.id]);
    await audit.record(client, { user, action: 'visit.complete', entity: 'visit', entityId: visit.id });
    return res.rows[0];
  });
  return { id: row.id, visitNumber: row.visit_number, status: row.status, queueStatus: row.queue_status, closedAt: row.closed_at };
}

// Whole record for one patient: notes with addenda, orders. Every read is logged.
async function getPatientRecord(patientId, user, limit = 50) {
  requireDb();
  const lim = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
  const pool = getPool();
  const { rows: [p] } = await pool.query(
    'SELECT id, mrn, full_name, gender, date_of_birth, blood_type, allergies FROM patients WHERE id = $1 AND is_active = true', [patientId]);
  if (!p) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  const notes = await pool.query(
    `SELECT n.*, u.full_name AS doctor_name FROM emr_notes n LEFT JOIN users u ON u.id = n.doctor_id
     WHERE n.patient_id = $1 AND n.branch_id = $2 ORDER BY n.created_at DESC, n.id DESC LIMIT $3`, [patientId, branchOf(user), lim]);
  const orders = await pool.query(
    'SELECT * FROM clinical_orders WHERE patient_id = $1 AND branch_id = $2 ORDER BY ordered_at DESC LIMIT $3',
    [patientId, branchOf(user), lim]);
  await audit.recordAccess(user, [patientId], 'emr.view');
  return {
    patient: { id: p.id, mrn: p.mrn, fullName: p.full_name, gender: p.gender, dateOfBirth: p.date_of_birth,
      bloodType: p.blood_type, allergies: p.allergies || [] },
    notes: notes.rows.map(rowToNote),
    orders: orders.rows.map(rowToOrder)
  };
}

module.exports = {
  createNote,
  createOrder,
  getPatientNotes,
<<<<<<< Updated upstream
  getVisitNotes,
  getVisitOrders,
  getEncounter,
  getWorklist
=======
  getVisitOrders,
  searchIcd10,
  saveVisitNote,
  signNote,
  addAddendum,
  createClinicalOrder,
  cancelClinicalOrder,
  listVisitOrders,
  completeVisit,
  getPatientRecord
>>>>>>> Stashed changes
};
