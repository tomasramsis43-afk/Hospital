/**
 * Patients Service
 * Phase 1 - Patient File & Reception foundation
 * Rules from plan:
 * - Unique MRN
 * - Arabic-friendly search later (pg_trgm)
 * - No hard delete
 * - Merge support with audit
 * - branch_id from day one
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
const { normalizeArabic } = require('../../core/arabic/normalize');
const { encrypt, decrypt, blindIndex } = require('../../core/crypto/fieldCrypto');
const { parseNationalId } = require('../../core/egypt/nationalId');

// Patients kept in memory when the server runs without a database (ALLOW_MOCK_DB=true, never in production).
const patients = new Map();
let mrnCounter = 1000;

function generateMRN() {
  mrnCounter += 1;
  return `MRN${String(mrnCounter).padStart(8, '0')}`;
}

/**
 * Register a new patient
 */
async function registerPatientMem(data, user) {
  const {
    fullName,
    phone,
    nationalId,
    dateOfBirth,
    gender,
    address,
    bloodType,
    allergies = [],
    branchId = user?.branchId || 1
  } = data;

  if (!fullName || !phone) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الاسم ورقم الهاتف مطلوبان', 400);
  }

  // Simple duplicate check by phone (later: better matching)
  for (const p of patients.values()) {
    if (p.phone === phone && p.isActive) {
      throw new AppError(
        ErrorCodes.CONFLICT,
        'يوجد مريض مسجل بنفس رقم الهاتف',
        409,
        { existingId: p.id, existingMRN: p.mrn }
      );
    }
  }

  const patient = {
    id: `pat_${Date.now()}`,
    mrn: generateMRN(),
    fullName: fullName.trim(),
    phone,
    nationalId: nationalId || null,
    dateOfBirth: dateOfBirth || null,
    gender: gender || null,
    address: address || null,
    bloodType: bloodType || null,
    allergies: Array.isArray(allergies) ? allergies : [],
    branchId,
    isActive: true,
    createdAt: new Date().toISOString(),
    createdBy: user?.id || null,
    updatedAt: new Date().toISOString()
  };

  patients.set(patient.id, patient);

  await eventBus.publish(DomainEvents.PATIENT_REGISTERED, {
    patientId: patient.id,
    mrn: patient.mrn,
    fullName: patient.fullName,
    branchId
  });

  logger.info('Patient registered', { mrn: patient.mrn, patientId: patient.id });

  return {
    id: patient.id,
    mrn: patient.mrn,
    fullName: patient.fullName,
    phone: patient.phone,
    allergies: patient.allergies
  };
}

/**
 * Find patient by MRN or phone or name (basic)
 */
async function findPatientsMem({ q, mrn, phone, limit = 20 }) {
  let results = Array.from(patients.values()).filter(p => p.isActive);

  if (mrn) {
    results = results.filter(p => p.mrn === mrn);
  } else if (phone) {
    results = results.filter(p => p.phone === phone);
  } else if (q) {
    const term = q.toLowerCase();
    results = results.filter(p =>
      p.fullName.toLowerCase().includes(term) ||
      p.phone.includes(term) ||
      p.mrn.toLowerCase().includes(term)
    );
  }

  return results.slice(0, limit).map(p => ({
    id: p.id,
    mrn: p.mrn,
    fullName: p.fullName,
    phone: p.phone,
    gender: p.gender,
    allergies: p.allergies,
    bloodType: p.bloodType
  }));
}

/**
 * Get single patient
 */
async function getPatientByIdMem(id) {
  const patient = patients.get(id);
  if (!patient || !patient.isActive) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  }
  return patient;
}

// ---------------- PostgreSQL implementation ----------------

function rowToPatient(r) {
  return {
    id: r.id, mrn: r.mrn, fullName: r.full_name, phone: r.phone,
    nationalId: r.national_id_enc ? decrypt(r.national_id_enc) : r.national_id,
    dateOfBirth: r.date_of_birth, gender: r.gender,
    address: r.address, bloodType: r.blood_type, allergies: r.allergies || [],
    chronicConditions: r.chronic_conditions || [], currentMedications: r.current_medications || [],
    emergencyContact: r.emergency_contact_name || r.emergency_contact_phone
      ? { name: r.emergency_contact_name, phone: r.emergency_contact_phone, relation: r.emergency_contact_relation }
      : null,
    branchId: r.branch_id, isActive: r.is_active, createdAt: r.created_at, updatedAt: r.updated_at
  };
}

async function registerPatientDb(data, user) {
  const { fullName, phone, nationalId, dateOfBirth, gender, address, bloodType,
    allergies = [], chronicConditions = [], currentMedications = [],
    emergencyContactName = null, emergencyContactPhone = null, emergencyContactRelation = null } = data;
  const isSuperAdmin = (user?.roles || []).includes('super_admin');
  const branchId = isSuperAdmin
    ? (Number(data.branchId || user?.branchId) || 1)
    : (Number(user?.branchId) || 1);

  if (!fullName || !phone) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الاسم ورقم الهاتف مطلوبان', 400);
  }
  const idInfo = parseNationalId(nationalId);
  const birthDate = dateOfBirth || idInfo?.dateOfBirth || null;
  const sex = gender || idInfo?.gender || null;
  const nationalIdBidx = nationalId ? blindIndex(nationalId) : null;
  const duplicates = await withUserContext(user, async (client) => {
    const scope = isSuperAdmin ? '' : 'AND branch_id = $3';
    const nationalParams = isSuperAdmin
      ? [nationalIdBidx, nationalId]
      : [nationalIdBidx, nationalId, branchId];
    const national = nationalId
      ? await client.query(
        `SELECT id, mrn FROM patients
          WHERE (national_id_bidx = $1 OR national_id = $2) AND is_active = true ${scope} LIMIT 1`,
        nationalParams)
      : { rows: [] };
    const similar = data.confirmNotDuplicate ? { rows: [] } : await client.query(
      `SELECT id, mrn, full_name FROM patients
       WHERE phone = $1 AND is_active = true
         AND (search_name = $2 OR similarity(search_name, $2) >= 0.45)
         ${isSuperAdmin ? '' : 'AND branch_id = $3'}
       ORDER BY (search_name = $2) DESC, similarity(search_name, $2) DESC LIMIT 5`,
      isSuperAdmin ? [phone, normalizeArabic(fullName)] : [phone, normalizeArabic(fullName), branchId]);
    return { national: national.rows[0] || null, similar: similar.rows };
  });
  if (duplicates.national) {
    throw new AppError(ErrorCodes.CONFLICT, 'يوجد مريض مسجل بنفس الرقم القومي', 409,
      { existingId: duplicates.national.id, existingMRN: duplicates.national.mrn });
  }
  if (duplicates.similar.length) {
    throw new AppError(ErrorCodes.CONFLICT, 'يوجد مريض بنفس الهاتف واسم مشابه، راجع الملف قبل التسجيل', 409,
      { possibleDuplicates: duplicates.similar.map((r) => ({ id: r.id, mrn: r.mrn, fullName: r.full_name })) });
  }
  const patient = await withTransaction(async (client) => {
    // Two desks registering the same national ID at the same moment both pass the check above; the lock
    // on that ID makes the second wait, and the check is repeated inside the transaction.
    if (nationalIdBidx) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('patient-national-id:' || $1))", [nationalIdBidx]);
      const { rows: [taken] } = await client.query(
        `SELECT id, mrn FROM patients WHERE national_id_bidx = $1 AND is_active = true ${isSuperAdmin ? '' : 'AND branch_id = $2'} LIMIT 1`,
        isSuperAdmin ? [nationalIdBidx] : [nationalIdBidx, branchId]);
      if (taken) {
        throw new AppError(ErrorCodes.CONFLICT, 'يوجد مريض مسجل بنفس الرقم القومي', 409, { existingId: taken.id, existingMRN: taken.mrn });
      }
    }
    const res = await client.query(
      `INSERT INTO patients (mrn, full_name, phone, national_id_enc, national_id_bidx,
         date_of_birth, gender, address, blood_type, allergies, branch_id, created_by,
         chronic_conditions, current_medications, emergency_contact_name, emergency_contact_phone, emergency_contact_relation)
       VALUES ('MRN' || lpad(nextval('mrn_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [fullName.trim(), phone, nationalId ? encrypt(nationalId) : null, nationalIdBidx,
        birthDate, sex, address || null,
        bloodType || null, Array.isArray(allergies) ? allergies : [], branchId, Number.isInteger(user?.id) ? user.id : null,
        Array.isArray(chronicConditions) ? chronicConditions : [], Array.isArray(currentMedications) ? currentMedications : [],
        emergencyContactName || null, emergencyContactPhone || null, emergencyContactRelation || null]
    );
    const created = rowToPatient(res.rows[0]);
    await audit.record(client, { user, action: 'patient.create', entity: 'patient', entityId: created.id, after: { mrn: created.mrn } });
    await outbox.enqueue(client, DomainEvents.PATIENT_REGISTERED, {
      patientId: created.id, mrn: created.mrn, fullName: created.fullName, branchId
    });
    return created;
  }, user);
  outbox.notify();
  logger.info('Patient registered', { mrn: patient.mrn, patientId: patient.id });
  return { id: patient.id, mrn: patient.mrn, fullName: patient.fullName, phone: patient.phone, allergies: patient.allergies };
}

async function findPatientsDb({ q, mrn, phone, limit = 20 }, user) {
  const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const where = ['p.is_active = true'];
  const params = [];
  if (!(user?.roles || []).includes('super_admin')) {
    params.push(Number(user?.branchId) || 1);
    where.push(`p.branch_id = $${params.length}`);
  }
  let order = 'p.created_at DESC';
  if (mrn) {
    params.push(String(mrn).trim().toUpperCase());
    where.push(`p.mrn = $${params.length}`);
  } else if (phone) {
    params.push(phone);
    where.push(`p.phone = $${params.length}`);
  } else if (q) {
    const norm = normalizeArabic(q);
    const esc = (t) => t.replace(/[\\%_]/g, '\\$&');
    const tokens = norm.split(' ').filter(Boolean).slice(0, 6);
    const perToken = tokens.map((t) => {
      params.push(`%${esc(t)}%`);
      const i = params.length;
      params.push(blindIndex(t));
      const j = params.length;
      return `(p.search_name LIKE $${i} OR p.phone LIKE $${i} OR lower(p.mrn) LIKE $${i}
        OR p.national_id LIKE $${i} OR p.national_id_bidx = $${j})`;
    });
    if (perToken.length) where.push(perToken.join(' AND '));
    params.push(norm);
    order = `similarity(p.search_name, $${params.length}) DESC, p.created_at DESC`;
  }
  params.push(lim);
  const rows = await withUserContext(user, async (client) => {
    const res = await client.query(
      `SELECT p.* FROM patients p WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT $${params.length}`, params);
    if (!res.rows.length && mrn) {
      const moved = await client.query(
        `SELECT t.* FROM patients s JOIN patients t ON t.id = s.merged_into
         WHERE s.mrn = $1 AND t.is_active = true
           AND ($2::boolean OR t.branch_id = $3)`,
        [String(mrn).trim().toUpperCase(), (user?.roles || []).includes('super_admin'), Number(user?.branchId) || 1]);
      res.rows.push(...moved.rows);
    }
    return res.rows;
  });
  return rows.map((r) => {
    const p = rowToPatient(r);
    return { id: p.id, mrn: p.mrn, fullName: p.fullName, phone: p.phone,
      gender: p.gender, allergies: p.allergies, bloodType: p.bloodType };
  });
}

async function getPatientByIdDb(id, user) {
  const n = parseInt(id, 10);
  if (!Number.isInteger(n) || String(n) !== String(id)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  }
  const row = await withUserContext(user, async (client) => {
    const { rows } = await client.query(
      'SELECT * FROM patients WHERE id = $1 AND ($2::boolean OR branch_id = $3)',
      [n, (user?.roles || []).includes('super_admin'), Number(user?.branchId) || 1]);
    return rows[0];
  });
  if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  if (row.merged_into) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'تم دمج هذا الملف في ملف آخر', 404, { mergedInto: row.merged_into });
  }
  if (!row.is_active) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  return rowToPatient(row);
}

const EDITABLE_PATIENT_FIELDS = {
  fullName: 'full_name', phone: 'phone', dateOfBirth: 'date_of_birth', gender: 'gender',
  address: 'address', bloodType: 'blood_type', allergies: 'allergies',
  chronicConditions: 'chronic_conditions', currentMedications: 'current_medications',
  emergencyContactName: 'emergency_contact_name', emergencyContactPhone: 'emergency_contact_phone',
  emergencyContactRelation: 'emergency_contact_relation'
};

async function updatePatientMem(id, data) {
  const patient = await getPatientByIdMem(id);
  for (const key of [...Object.keys(EDITABLE_PATIENT_FIELDS), 'nationalId']) {
    if (data[key] !== undefined) patient[key] = data[key] === '' ? null : data[key];
  }
  patient.updatedAt = new Date().toISOString();
  return patient;
}

async function updatePatientDb(id, data, user) {
  const updated = await withTransaction(async (client) => {
    const cur = await client.query(
      'SELECT * FROM patients WHERE id = $1 AND ($2::boolean OR branch_id = $3) FOR UPDATE',
      [id, (user?.roles || []).includes('super_admin'), Number(user?.branchId) || 1]);
    const row = cur.rows[0];
    if (!row || !row.is_active || row.merged_into) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    const before = rowToPatient(row);
    const sets = [];
    const params = [id];
    for (const [key, col] of Object.entries(EDITABLE_PATIENT_FIELDS)) {
      if (data[key] === undefined) continue;
      params.push(data[key] === '' ? null : (key === 'fullName' ? data[key].trim() : data[key]));
      sets.push(`${col} = $${params.length}`);
    }
    if (data.nationalId !== undefined) {
      const nid = data.nationalId || null;
      if (nid) {
        const dup = await client.query(
          'SELECT id, mrn FROM patients WHERE national_id_bidx = $1 AND is_active = true AND id <> $2 LIMIT 1',
          [blindIndex(nid), id]);
        if (dup.rows[0]) {
          throw new AppError(ErrorCodes.CONFLICT, 'يوجد مريض آخر بنفس الرقم القومي', 409,
            { existingId: dup.rows[0].id, existingMRN: dup.rows[0].mrn });
        }
      }
      params.push(nid ? encrypt(nid) : null, nid ? blindIndex(nid) : null);
      sets.push(`national_id_enc = $${params.length - 1}`, `national_id_bidx = $${params.length}`, 'national_id = NULL');
    }
    if (!sets.length) return before;
    const res = await client.query(
      `UPDATE patients SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`, params);
    const after = rowToPatient(res.rows[0]);
    const changed = (p) => Object.fromEntries(Object.keys(data).filter((k) => k in p).map((k) => [k, p[k]]));
    await audit.record(client, { user, action: 'patient.update', entity: 'patient', entityId: id,
      before: changed(before), after: changed(after) });
    await outbox.enqueue(client, DomainEvents.PATIENT_UPDATED,
      { patientId: id, mrn: after.mrn, branchId: after.branchId });
    return after;
  }, user);
  outbox.notify();
  return updated;
}

const updatePatient = (id, data, user) => isDatabaseMock() ? updatePatientMem(id, data) : updatePatientDb(id, data, user);

// ---------------- Public API (DB when connected, in-memory fallback otherwise) ----------------

const registerPatient = (data, user) => isDatabaseMock() ? registerPatientMem(data, user) : registerPatientDb(data, user);
async function findPatients(query, user) {
  if (isDatabaseMock()) return findPatientsMem(query);
  const results = await findPatientsDb(query, user);
  await audit.recordAccess(user, results.map((p) => p.id), 'patient.search');
  return results;
}

async function getPatientById(id, user) {
  if (isDatabaseMock()) return getPatientByIdMem(id);
  const patient = await getPatientByIdDb(id, user);
  await audit.recordAccess(user, [patient.id], 'patient.view');
  return patient;
}

/**
 * Every column in the schema that points at a patient file, and what a merge does with it.
 *   move            — every row goes to the kept file
 *   one_per_patient — at most one row per patient: moved when the kept file has none, otherwise the
 *                     kept file's row wins and the duplicate's row stays on the old (merged) file
 *   keep            — a record of an event on that exact file (audit, access); it stays where it is
 *   self            — handled by the merge itself
 * test/patient-merge.test.js reads the schema and fails when a column is missing here, so a new table
 * with a patient_id (or a foreign key to patients) must be added to this list.
 */
const PATIENT_REFERENCES = {
  'visits.patient_id': { action: 'move' },
  'invoices.patient_id': { action: 'move' },
  'admissions.patient_id': { action: 'move' },
  'emr_notes.patient_id': { action: 'move' },
  'clinical_orders.patient_id': { action: 'move' },
  'appointments.patient_id': { action: 'move' },
  'lab_samples.patient_id': { action: 'move' },
  'lab_results.patient_id': { action: 'move' },
  'lab_report_links.patient_id': { action: 'move' },
  'radiology_reports.patient_id': { action: 'move' },
  'nursing_notes.patient_id': { action: 'move' },
  'patient_vitals.patient_id': { action: 'move' },
  'prescriptions.patient_id': { action: 'move' },
  'medication_administrations.patient_id': { action: 'move' },
  'er_tickets.patient_id': { action: 'move' },
  'surgeries.patient_id': { action: 'move' },
  'blood_units.issued_to': { action: 'move' },
  'emr_attachments.patient_id': { action: 'move' },
  'referrals.patient_id': { action: 'move' },
  'consents.patient_id': { action: 'move' },
  'quality_incidents.patient_id': { action: 'move' },
  'online_appointment_requests.patient_id': { action: 'move' },
  'pharmacy_sales.patient_id': { action: 'move' },
  'encounter_charges.patient_id': { action: 'move' },
  'doctor_share_lines.patient_id': { action: 'move' },
  'doctor_account_entries.patient_id': { action: 'move' },
  'patient_deposits.patient_id': { action: 'move' },
  'patient_messages.patient_id': { action: 'move' },
  // optional: tables added by other changes, skipped while they do not exist yet (see mergePatients)
  'blood_crossmatches.patient_id': { action: 'move', optional: true },
  'pharmacy_controlled_register.patient_id': { action: 'move', optional: true },
  'patient_contracts.patient_id': { action: 'one_per_patient' },
  'access_log.patient_id': { action: 'keep', reason: 'append-only record of who opened which file' },
  'break_glass_events.patient_id': { action: 'keep', reason: 'emergency access was granted to that file only' },
  'patient_merges.source_id': { action: 'keep', reason: 'the merge record itself' },
  'patient_merges.target_id': { action: 'keep', reason: 'the merge record itself' },
  'patients.merged_into': { action: 'self' }
};

/**
 * Merge a duplicate file (source) into the file to keep (target).
 * Moves every clinical and financial record, keeps both MRNs traceable, never deletes.
 */
async function mergePatients({ sourceId, targetId, reason }, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الدمج يحتاج قاعدة بيانات', 503);
  if (sourceId === targetId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يمكن دمج الملف في نفسه', 400);
  }
  const result = await withTransaction(async (client) => {
    // Lock in id order so two merges touching the same files cannot deadlock
    const isSuperAdmin = (user?.roles || []).includes('super_admin');
    const { rows } = await client.query(
      `SELECT * FROM patients
        WHERE id = ANY($1::int[]) AND ($2::boolean OR branch_id = $3)
        ORDER BY id FOR UPDATE`,
      [[sourceId, targetId], isSuperAdmin, Number(user?.branchId) || 1]);
    const source = rows.find((r) => r.id === sourceId);
    const target = rows.find((r) => r.id === targetId);
    if (!source || !target) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    if (!source.is_active || source.merged_into || !target.is_active || target.merged_into) {
      throw new AppError(ErrorCodes.CONFLICT, 'أحد الملفين مدموج أو غير نشط', 409);
    }
    // A patient can be admitted only once at a time; two live admissions must be settled by staff first.
    const { rows: liveAdmissions } = await client.query(
      `SELECT patient_id FROM admissions WHERE patient_id = ANY($1::int[]) AND status = 'active'`, [[sourceId, targetId]]);
    if (new Set(liveAdmissions.map((r) => r.patient_id)).size > 1) {
      throw new AppError(ErrorCodes.CONFLICT, 'الملفان عليهما دخول قائم؛ يجب خروج أحدهما قبل الدمج', 409);
    }
    const moved = {};
    const kept = {};
    const tables = [...new Set(Object.keys(PATIENT_REFERENCES).map((ref) => ref.split('.')[0]))];
    const { rows: present } = await client.query(
      'SELECT t FROM unnest($1::text[]) AS t WHERE to_regclass(t) IS NOT NULL', [tables]);
    const exists = new Set(present.map((r) => r.t));
    for (const [ref, rule] of Object.entries(PATIENT_REFERENCES)) {
      if (rule.action !== 'move' && rule.action !== 'one_per_patient') continue;
      const [table, column] = ref.split('.');
      if (!exists.has(table)) continue;
      if (rule.action === 'one_per_patient') {
        // The kept file's own row wins; the duplicate's row moves only when the kept file has none.
        const r = await client.query(
          `UPDATE ${table} SET ${column} = $1 WHERE ${column} = $2
              AND NOT EXISTS (SELECT 1 FROM ${table} WHERE ${column} = $1)`, [targetId, sourceId]);
        moved[table] = r.rowCount;
        const left = await client.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${column} = $1`, [sourceId]);
        if (left.rows[0].n) kept[table] = left.rows[0].n;
        continue;
      }
      const r = await client.query(`UPDATE ${table} SET ${column} = $1 WHERE ${column} = $2`, [targetId, sourceId]);
      moved[table] = r.rowCount;
    }
    // Allergies, chronic conditions and current medications are safety data: the kept file gets the
    // union of both. Blanks on the kept file (national ID, kept encrypted, blood type, birth date…) are
    // filled from the source; nothing the kept file already has is overwritten.
    await client.query(
      `UPDATE patients SET allergies = ARRAY(SELECT DISTINCT unnest(allergies || $2::text[])),
         chronic_conditions = ARRAY(SELECT DISTINCT unnest(COALESCE(chronic_conditions, '{}') || $6::text[])),
         current_medications = ARRAY(SELECT DISTINCT unnest(COALESCE(current_medications, '{}') || $7::text[])),
         national_id_enc = COALESCE(national_id_enc, $3),
         national_id_bidx = COALESCE(national_id_bidx, $4),
         national_id = COALESCE(national_id, $5),
         blood_type = COALESCE(blood_type, $8),
         date_of_birth = COALESCE(date_of_birth, $9),
         gender = COALESCE(gender, $10),
         phone = COALESCE(phone, $11),
         address = COALESCE(address, $12),
         emergency_contact_name = CASE WHEN emergency_contact_name IS NULL AND emergency_contact_phone IS NULL
                                       THEN $13 ELSE emergency_contact_name END,
         emergency_contact_phone = CASE WHEN emergency_contact_name IS NULL AND emergency_contact_phone IS NULL
                                        THEN $14 ELSE emergency_contact_phone END,
         emergency_contact_relation = CASE WHEN emergency_contact_name IS NULL AND emergency_contact_phone IS NULL
                                           THEN $15 ELSE emergency_contact_relation END,
         updated_at = NOW() WHERE id = $1`,
      [targetId, source.allergies || [], source.national_id_enc, source.national_id_bidx, source.national_id,
        source.chronic_conditions || [], source.current_medications || [], source.blood_type, source.date_of_birth,
        source.gender, source.phone, source.address, source.emergency_contact_name, source.emergency_contact_phone,
        source.emergency_contact_relation]);
    await client.query(
      `UPDATE patients SET is_active = false, merged_into = $2, merged_at = NOW(), merged_by = $3, updated_at = NOW()
       WHERE id = $1`, [sourceId, targetId, Number.isInteger(user?.id) ? user.id : null]);
    // Files that were already merged into the source now point at the target
    await client.query('UPDATE patients SET merged_into = $2 WHERE merged_into = $1', [sourceId, targetId]);
    await client.query(
      `INSERT INTO patient_merges (source_id, target_id, source_mrn, target_mrn, reason, moved, merged_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [sourceId, targetId, source.mrn, target.mrn, reason, JSON.stringify(moved),
        Number.isInteger(user?.id) ? user.id : null, user?.branchId ?? null]);
    await audit.record(client, { user, action: 'patient.merge', entity: 'patient', entityId: targetId,
      before: { sourceId, sourceMrn: source.mrn }, after: { targetId, targetMrn: target.mrn, moved, kept, reason } });
    await outbox.enqueue(client, DomainEvents.PATIENT_MERGED, {
      sourceId, targetId, sourceMrn: source.mrn, targetMrn: target.mrn });
    return { sourceId, targetId, sourceMrn: source.mrn, targetMrn: target.mrn, moved, kept };
  }, user);
  outbox.notify();
  logger.info('Patients merged', { sourceMrn: result.sourceMrn, targetMrn: result.targetMrn });
  return result;
}

/**
 * Wristband / file-cover codes. They carry the MRN only, never personal data.
 */
async function getPatientCard(id, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الباركود يحتاج قاعدة بيانات', 503);
  const bwip = require('bwip-js');
  const patient = await getPatientByIdDb(id, user);
  await audit.recordAccess(user, [patient.id], 'patient.card');
  return {
    mrn: patient.mrn,
    fullName: patient.fullName,
    barcodeSvg: bwip.toSVG({ bcid: 'code128', text: patient.mrn, scale: 2, height: 12, includetext: true, textxalign: 'center' }),
    qrSvg: bwip.toSVG({ bcid: 'qrcode', text: patient.mrn, scale: 3 })
  };
}


/**
 * Unified patient profile for the patient file screen: header facts, safety flags, money owed,
 * what is happening now (admission, next appointment) and one timeline of everything.
 * Clinical content (notes, results, diagnoses, vitals) is returned only to users who may read
 * the medical record; front-desk users still see visits, appointments and invoices.
 */
const { hasPermission } = require('../../../../../packages/shared/roles');
const can = (user, perm) => hasPermission(user?.roles || [], perm) || (user?.tempPermissions || []).includes(perm);
const { canSeePrices } = require('../../../../../packages/shared/roles');

function ageOf(dob, now = new Date()) {
  if (!dob) return null;
  const d = new Date(dob);
  if (Number.isNaN(d.getTime())) return null;
  let years = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) years -= 1;
  if (years >= 2) return { years, label: `${years} سنة` };
  const months = Math.max(0, years * 12 + m - (now.getDate() < d.getDate() ? 1 : 0));
  return { years, months, label: `${months} شهر` };
}

const VISIT_STATUS = { open: 'مفتوحة', closed: 'مغلقة', completed: 'مكتملة', cancelled: 'ملغاة', waiting: 'انتظار' };
const INVOICE_STATUS = { draft: 'مسودة', sent: 'بانتظار الخزينة', approved: 'معتمدة', partial: 'مدفوعة جزئياً', paid: 'مسددة', voided: 'ملغاة', returned: 'مرتجعة', cancelled: 'ملغاة' };
const LAB_STATUS = { pending: 'قيد التنفيذ', entered: 'بانتظار الاعتماد', verified: 'معتمدة', corrected: 'مصححة' };
const APPT_STATUS = { booked: 'محجوز', checked_in: 'حضر', cancelled: 'ملغي', no_show: 'لم يحضر' };

async function getTimeline(id, user) {
  if (isDatabaseMock()) return { patient: await getPatientByIdMem(id), events: [], summary: {} };
  const patient = await getPatientByIdDb(id, user);
  await audit.recordAccess(user, [patient.id], 'patient.timeline');
  const pid = patient.id;
  const branch = user?.branchId || 1;
  // Notes, results, vitals and attachments follow the care relationship, as in the EMR itself.
  const clinical = can(user, 'emr:read')
    && await withUserContext(user, (client) => require('../emr/emr.service').hasClinicalAccess(client, pid, user));
  // Invoices, amounts and what the patient owes are for reception and the accounts side only.
  const financial = canSeePrices(user?.roles);
  const none = { rows: [] };
  const q = (client, sql, params) => client.query(sql, params);

  const [visits, notes, labs, rads, invoices, admissions, attachments, appts, sales, nursing, owed, clinicVitals] =
    await withUserContext(user, async (client) => Promise.all([
      q(client, `SELECT id, visit_number, specialty, status, visit_type, opened_at, closed_at, queue_number
                   FROM visits WHERE patient_id = $1 ORDER BY opened_at DESC LIMIT 60`, [pid]),
      clinical ? q(client, `SELECT n.id, n.visit_id, n.chief_complaint, n.diagnosis, n.plan, n.specialty, n.created_at,
                                   u.full_name AS doctor_name
                              FROM emr_notes n LEFT JOIN users u ON u.id = n.doctor_id
                             WHERE n.patient_id = $1 AND n.is_active = true ORDER BY n.created_at DESC LIMIT 60`, [pid]) : none,
      clinical ? q(client, `SELECT id, visit_id, tests, status, critical, entered_at, verified_at
                              FROM lab_results WHERE patient_id = $1 ORDER BY entered_at DESC LIMIT 60`, [pid]) : none,
      clinical ? q(client, `SELECT id, visit_id, modality, body_part, impression, status, reported_at
                              FROM radiology_reports WHERE patient_id = $1 ORDER BY reported_at DESC LIMIT 40`, [pid]) : none,
      financial ? q(client, `SELECT id, invoice_number, total, paid_amount, status, created_at, company_share, patient_share, contract_id
                   FROM invoices WHERE patient_id = $1 AND branch_id = $2 ORDER BY created_at DESC LIMIT 60`, [pid, branch]) : none,
      q(client, `SELECT a.id, a.ward, a.diagnosis, a.status, a.admitted_at, a.discharged_at, b.code AS bed_code, b.room_name
                   FROM admissions a LEFT JOIN beds b ON b.id = a.bed_id
                  WHERE a.patient_id = $1 ORDER BY a.admitted_at DESC LIMIT 20`, [pid]),
      clinical ? q(client, `SELECT id, file_name, content_type, description, created_at
                              FROM emr_attachments WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 30`, [pid]) : none,
      q(client, `SELECT a.id, a.specialty, a.scheduled_at, a.status, u.full_name AS doctor_name
                   FROM appointments a LEFT JOIN users u ON u.id = a.doctor_id
                  WHERE a.patient_id = $1 ORDER BY a.scheduled_at DESC LIMIT 40`, [pid]),
      q(client, `SELECT s.id, s.invoice_number, s.total, s.status, s.created_at,
                        COALESCE((SELECT json_agg(ii.name ORDER BY si.id) FROM pharmacy_sale_items si JOIN inventory_items ii ON ii.id = si.item_id WHERE si.sale_id = s.id), '[]') AS items
                   FROM pharmacy_sales s WHERE s.patient_id = $1 ORDER BY s.created_at DESC LIMIT 40`, [pid]),
      clinical ? q(client, `SELECT id, note, vitals, created_at FROM nursing_notes
                             WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 30`, [pid]) : none,
      financial ? q(client, `SELECT COALESCE(SUM(GREATEST(COALESCE(patient_share, total) - credited_amount - COALESCE(paid_amount, 0), 0)), 0)::numeric AS due
                   FROM invoices WHERE patient_id = $1 AND branch_id = $2 AND status IN ('sent', 'approved', 'partial', 'returned')`, [pid, branch]) : none,
      clinical ? q(client, `SELECT vitals, recorded_at FROM patient_vitals
                             WHERE patient_id = $1 ORDER BY recorded_at DESC LIMIT 1`, [pid]) : none
    ]));

  const events = [];
  const push = (e) => { if (e.at) events.push(e); };
  for (const v of visits.rows) {
    push({ type: 'visit', at: v.opened_at, id: v.id, title: `زيارة ${v.specialty || ''}`.trim(),
      detail: [v.visit_number, VISIT_STATUS[v.status] || v.status, v.queue_number ? `دور ${v.queue_number}` : null].filter(Boolean).join(' · ') });
  }
  for (const n of notes.rows) {
    const dx = (n.diagnosis || []).filter(Boolean);
    push({ type: 'note', at: n.created_at, id: n.id, visitId: n.visit_id,
      title: dx.length ? `تشخيص: ${dx.slice(0, 2).join('، ')}` : `كشف ${n.specialty || ''}`.trim(),
      detail: [n.chief_complaint, n.plan].filter(Boolean).join(' — ').slice(0, 220),
      by: n.doctor_name || null });
  }
  for (const l of labs.rows) {
    const tests = Array.isArray(l.tests) ? l.tests : [];
    const names = tests.map((x) => x?.name || x?.code || (typeof x === 'string' ? x : null)).filter(Boolean);
    const abnormal = tests.filter((x) => x && x.flag && !['N', 'normal', ''].includes(String(x.flag))).length;
    push({ type: 'lab', at: l.verified_at || l.entered_at, id: l.id, critical: !!l.critical,
      title: `تحليل: ${names.slice(0, 3).join('، ') || '#' + l.id}${names.length > 3 ? ` +${names.length - 3}` : ''}`,
      detail: [LAB_STATUS[l.status] || l.status, l.critical ? 'نتيجة حرجة' : null, abnormal ? `${abnormal} خارج المعدل` : null].filter(Boolean).join(' · ') });
  }
  for (const r of rads.rows) {
    push({ type: 'radiology', at: r.reported_at, id: r.id,
      title: `أشعة ${r.modality || ''}${r.body_part ? ' — ' + r.body_part : ''}`.trim(),
      detail: r.impression ? String(r.impression).slice(0, 200) : (r.status || '') });
  }
  for (const inv of invoices.rows) {
    push({ type: 'invoice', at: inv.created_at, id: inv.id, amount: Number(inv.total),
      title: `فاتورة ${inv.invoice_number}`,
      detail: [INVOICE_STATUS[inv.status] || inv.status, inv.contract_id ? 'تعاقد' : null].filter(Boolean).join(' · '),
      status: inv.status });
  }
  for (const a of admissions.rows) {
    push({ type: 'admission', at: a.admitted_at, id: a.id, title: `دخول ${a.ward || ''}`.trim(),
      detail: [a.bed_code ? `سرير ${a.bed_code}` : null, clinical ? a.diagnosis : null, a.discharged_at ? 'خرج' : 'مقيم حالياً'].filter(Boolean).join(' · ') });
  }
  for (const f of attachments.rows) {
    push({ type: 'attachment', at: f.created_at, id: f.id, title: `مرفق: ${f.file_name}`, detail: f.description || '' });
  }
  for (const a of appts.rows) {
    push({ type: 'appointment', at: a.scheduled_at, id: a.id, title: `موعد ${a.specialty || ''}`.trim(),
      detail: [a.doctor_name, APPT_STATUS[a.status] || a.status].filter(Boolean).join(' · ') });
  }
  for (const s of sales.rows) {
    const items = Array.isArray(s.items) ? s.items : [];
    push({ type: 'pharmacy', at: s.created_at, id: s.id, amount: financial ? Number(s.total) : null,
      title: `صيدلية ${s.invoice_number || ''}`.trim(),
      detail: items.slice(0, 4).join('، ') + (items.length > 4 ? ` +${items.length - 4}` : '') + (s.status === 'voided' ? ' · ملغاة' : '') });
  }
  for (const n of nursing.rows) {
    push({ type: 'nursing', at: n.created_at, id: n.id, title: 'ملاحظة تمريض', detail: String(n.note || '').slice(0, 200) });
  }
  const now = Date.now();
  const past = events.filter((e) => new Date(e.at).getTime() <= now || e.type !== 'appointment');
  past.sort((a, b) => new Date(b.at) - new Date(a.at));

  const upcoming = appts.rows
    .filter((a) => new Date(a.scheduled_at).getTime() > now && a.status === 'booked')
    .sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at))
    .map((a) => ({ id: a.id, at: a.scheduled_at, specialty: a.specialty, doctor: a.doctor_name, status: a.status }));
  const current = admissions.rows.find((a) => !a.discharged_at && a.status !== 'discharged');
  const nursingVitals = nursing.rows.find((n) => n.vitals && Object.keys(n.vitals).length);
  const clinicLatest = clinicVitals.rows[0];
  const latestVitals = clinicLatest && (!nursingVitals || new Date(clinicLatest.recorded_at) >= new Date(nursingVitals.created_at))
    ? { created_at: clinicLatest.recorded_at, vitals: clinicLatest.vitals }
    : nursingVitals;
  const diagnoses = [];
  for (const n of notes.rows) for (const d of n.diagnosis || []) if (d && !diagnoses.includes(d)) diagnoses.push(d);
  const lastVisit = visits.rows[0] || null;

  return {
    patient: { ...patient, age: ageOf(patient.dateOfBirth) },
    clinical,
    financial,
    header: {
      outstanding: financial ? Number(owed.rows[0]?.due || 0) : null,
      lastVisitAt: lastVisit ? lastVisit.opened_at : null,
      nextAppointment: upcoming[0] || null,
      admission: current ? { id: current.id, ward: current.ward, bed: current.bed_code, room: current.room_name, since: current.admitted_at } : null,
      criticalResults: labs.rows.filter((l) => l.critical).length,
      diagnoses: diagnoses.slice(0, 8),
      vitals: latestVitals ? { at: latestVitals.created_at, values: latestVitals.vitals } : null
    },
    summary: {
      visits: visits.rows.length, notes: notes.rows.length, labs: labs.rows.length, radiology: rads.rows.length,
      invoices: financial ? invoices.rows.length : null, admissions: admissions.rows.length, attachments: attachments.rows.length,
      appointments: appts.rows.length, pharmacy: sales.rows.length
    },
    upcoming,
    events: past.slice(0, 200),
    visits: visits.rows,
    invoices: invoices.rows,
    attachments: attachments.rows
  };
}

module.exports = {
  mergePatients,
  PATIENT_REFERENCES,
  getPatientCard,
  registerPatient,
  findPatients,
  getPatientById,
  updatePatient,
  getTimeline
};

