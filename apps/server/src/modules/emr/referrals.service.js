/**
 * Referrals between doctors (or to an outside facility) and informed-consent records.
 * Both belong to a patient the user is treating (ensureClinicalAccess); a doctor who receives
 * a referral can read the patient's file while it is pending or accepted (see clinicalScope).
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const requireDb = () => {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'هذه الخدمة تحتاج قاعدة بيانات', 503);
};
const bad = (message, fields) => new AppError(ErrorCodes.VALIDATION_ERROR, message, 400, { fields });

// ------------------------------------------------------------------ referrals

const REF_SELECT = `SELECT r.*, p.full_name AS patient_name, p.mrn, f.full_name AS from_name, t.full_name AS to_name, x.full_name AS responder_name
                      FROM referrals r JOIN patients p ON p.id = r.patient_id
                      LEFT JOIN users f ON f.id = r.from_doctor_id
                      LEFT JOIN users t ON t.id = r.to_doctor_id
                      LEFT JOIN users x ON x.id = r.responded_by`;
const rowToReferral = (r) => ({
  id: Number(r.id), patientId: r.patient_id, patientName: r.patient_name, mrn: r.mrn, visitId: r.visit_id,
  fromDoctorId: r.from_doctor_id, fromDoctorName: r.from_name, toSpecialty: r.to_specialty, toDoctorId: r.to_doctor_id, toDoctorName: r.to_name,
  externalFacility: r.external_facility, urgency: r.urgency, reason: r.reason, status: r.status,
  responseNote: r.response_note, respondedByName: r.responder_name, respondedAt: r.responded_at, createdAt: r.created_at
});

async function createReferral(data, user, { ensureClinicalAccess }) {
  requireDb();
  const { visitId, toSpecialty, toDoctorId, externalFacility, urgency = 'routine', reason } = data;
  if (!toSpecialty && !toDoctorId && !externalFacility) throw bad('حدد التخصص أو الطبيب أو الجهة المحوَّل إليها', ['toSpecialty']);
  if (toDoctorId && toDoctorId === userId(user)) throw bad('لا يمكن تحويل المريض إلى نفسك', ['toDoctorId']);
  return withTransaction(async (client) => {
    const v = await client.query('SELECT id, patient_id, branch_id FROM visits WHERE id = $1', [visitId]);
    const visit = v.rows[0];
    if (!visit || visit.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
    await ensureClinicalAccess(client, visit.patient_id, user);
    if (toDoctorId) {
      const d = await client.query(`SELECT 1 FROM users WHERE id = $1 AND is_active = true AND 'doctor' = ANY(roles)`, [toDoctorId]);
      if (!d.rows[0]) throw bad('الطبيب المحوَّل إليه غير موجود', ['toDoctorId']);
    }
    const open = await client.query(
      `SELECT 1 FROM referrals WHERE patient_id = $1 AND status IN ('pending', 'accepted')
          AND to_doctor_id IS NOT DISTINCT FROM $2::int AND to_specialty IS NOT DISTINCT FROM $3::text AND external_facility IS NOT DISTINCT FROM $4::text`,
      [visit.patient_id, toDoctorId || null, toSpecialty || null, externalFacility || null]);
    if (open.rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'يوجد تحويل مفتوح لهذا المريض إلى نفس الجهة', 409);
    const ins = await client.query(
      `INSERT INTO referrals (patient_id, visit_id, from_doctor_id, to_specialty, to_doctor_id, external_facility, urgency, reason, branch_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [visit.patient_id, visit.id, userId(user), toSpecialty || null, toDoctorId || null, externalFacility || null, urgency, reason, visit.branch_id]);
    await audit.record(client, { user, action: 'emr.referral.create', entity: 'referral', entityId: ins.rows[0].id,
      after: { patientId: visit.patient_id, toSpecialty: toSpecialty || null, toDoctorId: toDoctorId || null, external: !!externalFacility, urgency } });
    const { rows } = await client.query(`${REF_SELECT} WHERE r.id = $1`, [ins.rows[0].id]);
    return rowToReferral(rows[0]);
  }, user);
}

/** inbox: open referrals addressed to me, or to my specialty with no named doctor. patientId: the patient's referrals. */
async function listReferrals({ inbox, patientId, specialty }, user, { ensureClinicalAccess }) {
  requireDb();
  return withUserContext(user, async (client) => {
    if (patientId) {
      await ensureClinicalAccess(client, Number(patientId), user);
      const { rows } = await client.query(`${REF_SELECT} WHERE r.patient_id = $1 AND r.branch_id = $2 ORDER BY r.created_at DESC LIMIT 50`, [Number(patientId), branchOf(user)]);
      return rows.map(rowToReferral);
    }
    if (inbox) {
      const { rows } = await client.query(
        `${REF_SELECT} WHERE r.branch_id = $1 AND r.status IN ('pending', 'accepted')
           AND (r.to_doctor_id = $2 OR (r.to_doctor_id IS NULL AND r.external_facility IS NULL AND r.to_specialty = $3))
         ORDER BY (r.urgency = 'emergency') DESC, (r.urgency = 'urgent') DESC, r.created_at LIMIT 50`,
        [branchOf(user), userId(user), specialty || '']);
      return rows.map(rowToReferral);
    }
    const { rows } = await client.query(`${REF_SELECT} WHERE r.branch_id = $1 AND r.from_doctor_id = $2 ORDER BY r.created_at DESC LIMIT 50`, [branchOf(user), userId(user)]);
    return rows.map(rowToReferral);
  });
}

const NEXT = { pending: ['accepted', 'declined', 'cancelled'], accepted: ['completed', 'cancelled'] };

/** The receiving doctor accepts, declines or completes; the referring doctor can cancel. */
async function setReferralStatus(id, { status, note }, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM referrals WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    const r = rows[0];
    if (!r) throw new AppError(ErrorCodes.NOT_FOUND, 'التحويل غير موجود', 404);
    if (!(NEXT[r.status] || []).includes(status)) throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن تغيير حالة هذا التحويل', 409);
    const me = userId(user);
    if (status === 'cancelled') {
      if (r.from_doctor_id !== me) throw new AppError(ErrorCodes.FORBIDDEN, 'يلغي التحويل الطبيب الذي أنشأه', 403);
    } else if (r.from_doctor_id === me) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'يرد على التحويل الطبيب المحوَّل إليه', 403);
    } else if (r.to_doctor_id && r.to_doctor_id !== me) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'هذا التحويل موجه لطبيب آخر', 403);
    }
    if (status === 'declined' && String(note || '').trim().length < 3) throw bad('اكتب سبب الاعتذار عن التحويل', ['note']);
    // A specialty referral picked up by one doctor becomes theirs.
    await client.query(
      `UPDATE referrals SET status = $1::text, response_note = COALESCE($2::text, response_note), responded_by = $3::int, responded_at = NOW(),
              to_doctor_id = COALESCE(to_doctor_id, CASE WHEN $1::text = 'accepted' THEN $3::int END)
        WHERE id = $4`, [status, note ? String(note).trim() : null, me, id]);
    await audit.record(client, { user, action: `emr.referral.${status}`, entity: 'referral', entityId: id });
    const out = await client.query(`${REF_SELECT} WHERE r.id = $1`, [id]);
    return rowToReferral(out.rows[0]);
  }, user);
}

// ------------------------------------------------------------------ consents

const MAX_SIGNATURE = 200000; // a PNG data URL of a hand signature is far smaller
// A photo or scan of the signed paper, shrunk by the browser; the API takes JSON bodies up to 1 MB.
const MAX_PAPER_SCAN = 900000;
const PAPER_SCAN_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const validScan = (scan) => typeof scan === 'string' && scan.length <= MAX_PAPER_SCAN && PAPER_SCAN_RE.test(scan);
const CONSENT_SELECT = `SELECT c.*, u.full_name AS doctor_name, s.full_name AS scanned_by_name FROM consents c
                          LEFT JOIN users u ON u.id = c.doctor_id LEFT JOIN users s ON s.id = c.paper_scanned_by`;
/** signed: drawn on screen or the signed paper is attached; awaiting_paper: printed for a hand signature, not attached yet. */
const signatureStatus = (r) => (r.signature || r.paper_scan ? 'signed' : r.signature_method === 'paper' ? 'awaiting_paper' : 'unsigned');
const rowToConsent = (r, { withSignature = false } = {}) => ({
  id: Number(r.id), patientId: r.patient_id, visitId: r.visit_id, procedureName: r.procedure_name, risksExplained: r.risks_explained,
  alternatives: r.alternatives, decision: r.decision, signerName: r.signer_name, signerRelation: r.signer_relation, witnessName: r.witness_name,
  hasSignature: !!r.signature, ...(withSignature && { signature: r.signature }),
  signatureMethod: r.signature_method || 'electronic', signatureStatus: signatureStatus(r),
  hasPaperScan: !!r.paper_scan, ...(withSignature && r.paper_scan && { paperScan: r.paper_scan }),
  paperScannedAt: r.paper_scanned_at, paperScannedByName: r.scanned_by_name,
  doctorName: r.doctor_name, signedAt: r.signed_at, withdrawnAt: r.withdrawn_at, withdrawnReason: r.withdrawn_reason
});

/** The hospital's consent signature mode: electronic (drawn on screen, the default) or paper. */
async function consentSettings(db) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'consent'");
  return { signatureMode: rows[0]?.value?.signatureMode === 'paper' ? 'paper' : 'electronic' };
}

async function createConsent(data, user, { ensureClinicalAccess }) {
  requireDb();
  const { visitId, procedureName, risksExplained, alternatives, decision, signerName, signerRelation, witnessName, signature, paperScan } = data;
  // Paper: printed for a hand signature (and fingerprint); the signed paper may be attached now or later.
  const method = data.signatureMethod === 'paper' || (!signature && paperScan) ? 'paper' : 'electronic';
  if (signature && (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature) || signature.length > MAX_SIGNATURE)) {
    throw bad('صورة التوقيع غير صالحة', ['signature']);
  }
  if (method === 'paper' && signature) throw bad('الإقرار الورقي يُوقَّع على الورقة نفسها، لا على الشاشة', ['signature']);
  if (paperScan && !validScan(paperScan)) throw bad('صورة الورقة الموقّعة غير صالحة أو أكبر من المسموح', ['paperScan']);
  return withTransaction(async (client) => {
    const v = await client.query('SELECT id, patient_id, branch_id FROM visits WHERE id = $1', [visitId]);
    const visit = v.rows[0];
    if (!visit || visit.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
    await ensureClinicalAccess(client, visit.patient_id, user);
    const ins = await client.query(
      `INSERT INTO consents (patient_id, visit_id, procedure_name, risks_explained, alternatives, decision, signer_name, signer_relation, witness_name, signature, doctor_id, branch_id,
                             signature_method, paper_scan, paper_scanned_at, paper_scanned_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CASE WHEN $14::text IS NULL THEN NULL ELSE NOW() END, CASE WHEN $14::text IS NULL THEN NULL ELSE $11::int END)
       RETURNING id`,
      [visit.patient_id, visit.id, procedureName, risksExplained, alternatives || null, decision, signerName, signerRelation || 'المريض',
        witnessName || null, signature || null, userId(user), visit.branch_id, method, paperScan || null]);
    await audit.record(client, { user, action: `emr.consent.${decision}`, entity: 'consent', entityId: ins.rows[0].id,
      after: { patientId: visit.patient_id, procedureName, signed: !!(signature || paperScan), signatureMethod: method } });
    const { rows } = await client.query(`${CONSENT_SELECT} WHERE c.id = $1`, [ins.rows[0].id]);
    return rowToConsent(rows[0]);
  }, user);
}

async function listConsents(patientId, user, { ensureClinicalAccess }) {
  requireDb();
  return withUserContext(user, async (client) => {
    await ensureClinicalAccess(client, patientId, user);
    const { rows } = await client.query(`${CONSENT_SELECT} WHERE c.patient_id = $1 AND c.branch_id = $2 ORDER BY c.signed_at DESC LIMIT 50`, [patientId, branchOf(user)]);
    return rows.map((r) => rowToConsent(r));
  });
}

/** One consent with its signature image, for printing. */
async function getConsent(id, user, { ensureClinicalAccess }) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(`${CONSENT_SELECT} WHERE c.id = $1 AND c.branch_id = $2`, [id, branchOf(user)]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الإقرار غير موجود', 404);
    await ensureClinicalAccess(client, rows[0].patient_id, user);
    return rowToConsent(rows[0], { withSignature: true });
  });
}

/** The patient may withdraw consent before the procedure; the record is kept. */
async function withdrawConsent(id, reason, user, { ensureClinicalAccess }) {
  requireDb();
  if (String(reason || '').trim().length < 3) throw bad('اكتب سبب سحب الموافقة', ['reason']);
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM consents WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    const c = rows[0];
    if (!c) throw new AppError(ErrorCodes.NOT_FOUND, 'الإقرار غير موجود', 404);
    await ensureClinicalAccess(client, c.patient_id, user);
    if (c.decision !== 'consented' || c.withdrawn_at) throw new AppError(ErrorCodes.CONFLICT, 'لا توجد موافقة سارية لسحبها', 409);
    await client.query('UPDATE consents SET withdrawn_at = NOW(), withdrawn_reason = $1 WHERE id = $2', [String(reason).trim().slice(0, 500), id]);
    await audit.record(client, { user, action: 'emr.consent.withdraw', entity: 'consent', entityId: id });
    const out = await client.query(`${CONSENT_SELECT} WHERE c.id = $1`, [id]);
    return rowToConsent(out.rows[0]);
  }, user);
}

/**
 * Attach the photo or scan of the consent signed on paper; the record then shows as signed.
 * Only once: a consent that is already signed (on screen or on paper) keeps what it has.
 */
async function attachPaperScan(id, scan, user, { ensureClinicalAccess }) {
  requireDb();
  if (!validScan(scan)) throw bad('صورة الورقة الموقّعة غير صالحة أو أكبر من المسموح', ['scan']);
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM consents WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    const c = rows[0];
    if (!c) throw new AppError(ErrorCodes.NOT_FOUND, 'الإقرار غير موجود', 404);
    await ensureClinicalAccess(client, c.patient_id, user);
    if (c.paper_scan || c.signature) throw new AppError(ErrorCodes.CONFLICT, 'الإقرار موقّع بالفعل', 409);
    await client.query(
      `UPDATE consents SET paper_scan = $1, paper_scanned_at = NOW(), paper_scanned_by = $2, signature_method = 'paper' WHERE id = $3`,
      [scan, userId(user), id]);
    await audit.record(client, { user, action: 'emr.consent.paper_scan', entity: 'consent', entityId: id, after: { patientId: c.patient_id } });
    const out = await client.query(`${CONSENT_SELECT} WHERE c.id = $1`, [id]);
    return rowToConsent(out.rows[0]);
  }, user);
}

module.exports = { createReferral, listReferrals, setReferralStatus, createConsent, listConsents, getConsent, withdrawConsent, attachPaperScan, consentSettings };
