/**
 * Pharmacy routes
 */
const { authenticate } = require('../middleware/authenticate');
const { requirePermission } = require('../middleware/rbac');
const pharmacy = require('../modules/pharmacy/pharmacy.service');
const { intParam, wrap } = require('./helpers');
const { idempotent } = require('../middleware/idempotency');
const { validate } = require('../middleware/validate');

function registerPharmacyRoutes(r) {
  r.get('/pharmacy/dashboard', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.dashboard(req.user));
  }));
  r.get('/pharmacy/drugs', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.searchDrugs({ q: req.query.q, barcode: req.query.barcode, includeZero: req.query.includeZero === '1', scheduleClass: req.query.scheduleClass }, req.user));
  }));
  r.post('/pharmacy/drugs', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.upsertDrug(req.body, req.user));
  }));
  r.post('/pharmacy/receive', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.receiveStock(req.body, req.user));
  }));
  r.post('/pharmacy/sales', authenticate, requirePermission('pharmacy:sell'), idempotent, validate('pharmacySale'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.createSale(req.body, req.user));
  }));
  r.get('/pharmacy/sales', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listSales({ from: req.query.from, to: req.query.to, limit: req.query.limit }, req.user));
  }));
  r.get('/pharmacy/sales/:id', authenticate, requirePermission('inventory:read'), intParam, wrap(async (req, res) => {
    res.json(await pharmacy.getSale(req.params.id, req.user));
  }));
  r.post('/pharmacy/sales/:id/void', authenticate, requirePermission('pharmacy:sell'), intParam, idempotent, validate('pharmacyVoid'), wrap(async (req, res) => {
    res.json(await pharmacy.voidSale(req.params.id, req.body?.reason, req.user));
  }));
  // Credit sales (آجل): who owes what, and collecting it (F-PH-03).
  r.get('/pharmacy/credit-sales', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listCreditSales({ q: req.query.q }, req.user));
  }));
  r.post('/pharmacy/sales/:id/collect', authenticate, requirePermission('pharmacy:sell'), intParam, idempotent, validate('pharmacyCollect'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.collectCreditSale(req.params.id, req.body, req.user));
  }));
  r.get('/pharmacy/expiring', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.expiringReport(req.query.days, req.user));
  }));
  r.get('/pharmacy/drugs/:id/lots', authenticate, requirePermission('inventory:read'), intParam, wrap(async (req, res) => {
    res.json(await pharmacy.listLots(req.params.id, req.user));
  }));
  r.get('/pharmacy/expiry-overview', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.expiryOverview(req.user));
  }));
  r.post('/pharmacy/write-offs', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.writeOffLots(req.body, req.user));
  }));
  r.get('/pharmacy/write-offs', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listWriteOffs({ limit: req.query.limit }, req.user));
  }));
  r.get('/pharmacy/low-stock', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.lowStock(req.user));
  }));
  r.get('/pharmacy/drugs/:id/movements', authenticate, requirePermission('inventory:read'), intParam, wrap(async (req, res) => {
    res.json(await pharmacy.itemMovements(req.params.id, { limit: req.query.limit }, req.user));
  }));
  r.get('/pharmacy/scheduled', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listScheduledDrugs(req.user));
  }));
  r.get('/pharmacy/controlled-register', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listControlledRegister(req.query, req.user));
  }));
  r.get('/pharmacy/suppliers', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listSuppliers(req.user));
  }));
  r.post('/pharmacy/suppliers', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.upsertSupplier(req.body, req.user));
  }));
  r.post('/pharmacy/purchases', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.createPurchase(req.body, req.user));
  }));
  r.get('/pharmacy/purchases', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listPurchases({ limit: req.query.limit }, req.user));
  }));
  r.post('/pharmacy/stock-counts', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.createStockCount(req.body, req.user));
  }));
  r.get('/pharmacy/stock-counts', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listStockCounts(req.user));
  }));
  r.get('/pharmacy/tax-report', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.taxReport({ from: req.query.from, to: req.query.to }, req.user));
  }));
}

module.exports = { registerPharmacyRoutes };
