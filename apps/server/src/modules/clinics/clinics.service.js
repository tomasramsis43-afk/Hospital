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

// Clinics reference stable catalog codes, not a second copy of specialty labels.
const clinics = [
  { id: 'cli_01', name: 'العيادة الباطنية', specialtyCode: 'INTERNAL_MEDICINE', floor: 1 },
  { id: 'cli_02', name: 'عيادة الأطفال', specialtyCode: 'PEDIATRICS', floor: 1 },
  { id: 'cli_03', name: 'عيادة النساء', specialtyCode: 'OBSTETRICS_GYNECOLOGY', floor: 2 },
  { id: 'cli_04', name: 'عيادة العظام', specialtyCode: 'ORTHOPEDICS', floor: 2 },
  { id: 'cli_05', name: 'عيادة الجلدية', specialtyCode: 'DERMATOLOGY', floor: 1 },
  { id: 'cli_06', name: 'عيادة الجراحة', specialtyCode: 'SURGERY', floor: 2 }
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

async function listClinics(user) {
  const catalog = await listSpecialtyCatalog(user);
  const nameByCode = new Map(catalog.map((item) => [item.code, item.nameAr]));
  return clinics.map((clinic) => ({
    id: clinic.id,
    name: clinic.name,
    specialty: nameByCode.get(clinic.specialtyCode) || null,
    floor: clinic.floor,
    template: getTemplate(clinic.specialtyCode)
  }));
}

async function getClinicById(id, user) {
  const clinic = clinics.find((item) => item.id === id);
  if (!clinic) throw new AppError(ErrorCodes.NOT_FOUND, 'العيادة غير موجودة', 404);
  const catalog = await listSpecialtyCatalog(user);
  const specialty = catalog.find((item) => item.code === clinic.specialtyCode);
  return {
    id: clinic.id,
    name: clinic.name,
    specialty: specialty?.nameAr || null,
    floor: clinic.floor,
    template: getTemplate(clinic.specialtyCode)
  };
}

module.exports = {
  getTemplate,
  listSpecialties,
  listSpecialtyCatalog,
  listClinics,
  getClinicById,
  specialtyTemplates
};
