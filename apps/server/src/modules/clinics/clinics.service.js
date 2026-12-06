/**
 * Clinics Service
 * Specialty templates remain workflow metadata; specialty labels come from the DB catalog.
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withUserContext } = require('../../core/db/pool');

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

async function listSpecialtyCatalog(user) {
  if (isDatabaseMock()) return [];
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT s.code, s.name_ar, s.name_en, s.sort_order, s.is_active,
              COALESCE(array_agg(a.alias_text ORDER BY a.alias_text)
                FILTER (WHERE a.alias_text IS NOT NULL), ARRAY[]::varchar[]) AS aliases
         FROM medical_specialties s
         LEFT JOIN medical_specialty_aliases a ON a.specialty_code = s.code
        WHERE s.is_active = true
        GROUP BY s.code
        ORDER BY s.sort_order, s.name_ar`
    );
    return rows.map((r) => ({
      code: r.code,
      nameAr: r.name_ar,
      nameEn: r.name_en,
      sortOrder: r.sort_order,
      isActive: r.is_active,
      aliases: r.aliases || []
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

module.exports = {
  getTemplate,
  listSpecialties,
  listSpecialtyCatalog,
  listClinics,
  getClinicById,
  specialtyTemplates
};
