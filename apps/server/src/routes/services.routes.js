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
