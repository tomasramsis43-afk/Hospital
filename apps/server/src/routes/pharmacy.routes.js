/**
 * Pharmacy routes
 */
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const pharmacy = require('../modules/pharmacy/pharmacy.service');
const { intParam, employeeParam, ifMatch, wrap, limitOf, ok } = require('./helpers');

function registerPharmacyRoutes(r) {
  // ---------- Pharmacy ----------
  r.get('/pharmacy/drugs', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listDrugs(req.query, req.user));
  }));
  r.post('/pharmacy/drugs', authenticate, requirePermission('inventory:manage'), validate('drug'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.createDrug(req.body, req.user));
  }));
  r.post('/pharmacy/sales', authenticate, requirePermission('inventory:manage'), validate('pharmacySale'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.createSale(req.body, req.user));
  }));
  r.get('/pharmacy/sales', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listSales(req.query, req.user));
  }));
  r.post('/pharmacy/sales/:id/void', authenticate, requirePermission('inventory:manage'), intParam, wrap(async (req, res) => {
    res.json(await pharmacy.voidSale(req.params.id, req.user));
  }));
  r.get('/pharmacy/expiring', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.expiring(req.query, req.user));
  }));
  r.get('/pharmacy/drugs/:id/lots', authenticate, requirePermission('inventory:read'), intParam, wrap(async (req, res) => {
    res.json(await pharmacy.lotsForDrug(req.params.id, req.user));
  }));
  r.get('/pharmacy/scheduled', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.scheduled(req.query, req.user));
  }));
  r.get('/pharmacy/suppliers', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listSuppliers(req.user));
  }));
  r.post('/pharmacy/suppliers', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.createSupplier(req.body, req.user));
  }));
  r.post('/pharmacy/purchases', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.createPurchase(req.body, req.user));
  }));
  r.get('/pharmacy/purchases', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listPurchases(req.query, req.user));
  }));
  r.post('/pharmacy/stock-counts', authenticate, requirePermission('inventory:manage'), wrap(async (req, res) => {
    res.status(201).json(await pharmacy.createStockCount(req.body, req.user));
  }));
  r.get('/pharmacy/stock-counts', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.listStockCounts(req.query, req.user));
  }));
  r.get('/pharmacy/tax-report', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await pharmacy.taxReport(req.query, req.user));
  }));
}

module.exports = { registerPharmacyRoutes };
