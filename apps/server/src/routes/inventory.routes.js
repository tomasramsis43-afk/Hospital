/**
 * Inventory routes
 */
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../core/db/pool');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { idempotent } = require('../middleware/idempotency');
const inventory = require('../modules/inventory/inventory.service');
const { intParam, employeeParam, ifMatch, wrap, limitOf, ok } = require('./helpers');

function registerInventoryRoutes(r) {
  // ---------- Inventory & Stock (Phase 8) ----------
  r.get('/inventory/items', authenticate, requirePermission('inventory:read'), validate('inventoryList'), wrap(async (req, res) => {
    res.json(await inventory.listItems(req.query, req.user));
  }));
  r.post('/inventory/items', authenticate, requirePermission('inventory:manage'), validate('inventoryItemUpsert'), wrap(async (req, res) => {
    res.status(201).json(await inventory.upsertItem(req.body, req.user));
  }));
  r.post('/inventory/move', authenticate, requirePermission('inventory:manage'), validate('stockMove'), wrap(async (req, res) => {
    res.json(await inventory.moveStock(req.body, req.user));
  }));
  r.get('/inventory/expiring', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    res.json(await inventory.expiring(req.query, req.user));
  }));
}

module.exports = { registerInventoryRoutes };
