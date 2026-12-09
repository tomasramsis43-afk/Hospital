/**
 * External providers and per-line cost. The price list is management's (settings:prices); the cashier only
 * picks a provider; cost and share corrections belong to the accounts desk (doctor_statement:manage).
 */
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { checkPermission } = require('../modules/auth/auth.service');
const costs = require('../modules/external-costs/external-costs.service');
const { intParam, wrap } = require('./helpers');

const can = (user, permission) => {
  try { checkPermission(user, permission); return true; } catch (_) { return false; }
};

function registerExternalCostRoutes(r) {
  r.get('/external-costs/services', authenticate, requireAnyPermission('settings:prices', 'doctor_statement:read'), wrap(async (req, res) => {
    res.json(await costs.listCosts(req.user));
  }));
  r.put('/external-costs/services/:id', authenticate, requirePermission('settings:prices'), intParam, validate('serviceProviders'), wrap(async (req, res) => {
    res.json(await costs.saveServiceProviders(Number(req.params.id), req.body, req.user));
  }));
  r.get('/external-costs/items', authenticate, requirePermission('doctor_statement:read'), wrap(async (req, res) => {
    const { pending, all, q } = req.query;
    res.json(await costs.listItems({ pending: pending === '1', all: all === '1', q: String(q || '').slice(0, 100) }, req.user));
  }));
  r.get('/external-costs/invoices/:id', authenticate, requireAnyPermission('cashbox:collect', 'doctor_statement:manage'), intParam, wrap(async (req, res) => {
    res.json(await costs.listItems({ invoiceId: Number(req.params.id) }, req.user));
  }));
  r.post('/external-costs/items/:id/provider', authenticate, requireAnyPermission('cashbox:collect', 'doctor_statement:manage'), intParam, validate('itemProvider'), wrap(async (req, res) => {
    res.json(await costs.chooseProvider(Number(req.params.id), req.body, req.user, { canChange: can(req.user, 'doctor_statement:manage') }));
  }));
  r.put('/external-costs/items/:id', authenticate, requirePermission('doctor_statement:manage'), intParam, validate('itemTerms'), wrap(async (req, res) => {
    res.json(await costs.setItemTerms(Number(req.params.id), req.body, req.user));
  }));
  r.get('/external-costs/providers', authenticate, requireAnyPermission('doctor_statement:read', 'cashbox:expense_request'), wrap(async (req, res) => {
    res.json(await costs.listProviders(req.user));
  }));
  r.get('/external-costs/providers/:id', authenticate, requirePermission('doctor_statement:read'), intParam, wrap(async (req, res) => {
    res.json(await costs.providerStatement(Number(req.params.id), req.user));
  }));
}

module.exports = { registerExternalCostRoutes };
