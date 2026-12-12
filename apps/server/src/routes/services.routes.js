/**
 * Services, settings & specialties routes
 */
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const serviceCatalog = require('../modules/services/services.service');
const clinicsCatalog = require('../modules/clinics/clinics.service');
const { intParam, wrap, ok } = require('./helpers');
const audit = require('../core/audit/audit');
const { consentSettings } = require('../modules/emr/referrals.service');

const EMPTY_PROFILE = Object.freeze({
  nameAr: '', nameEn: '', address: '', phone: '', email: '', commercialRegister: '', taxNumber: '', logo: ''
});
const PROFILE_LIMITS = { nameAr: 120, nameEn: 120, address: 250, phone: 120, email: 120, commercialRegister: 60, taxNumber: 60 };
const MAX_LOGO_CHARS = 400 * 1024;

function cleanProfile(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات المستشفى غير صحيحة', 400);
  }
  const out = { ...EMPTY_PROFILE };
  for (const [key, max] of Object.entries(PROFILE_LIMITS)) {
    const v = body[key] == null ? '' : body[key];
    if (typeof v !== 'string') throw new AppError(ErrorCodes.VALIDATION_ERROR, `قيمة غير صحيحة: ${key}`, 400);
    const t = v.replace(/[\u0000-\u001f]/g, ' ').trim();
    if (t.length > max) throw new AppError(ErrorCodes.VALIDATION_ERROR, `النص أطول من ${max} حرفاً: ${key}`, 400);
    out[key] = t;
  }
  const logo = body.logo == null ? '' : body.logo;
  if (typeof logo !== 'string') throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الشعار غير صحيح', 400);
  if (logo) {
    if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(logo)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الشعار لازم يكون صورة PNG أو JPEG أو WebP', 400);
    }
    if (logo.length > MAX_LOGO_CHARS) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حجم الشعار كبير — اختر صورة أصغر', 400);
  }
  out.logo = logo;
  if (!out.nameAr) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اسم المستشفى بالعربي مطلوب', 400);
  return out;
}

// Departments a doctor's percentage can apply to (lab, radiology and pharmacy never do)
const SHARE_DEPARTMENTS = ['clinic', 'emergency', 'procedure', 'dental', 'inpatient', 'intermediate', 'icu', 'nursery', 'dialysis', 'room', 'nursing', 'other'];
const SHARE_EXCLUDED = ['lab', 'radiology', 'pharmacy'];

function percentOrNull(v, label) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new AppError(ErrorCodes.VALIDATION_ERROR, `${label}: النسبة بين 0 و100`, 400);
  return Math.round(n * 100) / 100;
}

function cleanDoctorShare(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات النسبة غير صحيحة', 400);
  const departments = {};
  const given = body.departments && typeof body.departments === 'object' ? body.departments : {};
  for (const [k, v] of Object.entries(given)) {
    if (SHARE_EXCLUDED.includes(k)) {
      if (v === null || v === undefined || v === '') continue;
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المعمل والأشعة والصيدلية بدون نسبة للطبيب', 400);
    }
    if (!SHARE_DEPARTMENTS.includes(k)) throw new AppError(ErrorCodes.VALIDATION_ERROR, `قسم غير معروف: ${k}`, 400);
    const p = percentOrNull(v, k);
    if (p !== null) departments[k] = p;
  }
  return { allPercent: percentOrNull(body.allPercent, 'النسبة العامة'), departments };
}

function registerServicesRoutes(r) {
  // ---------- Services & settings ----------
  r.get('/clinics', authenticate, wrap(async (req, res) => {
    res.json(ok(await clinicsCatalog.listClinics(req.user)));
  }));
  r.get('/specialties', authenticate, wrap(async (req, res) => {
    res.json(await clinicsCatalog.listSpecialties(req.user));
  }));
  r.get('/specialties/catalog', authenticate, wrap(async (req, res) => {
    res.json(await clinicsCatalog.listSpecialtyCatalog(req.user));
  }));
  r.get('/specialties/catalog/all', authenticate, requirePermission('schedule:manage'), wrap(async (req, res) => {
    res.json(await clinicsCatalog.listSpecialtyCatalog(req.user, { includeInactive: true }));
  }));
  r.post('/specialties', authenticate, requirePermission('schedule:manage'), validate('specialtyCreate'), wrap(async (req, res) => {
    res.status(201).json(await clinicsCatalog.createSpecialty(req.body, req.user));
  }));
  r.patch('/specialties/:code', authenticate, requirePermission('schedule:manage'), validate('specialtyUpdate'), wrap(async (req, res) => {
    res.json(await clinicsCatalog.updateSpecialty(req.params.code, req.body, req.user));
  }));
  r.post('/specialties/:code/aliases', authenticate, requirePermission('schedule:manage'), validate('specialtyAlias'), wrap(async (req, res) => {
    res.status(201).json(await clinicsCatalog.addAlias(req.params.code, req.body.alias, req.user));
  }));
  r.get('/services', authenticate, wrap(async (req, res) => {
    res.json(await serviceCatalog.listServices(req.query.category, req.user));
  }));
  r.post('/services', authenticate, requirePermission('settings:prices'), validate('serviceCreate'), wrap(async (req, res) => {
    res.status(201).json(await serviceCatalog.createService(req.body, req.user));
  }));
  r.post('/services/bulk-price', authenticate, requirePermission('settings:prices'), validate('serviceBulkPrice'), wrap(async (req, res) => {
    res.json(await serviceCatalog.bulkPrice(req.body, req.user));
  }));
  r.put('/services/clinic-general', authenticate, requirePermission('settings:prices'), validate('clinicGeneral'), wrap(async (req, res) => {
    res.json(await serviceCatalog.setClinicGeneral(req.body, req.user));
  }));
  r.put('/services/clinic-exception', authenticate, requirePermission('settings:prices'), validate('clinicException'), wrap(async (req, res) => {
    res.json(await serviceCatalog.setClinicException(req.body, req.user));
  }));
  r.post('/services/:id/use-general', authenticate, requirePermission('settings:prices'), intParam, wrap(async (req, res) => {
    res.json(await serviceCatalog.useGeneralPrice(req.params.id, req.user));
  }));
  r.put('/services/:id/price', authenticate, requirePermission('settings:prices'), intParam, validate('servicePrice'), wrap(async (req, res) => {
    res.json(await serviceCatalog.changePrice(req.params.id, req.body, req.user));
  }));
  r.put('/services/:id/vat', authenticate, requirePermission('settings:prices'), intParam, validate('serviceVat'), wrap(async (req, res) => {
    res.json(await serviceCatalog.changeVat(req.params.id, req.body, req.user));
  }));
  r.put('/services/:id/doctor-share', authenticate, requirePermission('settings:prices'), intParam, validate('serviceDoctorShare'), wrap(async (req, res) => {
    res.json(await serviceCatalog.changeDoctorShare(req.params.id, req.body, req.user));
  }));
  r.put('/services/:id/open-pricing', authenticate, requirePermission('settings:prices'), intParam, validate('serviceOpenPricing'), wrap(async (req, res) => {
    res.json(await serviceCatalog.changeOpenPricing(req.params.id, req.body, req.user));
  }));
  r.get('/services/:id/history', authenticate, requirePermission('settings:prices'), intParam, wrap(async (req, res) => {
    res.json(await serviceCatalog.getPriceHistory(req.params.id, req.user));
  }));
  // Hospital profile for printed documents. Every signed-in user reads it (cashiers and lab staff print);
  // only settings managers change it. Registered before /settings/:key so the generic route never sees it.
  r.get('/settings/hospital-profile', authenticate, wrap(async (req, res) => {
    if (isDatabaseMock()) return res.json({ ...EMPTY_PROFILE });
    const { rows } = await getPool().query("SELECT value FROM settings WHERE key = 'hospital_profile'");
    res.json({ ...EMPTY_PROFILE, ...(rows[0]?.value || {}) });
  }));
  r.put('/settings/hospital-profile', authenticate, requirePermission('settings:prices'), wrap(async (req, res) => {
    if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الإعدادات تحتاج قاعدة بيانات', 503);
    const value = cleanProfile(req.body);
    const { rows } = await getPool().query(
      `INSERT INTO settings (key, value, description, version, updated_by, updated_at)
       VALUES ('hospital_profile', $1::jsonb, 'بيانات المستشفى للطباعة', 1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, version = settings.version + 1,
         updated_by = EXCLUDED.updated_by, updated_at = NOW()
       RETURNING value, version`, [JSON.stringify(value), req.user.id]);
    res.json({ ...rows[0].value, version: rows[0].version });
  }));
  // Hospital-wide doctor share: one percentage for all services, optionally one per department.
  // Lab, radiology and pharmacy cannot carry one.
  r.get('/settings/doctor-share', authenticate, requireAnyPermission('settings:prices', 'user:manage'), wrap(async (req, res) => {
    if (isDatabaseMock()) return res.json({ allPercent: null, departments: {}, excluded: SHARE_EXCLUDED });
    const { rows } = await getPool().query("SELECT value FROM settings WHERE key = 'doctor_share'");
    const v = rows[0]?.value || {};
    res.json({ allPercent: v.allPercent ?? null, departments: v.departments || {}, excluded: SHARE_EXCLUDED });
  }));
  r.put('/settings/doctor-share', authenticate, requirePermission('settings:prices'), wrap(async (req, res) => {
    if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الإعدادات تحتاج قاعدة بيانات', 503);
    const value = cleanDoctorShare(req.body);
    const { rows } = await getPool().query(
      `INSERT INTO settings (key, value, description, version, updated_by, updated_at)
       VALUES ('doctor_share', $1::jsonb, 'نسبة الطبيب العامة على الخدمات', 1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, version = settings.version + 1,
         updated_by = EXCLUDED.updated_by, updated_at = NOW()
       RETURNING value, version`, [JSON.stringify(value), req.user.id]);
    await audit.record(getPool(), { user: req.user, action: 'settings.doctor_share', entity: 'settings', entityId: 'doctor_share', after: value });
    res.json({ ...rows[0].value, excluded: SHARE_EXCLUDED, version: rows[0].version });
  }));
  // How informed consent is signed: on screen (electronic, the default) or by hand on the printed paper.
  // Every signed-in user reads it, since the doctor's consent form follows it; settings managers change it.
  r.get('/settings/consent', authenticate, wrap(async (req, res) => {
    if (isDatabaseMock()) return res.json({ signatureMode: 'electronic' });
    res.json(await consentSettings(getPool()));
  }));
  r.put('/settings/consent', authenticate, requirePermission('settings:prices'), validate('consentSettings'), wrap(async (req, res) => {
    if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الإعدادات تحتاج قاعدة بيانات', 503);
    const value = { signatureMode: req.body.signatureMode };
    const before = await consentSettings(getPool());
    const { rows } = await getPool().query(
      `INSERT INTO settings (key, value, description, version, updated_by, updated_at)
       VALUES ('consent', $1::jsonb, 'طريقة توقيع إقرار الموافقة', 1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, version = settings.version + 1,
         updated_by = EXCLUDED.updated_by, updated_at = NOW()
       RETURNING value, version`, [JSON.stringify(value), req.user.id]);
    await audit.record(getPool(), { user: req.user, action: 'settings.consent', entity: 'settings', entityId: 'consent', before, after: value });
    res.json({ ...rows[0].value, version: rows[0].version });
  }));
  r.get('/settings', authenticate, requireAnyPermission('settings:prices', 'user:manage'), wrap(async (req, res) => {
    if (isDatabaseMock()) return res.json([]);
    const { rows } = await getPool().query('SELECT key, value, description, version, updated_at FROM settings ORDER BY key');
    res.json(rows);
  }));
  r.put('/settings/:key', authenticate, requirePermission('settings:prices'), wrap(async (req, res) => {
    if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الإعدادات تحتاج قاعدة بيانات', 503);
    // Settings with their own checked route are never written raw
    if (['doctor_share', 'hospital_profile', 'consent'].includes(req.params.key)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'هذا الإعداد يُحفظ من شاشته الخاصة', 400);
    const { rows } = await getPool().query(
      `UPDATE settings SET value = $2::jsonb, version = version + 1, updated_by = $3, updated_at = NOW()
       WHERE key = $1 RETURNING key, value, version`, [req.params.key, JSON.stringify(req.body), req.user.id]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الإعداد غير موجود', 404);
    res.json(rows[0]);
  }));

  
}

module.exports = { registerServicesRoutes };
