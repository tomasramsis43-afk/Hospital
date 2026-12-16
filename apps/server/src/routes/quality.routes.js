/**
 * Quality, Blood bank, Equipment, Reports & Audit routes
 */
const { getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const quality = require('../modules/quality/quality.service');
const bloodBank = require('../modules/blood-bank/blood-bank.service');
const equipment = require('../modules/equipment/equipment.service');
const reports = require('../modules/reports/reports.service');
const home = require('../modules/reports/home.service');
const live = require('../modules/live/live.service');
const { dailyMovementReport } = require('../modules/reports/daily-movement.service');
const management = require('../modules/reports/management.service');
const { adminDaily } = require('../modules/reports/admin-daily.service');
const { intParam, wrap, limitOf } = require('./helpers');

function registerQualityRoutes(r) {
  // Equipment
  r.get('/equipment', authenticate, requireAnyPermission('inventory:read', 'workorder:manage'), wrap(async (req, res) => {
    res.json(await equipment.listAssets(req.user));
  }));
  // Before /equipment/:id, or "maintenance" is taken as an id.
  r.get('/equipment/maintenance', authenticate, requireAnyPermission('inventory:read', 'workorder:manage'), wrap(async (req, res) => {
    res.json(await equipment.listMaintenance(req.user));
  }));
  r.get('/equipment/:id', authenticate, requireAnyPermission('inventory:read', 'workorder:manage'), intParam, wrap(async (req, res) => {
    res.json(await equipment.getAsset(req.params.id, req.user));
  }));
  r.delete('/equipment/:id', authenticate, requireAnyPermission('inventory:manage', 'workorder:manage'), intParam, wrap(async (req, res) => {
    res.json(await equipment.deleteAsset(req.params.id, req.user));
  }));
  r.post('/equipment', authenticate, requireAnyPermission('inventory:manage', 'workorder:manage'), validate('equipmentUpsert'), wrap(async (req, res) => {
    res.status(201).json(await equipment.upsertAsset(req.body, req.user));
  }));
  r.post('/equipment/maintenance', authenticate, requireAnyPermission('inventory:manage', 'workorder:manage'), validate('maintenanceRecord'), wrap(async (req, res) => {
    res.status(201).json(await equipment.recordMaintenance(req.body, req.user));
  }));

  // ---------- Quality & Accreditation (Phase 10) ----------
  r.post('/quality/indicators', authenticate, requirePermission('quality:record'), validate('qualityIndicator'), wrap(async (req, res) => {
    res.status(201).json(await quality.recordIndicator(req.body, req.user));
  }));
  r.get('/quality/indicators', authenticate, requirePermission('quality:read'), wrap(async (req, res) => {
    res.json(await quality.listIndicators(req.query.code || null, req.user));
  }));
  r.get('/quality/summary', authenticate, requirePermission('quality:read'), wrap(async (req, res) => {
    res.json(await quality.getIndicatorSummary(req.user));
  }));

  // Blood bank
  r.get('/blood/units', authenticate, requirePermission('blood:read'), wrap(async (req, res) => {
    res.json(await bloodBank.listUnits(req.query, req.user));
  }));
  r.get('/blood/summary', authenticate, requirePermission('blood:read'), wrap(async (req, res) => {
    res.json(await bloodBank.getStockSummary(req.user));
  }));
  r.get('/blood/available', authenticate, requirePermission('blood:read'), wrap(async (req, res) => {
    res.json(await bloodBank.getAvailableByType(req.query.bloodType || null, req.user));
  }));
  r.post('/blood/units', authenticate, requirePermission('blood:manage'), validate('bloodUnitAdd'), wrap(async (req, res) => {
    res.status(201).json(await bloodBank.addUnit(req.body, req.user));
  }));
  r.post('/blood/issue', authenticate, requirePermission('blood:manage'), validate('bloodIssue'), wrap(async (req, res) => {
    res.json(await bloodBank.issueUnit(req.body.unitId, req.body.patientId, req.user,
      { emergencyRelease: req.body.emergencyRelease, reason: req.body.reason }));
  }));
  r.get('/blood/crossmatches', authenticate, requirePermission('blood:read'), wrap(async (req, res) => {
    res.json(await bloodBank.listCrossmatches(req.query, req.user));
  }));
  r.post('/blood/crossmatches', authenticate, requirePermission('blood:crossmatch'), validate('bloodCrossmatch'), wrap(async (req, res) => {
    res.status(201).json(await bloodBank.recordCrossmatch(req.body, req.user));
  }));

  // Quality incidents
  r.get('/quality/incidents', authenticate, requirePermission('quality:read'), wrap(async (req, res) => {
    res.json(await quality.listIncidents(req.query, req.user));
  }));
  r.post('/quality/incidents', authenticate, requirePermission('quality:record'), validate('qualityIncident'), wrap(async (req, res) => {
    res.status(201).json(await quality.reportIncident(req.body, req.user));
  }));
  r.post('/quality/incidents/:id/resolve', authenticate, requirePermission('quality:record'), intParam, validate('qualityResolve'), wrap(async (req, res) => {
    res.json(await quality.resolveIncident(req.params.id, req.body.resolutionNotes, req.user));
  }));

  // ---------- Audit ----------
  r.get('/audit', authenticate, requirePermission('audit:read'), wrap(async (req, res) => {
    const limit = limitOf(req.query.limit, 50, 200);
    const before = parseInt(req.query.before, 10) || null;
    // Entries name patients and amounts, so each branch reads only its own; super_admin reads every branch.
    const { rows } = await getPool().query(
      `SELECT * FROM audit_log WHERE ($1::bigint IS NULL OR id < $1) AND ($3::boolean OR branch_id = $4)
        ORDER BY id DESC LIMIT $2`,
      [before, limit, (req.user.roles || []).includes('super_admin'), Number(req.user.branchId) || 1]);
    res.json(rows);
  }));

  // Seals pending rows, then checks the whole hash chain. headHash is the value to keep off-system.
  r.get('/audit/verify', authenticate, requirePermission('audit:read'), wrap(async (req, res) => {
    res.json(await require('../core/audit/seal').verifyChain({ full: req.query.full === 'true' }));
  }));

  // ---------- Reports ----------
  r.get('/reports/daily-revenue', authenticate, requirePermission('report:financial'), wrap(async (req, res) => {
    res.json(await reports.dailyRevenueReport(req.query.date, req.user));
  }));
  r.get('/reports/daily-movement', authenticate, requirePermission('report:financial'), wrap(async (req, res) => {
    res.json(await dailyMovementReport(req.query.date, req.user));
  }));
  r.get('/reports/patient-flow', authenticate, requireAnyPermission('report:financial', 'patient:read'), wrap(async (req, res) => {
    res.json(await reports.patientFlowReport(req.query.from, req.query.to, req.user));
  }));
  r.get('/reports/occupancy', authenticate, requirePermission('report:financial'), wrap(async (req, res) => {
    res.json(await reports.occupancyReport(req.user));
  }));
  
  r.get('/reports/stock-alerts', authenticate, requireAnyPermission('report:operational', 'inventory:read'), wrap(async (req, res) => {
    res.json(await reports.stockAlertsReport(req.user));
  }));

  // Any signed-in user: each section is filtered by permission inside the service.
  // Live change signals for open screens (topic only; screens re-read through the normal API).
  r.get('/live', authenticate, (req, res) => live.stream(req, res));
  r.get('/home/workspace', authenticate, wrap(async (req, res) => {
    res.json(await home.workspace(req.user));
  }));
  r.get('/reports/kpis', authenticate, requireAnyPermission('report:financial', 'report:operational'), wrap(async (req, res) => {
    res.json(await reports.kpis(req.user));
  }));

  r.get('/reports/management', authenticate, requirePermission('report:financial'), wrap(async (req, res) => {
    res.json(await management.managementDashboard(String(req.query.period || 'day'), req.user));
  }));
  r.get('/reports/admin-daily', authenticate, requirePermission('report:admin_daily'), wrap(async (req, res) => {
    res.json(await adminDaily(req.query.date, req.user));
  }));
  r.get('/reports/group', authenticate, requirePermission('report:financial'), wrap(async (req, res) => {
    res.json(await management.groupDashboard(String(req.query.period || 'day'), req.user));
  }));

  r.get('/reports/dashboard', authenticate, requireAnyPermission('report:financial', 'report:operational'), wrap(async (req, res) => {
    res.json(await reports.dashboard(req.user, String(req.query.period || 'day')));
  }));
}

module.exports = { registerQualityRoutes };
