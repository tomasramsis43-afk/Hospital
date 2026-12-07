/**
 * Clinics Service
 * Specialty templates remain workflow metadata; specialty labels come from the DB catalog.
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withUserContext, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const specialtyTemplates = {
  INTERNAL_MEDICINE: {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan'],
    commonDiagnoses: ['التهاب حلق', 'ارتفاع ضغط', 'سكري', 'نزلة شعبية'],
    defaultOrders: ['CBC', 'RBS']
  },
  PEDIATRICS: {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan', 'vaccination'],
    commonDiagnoses: ['التهاب أذن وسطى', 'نزلات معوية', 'حساسية صدر'],
    defaultOrders: ['CBC']
  },
  OBSTETRICS_GYNECOLOGY: {
    sections: ['chiefComplaint', 'history', 'examination', 'obstetricHistory', 'diagnosis', 'plan'],
    commonDiagnoses: ['متابعة حمل', 'التهاب مهبلي'],
    defaultOrders: ['US Pelvis', 'BHCG']
  },
  ORTHOPEDICS: {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan'],
    commonDiagnoses: ['التهاب مفاصل', 'إصابة رياضية', 'انزلاق غضروفي'],
    defaultOrders: ['X-Ray']
  },
  DERMATOLOGY: {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan'],
    commonDiagnoses: ['إكزيما', 'حبوب شباب', 'صدفية'],
    defaultOrders: []
  },
  SURGERY: {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan'],
    commonDiagnoses: ['زائدة دودية', 'فتق'],
    defaultOrders: []
  },
  GENERAL: {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan'],
    commonDiagnoses: [],
    defaultOrders: []
  }
};

// Offline fallback (mock DB mode only). The source of truth is the `clinics` table (migration 0045).
const MOCK_CLINICS = [
  { id: 'cli_01', name_ar: 'العيادة الباطنية', specialty_code: 'INTERNAL_MEDICINE', floor: 1 },
  { id: 'cli_02', name_ar: 'عيادة الأطفال', specialty_code: 'PEDIATRICS', floor: 1 }
];

function getTemplate(specialtyCode) {
  return specialtyTemplates[specialtyCode] || specialtyTemplates.GENERAL;
}

async function listSpecialtyCatalog(user, { includeInactive = false } = {}) {
  if (isDatabaseMock()) return [];
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT s.code, s.name_ar, s.name_en, s.sort_order, s.is_active,
              COALESCE(array_agg(DISTINCT a.alias_text) FILTER (WHERE a.alias_text IS NOT NULL), ARRAY[]::varchar[]) AS aliases,
              (SELECT COUNT(DISTINCT esa.employee_id)::int
                 FROM employee_specialty_assignments esa
                 JOIN employees e ON e.id = esa.employee_id AND e.is_active AND e.is_doctor
                WHERE esa.specialty_code = s.code) AS doctor_count
         FROM medical_specialties s
         LEFT JOIN medical_specialty_aliases a ON a.specialty_code = s.code
        WHERE ($1::boolean OR s.is_active = true)
        GROUP BY s.code
        ORDER BY s.sort_order, s.name_ar`, [includeInactive]);
    return rows.map((r) => ({
      code: r.code,
      nameAr: r.name_ar,
      nameEn: r.name_en,
      sortOrder: r.sort_order,
      isActive: r.is_active,
      aliases: (r.aliases || []).sort(),
      doctorCount: r.doctor_count
    }));
  });
}

// Preserve the existing API contract while sourcing its values from the catalog.
async function listSpecialties(user) {
  return (await listSpecialtyCatalog(user)).map((specialty) => specialty.nameAr);
}

async function loadClinics(user, id = null) {
  if (isDatabaseMock()) return MOCK_CLINICS.filter((c) => !id || c.id === id).map((c) => ({ ...c, specialty_name: null, room: null }));
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT c.id, c.name_ar, c.specialty_code, c.floor, c.room, s.name_ar AS specialty_name
         FROM clinics c JOIN medical_specialties s ON s.code = c.specialty_code
        WHERE c.is_active = true AND ($1::text IS NULL OR c.id = $1::text)
        ORDER BY c.id`, [id]);
    return rows;
  });
}

function toClinic(c) {
  return {
    id: c.id,
    name: c.name_ar,
    specialty: c.specialty_name || null,
    specialtyCode: c.specialty_code,
    floor: c.floor,
    room: c.room || null,
    template: getTemplate(c.specialty_code)
  };
}

async function listClinics(user) {
  return (await loadClinics(user)).map(toClinic);
}

async function getClinicById(id, user) {
  const rows = await loadClinics(user, id);
  if (!rows.length) throw new AppError(ErrorCodes.NOT_FOUND, 'العيادة غير موجودة', 404);
  return toClinic(rows[0]);
}

/**
 * Catalog administration. The Arabic name is the key legacy text columns still carry,
 * so it is never renamed: a specialty is retired with is_active = false, and spelling
 * variants are added as aliases.
 */
const catalogRow = (r) => ({ code: r.code, nameAr: r.name_ar, nameEn: r.name_en, sortOrder: r.sort_order, isActive: r.is_active });

async function createSpecialty({ nameAr, nameEn = null, sortOrder }, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الكتالوج يحتاج قاعدة بيانات', 503);
  const name = String(nameAr || '').trim();
  if (!name) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اسم التخصص مطلوب', 400, { fields: ['nameAr'] });
  return withTransaction(async (client) => {
    // an existing name or alias (spelling variants included) means it is already there
    const dup = await client.query('SELECT resolve_specialty_code($1) AS code', [name]);
    if (dup.rows[0].code) throw new AppError(ErrorCodes.CONFLICT, 'هذا التخصص (أو مرادف له) موجود في الكتالوج', 409);
    // the order is automatic: when none is given the new specialty goes after the last one
    const order = Number.isInteger(sortOrder) ? sortOrder
      : (await client.query('SELECT LEAST(COALESCE(MAX(sort_order), 0) + 10, 32000) AS next FROM medical_specialties')).rows[0].next;
    const { rows } = await client.query(
      `INSERT INTO medical_specialties (code, name_ar, name_en, sort_order)
       VALUES ('SP_' || UPPER(SUBSTRING(MD5($1) FROM 1 FOR 12)), $1, $2, $3) RETURNING *`,
      [name, nameEn || null, order]);
    await audit.record(client, { user, action: 'specialty.create', entity: 'medical_specialty', entityId: rows[0].code,
      after: catalogRow(rows[0]) });
    return catalogRow(rows[0]);
  }, user);
}

async function updateSpecialty(code, { nameEn, sortOrder, isActive }, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الكتالوج يحتاج قاعدة بيانات', 503);
  return withTransaction(async (client) => {
    const cur = await client.query('SELECT * FROM medical_specialties WHERE code = $1 FOR UPDATE', [code]);
    if (!cur.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'التخصص غير موجود', 404);
    const before = cur.rows[0];
    if (isActive === false && before.is_active) {
      const used = await client.query(
        `SELECT (SELECT COUNT(*) FROM clinic_schedules WHERE specialty_code = $1 AND is_active)::int AS schedules,
                (SELECT COUNT(*) FROM appointments WHERE specialty_code = $1 AND status = 'booked' AND scheduled_at >= NOW())::int AS appts`, [code]);
      const { schedules, appts } = used.rows[0];
      if (schedules || appts) {
        throw new AppError(ErrorCodes.CONFLICT,
          `لا يمكن تعطيل التخصص: عليه ${schedules} جدول عيادة نشط و${appts} موعد قادم`, 409, { schedules, appts });
      }
    }
    const { rows } = await client.query(
      `UPDATE medical_specialties SET name_en = $2, sort_order = $3, is_active = $4, updated_at = NOW()
        WHERE code = $1 RETURNING *`,
      [code, nameEn !== undefined ? (nameEn || null) : before.name_en,
        sortOrder !== undefined ? sortOrder : before.sort_order,
        isActive !== undefined ? isActive : before.is_active]);
    await audit.record(client, { user, action: 'specialty.update', entity: 'medical_specialty', entityId: code,
      before: catalogRow(before), after: catalogRow(rows[0]) });
    return catalogRow(rows[0]);
  }, user);
}

async function addAlias(code, alias, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الكتالوج يحتاج قاعدة بيانات', 503);
  const text = String(alias || '').trim();
  if (!text) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المرادف مطلوب', 400, { fields: ['alias'] });
  return withTransaction(async (client) => {
    const cur = await client.query('SELECT code FROM medical_specialties WHERE code = $1', [code]);
    if (!cur.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'التخصص غير موجود', 404);
    const dup = await client.query('SELECT resolve_specialty_code($1) AS code', [text]);
    if (dup.rows[0].code) {
      throw new AppError(ErrorCodes.CONFLICT,
        dup.rows[0].code === code ? 'المرادف موجود مسبقاً لهذا التخصص' : 'هذا الاسم مستخدم لتخصص آخر', 409);
    }
    await client.query('INSERT INTO medical_specialty_aliases (alias_text, specialty_code) VALUES ($1, $2)', [text, code]);
    await audit.record(client, { user, action: 'specialty.alias', entity: 'medical_specialty', entityId: code, after: { alias: text } });
    return { code, alias: text };
  }, user);
}

module.exports = {
  getTemplate,
  listSpecialties,
  listSpecialtyCatalog,
  createSpecialty,
  updateSpecialty,
  addAlias,
  listClinics,
  getClinicById,
  specialtyTemplates
};
