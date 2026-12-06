/**
 * Clinics Service
 * Phase 3 - Specialty templates + clinic configuration
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');

// Specialty templates (from plan: قالب كشف لكل تخصص)
const specialtyTemplates = {
  'باطنة': {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan'],
    commonDiagnoses: ['التهاب حلق', 'ارتفاع ضغط', 'سكري', 'نزلة شعبية'],
    defaultOrders: ['CBC', 'RBS']
  },
  'أطفال': {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan', 'vaccination'],
    commonDiagnoses: ['التهاب أذن وسطى', 'نزلات معوية', 'حساسية صدر'],
    defaultOrders: ['CBC']
  },
  'نساء وتوليد': {
    sections: ['chiefComplaint', 'history', 'examination', 'obstetricHistory', 'diagnosis', 'plan'],
    commonDiagnoses: ['متابعة حمل', 'التهاب مهبلي'],
    defaultOrders: ['US Pelvis', 'BHCG']
  },
  'عظام': {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan'],
    commonDiagnoses: ['التهاب مفاصل', 'إصابة رياضية', 'انزلاق غضروفي'],
    defaultOrders: ['X-Ray']
  },
  'جلدية': {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan'],
    commonDiagnoses: ['إكزيما', 'حبوب شباب', 'صدفية'],
    defaultOrders: []
  },
  'جراحة': {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan'],
    commonDiagnoses: ['زائدة دودية', 'فتق'],
    defaultOrders: []
  },
  'عام': {
    sections: ['chiefComplaint', 'history', 'examination', 'diagnosis', 'plan'],
    commonDiagnoses: [],
    defaultOrders: []
  }
};

const clinics = [
  { id: 'cli_01', name: 'العيادة الباطنية', specialty: 'باطنة', floor: 1 },
  { id: 'cli_02', name: 'عيادة الأطفال', specialty: 'أطفال', floor: 1 },
  { id: 'cli_03', name: 'عيادة النساء', specialty: 'نساء وتوليد', floor: 2 },
  { id: 'cli_04', name: 'عيادة العظام', specialty: 'عظام', floor: 2 },
  { id: 'cli_05', name: 'عيادة الجلدية', specialty: 'جلدية', floor: 1 },
  { id: 'cli_06', name: 'عيادة الجراحة', specialty: 'جراحة', floor: 2 }
];

function getTemplate(specialty) {
  return specialtyTemplates[specialty] || specialtyTemplates['عام'];
}

function listSpecialties() {
  // Single source of truth for specialty names used across HR, prices, schedules, reception
  const fromTemplates = Object.keys(specialtyTemplates);
  const fromClinics = clinics.map((c) => c.specialty);
  return [...new Set([...fromTemplates, ...fromClinics].filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'ar'));
}

function listClinics() {
  return clinics;
}

function getClinicById(id) {
  const clinic = clinics.find(c => c.id === id);
  if (!clinic) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'العيادة غير موجودة', 404);
  }
  return {
    ...clinic,
    template: getTemplate(clinic.specialty)
  };
}

module.exports = {
  getTemplate,
  listSpecialties,
  listClinics,
  getClinicById,
  specialtyTemplates
};
