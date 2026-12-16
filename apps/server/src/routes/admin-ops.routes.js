/**
 * Administrative operations: one set of routes for every register declared in
 * modules/admin-ops/registers.js, the area reports, and the operations that post to the books.
 */
const { authenticate } = require('../middleware/authenticate');
const { requireAnyPermission } = require('../middleware/rbac');
const { getPool } = require('../core/db/pool');
const { makeEngine, guard, allowed, branchOf, requireDb } = require('../modules/admin-ops/engine');
const { registers } = require('../modules/admin-ops/registers');
const { report, AREA_PERMS } = require('../modules/admin-ops/reports');
const acc = require('../modules/admin-ops/accounting');
const { intParam, wrap } = require('./helpers');
const { idempotent } = require('../middleware/idempotency');

const engine = makeEngine(registers);
const ANY = ['admin_ops:read', 'workorder:create', 'workorder:manage', 'complaint:create', 'complaint:manage', 'security:manage',
  'compliance:manage', 'hotel:manage', 'fleet:manage', 'utility:manage', 'asset:manage', 'asset:dispose', 'accounting:manage',
  'pettycash:use', 'pettycash:manage', 'supply:issue', 'transaction:create'];

function registerAdminOpsRoutes(r) {
  const base = '/admin-ops';
  const auth = [authenticate, requireAnyPermission(...ANY)];

  // Choices for the screens' selects, limited to what the user works with.
  r.get(`${base}/lookups`, ...auth, wrap(async (req, res) => {
    requireDb();
    const b = branchOf(req.user);
    const q = getPool();
    const out = { cashAccounts: acc.CASH_ACCOUNTS, acquisitionAccounts: acc.ACQUISITION_CREDIT, disposalMethods: acc.DISPOSAL_METHODS };
    const [deps, emps, assets] = await Promise.all([
      q.query('SELECT id, name_ar FROM departments WHERE branch_id = $1 AND is_active ORDER BY name_ar', [b]),
      q.query('SELECT id, full_name, department FROM employees WHERE branch_id = $1 AND is_active ORDER BY full_name LIMIT 2000', [b]),
      q.query("SELECT id, code || ' — ' || name AS label FROM equipment_assets WHERE branch_id = $1 AND status <> 'retired' ORDER BY code", [b])
    ]);
    out.departments = deps.rows.map((d) => ({ id: d.id, label: d.name_ar }));
    out.employees = emps.rows.map((e) => ({ id: e.id, label: e.department ? `${e.full_name} — ${e.department}` : e.full_name }));
    out.assets = assets.rows.map((a) => ({ id: a.id, label: a.label }));
    if (allowed(req.user, 'supply:issue')) {
      const { rows } = await q.query(
        `SELECT sku, name, unit, quantity FROM inventory_items WHERE branch_id = $1 AND is_active AND quantity > 0 AND category <> 'drug' ORDER BY name LIMIT 2000`, [b]);
      out.supplyItems = rows.map((i) => ({ sku: i.sku, label: `${i.name} (${Number(i.quantity)} ${i.unit || ''})`.trim() }));
    }
    if (allowed(req.user, ['pettycash:use', 'pettycash:manage'])) out.expenseAccounts = await acc.expenseAccounts(req.user);
    res.json(out);
  }));

  // Which registers and reports this user may open, so screens show only those tabs.
  r.get(`${base}/access`, ...auth, wrap(async (req, res) => {
    const regs = Object.entries(registers).filter(([, reg]) => allowed(req.user, [].concat(reg.perms.read, reg.perms.create || [])))
      .map(([k]) => k);
    const reports = Object.entries(AREA_PERMS).filter(([, p]) => allowed(req.user, p)).map(([k]) => k);
    const ops = {
      depreciation: allowed(req.user, 'accounting:manage'), dispose: allowed(req.user, 'asset:dispose'),
      pettyManage: allowed(req.user, 'pettycash:manage'), pettyUse: allowed(req.user, ['pettycash:use', 'pettycash:manage']),
      supplyIssue: allowed(req.user, 'supply:issue')
    };
    res.json({ registers: regs, reports, ops });
  }));

  r.get(`${base}/reports/:area`, ...auth, wrap(async (req, res) => res.json(await report(req.params.area, req.query, req.user))));

  // Fixed assets and depreciation
  r.post(`${base}/fixed-assets/depreciation`, ...auth, idempotent, wrap(async (req, res) => res.status(201).json(await acc.runDepreciation(req.body, req.user))));
  r.post(`${base}/fixed-assets/:id/acquisition`, ...auth, intParam, idempotent, wrap(async (req, res) => res.status(201).json(await acc.postAcquisition(req.params.id, req.body, req.user))));
  r.post(`${base}/fixed-assets/:id/dispose`, ...auth, intParam, idempotent, wrap(async (req, res) => res.json(await acc.disposeAsset(req.params.id, req.body, req.user))));
  r.get(`${base}/fixed-assets/:id/history`, ...auth, intParam, wrap(async (req, res) => res.json(await acc.assetHistory(req.params.id, req.user))));

  // Petty cash
  r.post(`${base}/petty-cash-funds/:id/issue`, ...auth, intParam, idempotent, wrap(async (req, res) => res.status(201).json(await acc.pettyIssue(req.params.id, req.body, req.user))));
  r.post(`${base}/petty-cash-funds/:id/expense`, ...auth, intParam, idempotent, wrap(async (req, res) => res.status(201).json(await acc.pettyExpense(req.params.id, req.body, req.user))));
  r.post(`${base}/petty-cash-funds/:id/settle`, ...auth, intParam, idempotent, wrap(async (req, res) => res.json(await acc.pettySettle(req.params.id, req.user))));
  r.post(`${base}/petty-cash-funds/:id/return`, ...auth, intParam, idempotent, wrap(async (req, res) => res.status(201).json(await acc.pettyReturn(req.params.id, req.body, req.user))));
  r.delete(`${base}/petty-cash-entries/:id`, ...auth, intParam, wrap(async (req, res) => res.json(await acc.pettyRejectExpense(req.params.id, req.user))));

  // Stores issues to departments
  r.post(`${base}/supply-issues`, ...auth, idempotent, wrap(async (req, res) => res.status(201).json(await acc.issueToDepartment(req.body, req.user))));

  // Generic registers (after the specific paths above)
  r.get(`${base}/schema/:key`, ...auth, wrap(async (req, res) => res.json(engine.schema(req.params.key, req.user))));
  r.get(`${base}/:key/options`, ...auth, wrap(async (req, res) => res.json(await engine.options(req.params.key, req.user))));
  r.get(`${base}/:key`, ...auth, wrap(async (req, res) => res.json(await engine.list(req.params.key, req.query, req.user))));
  r.post(`${base}/:key`, ...auth, wrap(async (req, res) => res.status(201).json(await engine.create(req.params.key, req.body, req.user))));
  r.get(`${base}/:key/:id`, ...auth, intParam, wrap(async (req, res) => res.json(await engine.get(req.params.key, req.params.id, req.user))));
  r.patch(`${base}/:key/:id`, ...auth, intParam, wrap(async (req, res) => res.json(await engine.update(req.params.key, req.params.id, req.body, req.user))));
  r.delete(`${base}/:key/:id`, ...auth, intParam, wrap(async (req, res) => res.json(await engine.remove(req.params.key, req.params.id, req.user))));
  r.post(`${base}/:key/:id/:action`, ...auth, intParam, wrap(async (req, res) => res.json(await engine.act(req.params.key, req.params.id, req.params.action, req.body, req.user))));
}

module.exports = { registerAdminOpsRoutes, engine, guard };
