/**
 * Inventory routes
 */
const { authenticate } = require('../middleware/authenticate');
const { requirePermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const inventory = require('../modules/inventory/inventory.service');
const { wrap } = require('./helpers');

function registerInventoryRoutes(r) {
  // ---------- Inventory & Stock (Phase 8) ----------
  r.get('/inventory/items', authenticate, requirePermission('inventory:read'), validate('inventoryList'), wrap(async (req, res) => {
    res.json(await inventory.listItems(req.query, req.user));
  }));
  r.post('/inventory/items', authenticate, requirePermission('inventory:manage'), validate('inventoryItemUpsert'), wrap(async (req, res) => {
    res.status(201).json(await inventory.upsertItem(req.body, req.user));
  }));
  r.post('/inventory/move', authenticate, requirePermission('inventory:manage'), validate('stockMove'), wrap(async (req, res) => {
    res.status(201).json(await inventory.moveStock(req.body, req.user));
  }));
  r.get('/inventory/expiring', authenticate, requirePermission('inventory:read'), wrap(async (req, res) => {
    const withinDays = req.query.days ? parseInt(req.query.days, 10) : 90;
    res.json(await inventory.getExpiringItems(withinDays, req.user));
  }));
}

module.exports = { registerInventoryRoutes };
