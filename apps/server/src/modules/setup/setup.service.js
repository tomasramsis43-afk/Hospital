/**
 * Operational setup checklist — links specialties, HR doctors, clinic prices, schedules.
 */
const { isDatabaseMock, getPool, withUserContext, withTransaction } = require('../../core/db/pool');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const clinics = require('../clinics/clinics.service');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الإعداد يحتاج قاعدة بيانات', 503);
}

const DEFAULT_CLINIC_PRICES = {
  exam: 150,
  consultation: 100
};

async function checklist(user) {
  requireDb();
  const specialties = await clinics.listSpecialties(user);
  return withUserContext(user, async (client) => {
    const branch = branchOf(user);
    const doctors = await client.query(
      `SELECT (
          (SELECT COUNT(*) FROM employees WHERE branch_id = $1 AND is_active = true AND is_doctor = true)
          + (SELECT COUNT(*) FROM users WHERE is_active = true AND 'doctor' = ANY(roles))
        )::int AS n`, [branch]);
    const doctorsWithSpec = await client.query(
      `SELECT (
          (SELECT COUNT(*) FROM employees WHERE branch_id = $1 AND is_active = true AND is_doctor = true
             AND cardinality(COALESCE(specialties, ARRAY[]::text[])) > 0)
          + (SELECT COUNT(*) FROM users WHERE is_active = true AND 'doctor' = ANY(roles)
             AND cardinality(COALESCE(specialties, ARRAY[]::text[])) > 0)
        )::int AS n`, [branch]);
    const clinicServices = await client.query(
      `SELECT COUNT(*)::int AS n FROM services
        WHERE branch_id = $1 AND is_active = true AND category = 'clinic'`, [branch]);
    const schedules = await client.query(
      `SELECT COUNT(*)::int AS n FROM clinic_schedules
        WHERE branch_id = $1 AND is_active = true`, [branch]);
    const bySpecialty = await client.query(
      `SELECT specialty, COUNT(*)::int AS n FROM services
        WHERE branch_id = $1 AND is_active = true AND category = 'clinic' AND specialty IS NOT NULL
        GROUP BY specialty ORDER BY specialty`, [branch]);

    const steps = [
      {
        id: 'specialties',
        title: 'التخصصات',
        done: specialties.length > 0,
        detail: `${specialties.length} تخصص معرّف في النظام`,
        link: '/screens/setup/',
        action: 'مرجع موحّد لكل الشاشات'
      },
      {
        id: 'doctors',
        title: 'الأطباء',
        done: (doctors.rows[0].n || 0) > 0,
        detail: `${doctors.rows[0].n} طبيب نشط · ${doctorsWithSpec.rows[0].n} بتخصصات`,
        link: '/screens/hr/',
        action: 'من الإعدادات (حساب بدور doctor) أو الموارد البشرية مع التخصصات'
      },
      {
        id: 'prices',
        title: 'أسعار الكشف والاستشارة',
        done: (clinicServices.rows[0].n || 0) > 0,
        detail: `${clinicServices.rows[0].n} خدمة عيادة`,
        link: '/screens/services/',
        action: 'خدمة لكل تخصص (كشف + استشارة) أو استخدم «تهيئة الأسعار»'
      },
      {
        id: 'schedules',
        title: 'جداول العيادات الأسبوعية',
        done: (schedules.rows[0].n || 0) > 0,
        detail: `${schedules.rows[0].n} قالب دوام نشط`,
        link: '/screens/clinic-schedules/',
        action: 'خصص يوم ووقت لكل طبيب'
      },
      {
        id: 'reception',
        title: 'الاستقبال جاهز',
        done: (doctors.rows[0].n || 0) > 0 && (clinicServices.rows[0].n || 0) > 0,
        detail: 'حجز مواعيد وإرسال كشوفات للخزنة',
        link: '/screens/reception/',
        action: 'مريض ← تخصص ← طبيب ← إرسال أو حجز'
      }
    ];
    const ready = steps.filter((s) => s.id !== 'schedules').every((s) => s.done);
    return {
      ready,
      specialties,
      specialtyServiceCounts: bySpecialty.rows.map((r) => ({ specialty: r.specialty, count: r.n })),
      counts: {
        doctors: doctors.rows[0].n,
        doctorsWithSpecialties: doctorsWithSpec.rows[0].n,
        clinicServices: clinicServices.rows[0].n,
        schedules: schedules.rows[0].n
      },
      steps
    };
  });
}

/** Create exam + consultation clinic services for every specialty missing them */
async function seedClinicServices(user, { priceExam = DEFAULT_CLINIC_PRICES.exam, priceConsult = DEFAULT_CLINIC_PRICES.consultation } = {}) {
  requireDb();
  const specialties = await clinics.listSpecialties(user);
  return withTransaction(async (client) => {
    const branch = branchOf(user);
    let created = 0;
    let skipped = 0;
    for (const specialty of specialties) {
      for (const [visitKind, price, label] of [
        ['exam', priceExam, 'كشف'],
        ['consultation', priceConsult, 'استشارة']
      ]) {
        const code = `CLINIC-${specialty}-${visitKind}`.replace(/\s+/g, '-').slice(0, 40);
        const exists = await client.query(
          `SELECT id FROM services WHERE branch_id = $1 AND category = 'clinic'
             AND specialty = $2 AND visit_kind = $3 AND is_active = true LIMIT 1`,
          [branch, specialty, visitKind]);
        if (exists.rows[0]) { skipped += 1; continue; }
        await client.query(
          `INSERT INTO services (code, name_ar, name_en, category, price, specialty, branch_id, created_by, visit_kind, is_active)
           VALUES ($1,$2,$3,'clinic',$4,$5,$6,$7,$8,true)`,
          [code, `${label} ${specialty}`, `${label} ${specialty}`, price, specialty, branch, user?.id || null, visitKind]);
        created += 1;
      }
    }
    await audit.record(client, {
      user, action: 'setup.seed_clinic_services', entity: 'service', entityId: null,
      after: { created, skipped, specialties: specialties.length }
    });
    return { created, skipped, specialties: specialties.length, priceExam, priceConsult };
  }, user);
}

module.exports = { checklist, seedClinicServices, DEFAULT_CLINIC_PRICES };
