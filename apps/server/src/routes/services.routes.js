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
  r.get('/settings', authenticate, requireAnyPermission('settings:prices', 'user:manage'), wrap(async (req, res) => {
    if (isDatabaseMock()) return res.json([]);
    const { rows } = await getPool().query('SELECT key, value, description, version, updated_at FROM settings ORDER BY key');
    res.json(rows);
  }));
  r.put('/settings/:key', authenticate, requirePermission('settings:prices'), wrap(async (req, res) => {
    if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الإعدادات تحتاج قاعدة بيانات', 503);
    const { rows } = await getPool().query(
      `UPDATE settings SET value = $2::jsonb, version = version + 1, updated_by = $3, updated_at = NOW()
       WHERE key = $1 RETURNING key, value, version`, [req.params.key, JSON.stringify(req.body), req.user.id]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الإعداد غير موجود', 404);
    res.json(rows[0]);
  }));

  
}

module.exports = { registerServicesRoutes };
