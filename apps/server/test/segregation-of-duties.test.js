/**
 * Segregation of duties (forensic audit P3: F-SOD-01..04, F-HR-01, F-GL-04): no one role or
 * person both holds cash and books or adjusts what covers it.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const finance = require('../src/modules/ledger/finance.service');
const hr = require('../src/modules/hr/hr.service');
const { hasPermission, RolePermissions } = require('../../../packages/shared/roles');

const sfx = crypto.randomBytes(3).toString('hex');
const U = {};
let pool;

async function mkUser(key, roles) {
  const u = await auth.createUser({ username: `sod_${key}_${sfx}`, password: 'Segregation-2026!', fullName: `SoD ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `SoD ${key}` };
}
async function rejects(promise, status) {
  await assert.rejects(promise, (e) => { assert.equal(e.statusCode, status, `${e.statusCode} ${e.message}`); return true; });
}

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('accountant', ['accountant']);
  await mkUser('director', ['financial_director']);
  await mkUser('director2', ['financial_director']);
  await mkUser('it', ['it_admin']);
  await mkUser('gm', ['general_manager']);
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('no role both collects patient cash and posts manual journals or stock', () => {
  for (const [role, perms] of Object.entries(RolePermissions)) {
    const collects = perms.includes('invoice:pay') || perms.includes('pharmacy:sell');
    if (!collects) continue;
    if (role === 'financial_director' || role === 'general_manager') continue; // management, no drawer
    assert.equal(perms.includes('accounting:manage'), false, `${role} collects cash and posts journals`);
    assert.equal(perms.includes('inventory:manage'), false, `${role} collects cash and adjusts stock`);
  }
  assert.equal(hasPermission(['internal_auditor'], 'invoice:pay'), false);
  assert.equal(hasPermission(['accountant'], 'invoice:pay'), false);
  // The pharmacist sells and collects; stock, purchases and counts belong to the storekeeper.
  assert.equal(hasPermission(['pharmacist'], 'pharmacy:sell'), true);
  assert.equal(hasPermission(['pharmacist'], 'inventory:manage'), false);
  assert.equal(hasPermission(['storekeeper'], 'inventory:manage'), true);
  assert.equal(hasPermission(['storekeeper'], 'shift:open'), false);
  // A cashier decides cancellations but cannot refund alone.
  assert.equal(hasPermission(['cashier'], 'invoice:refund'), false);
});

test('payroll is approved by finance management, never by IT', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  assert.equal(hasPermission(['it_admin'], 'hr:manage'), false);
  assert.equal(hasPermission(['it_admin'], 'payroll:approve'), false);
  assert.equal(hasPermission(['financial_director'], 'payroll:approve'), true);
  // An empty draft run is enough: the permission is checked before anything is posted.
  const { rows: [run] } = await pool.query(
    `INSERT INTO payroll_runs (period_year, period_month, status, branch_id, created_by)
     VALUES ($1, $2, 'draft', 1, $3) RETURNING id`,
    [1990 + Number.parseInt(sfx.slice(0, 2), 16) % 20, 1 + Number.parseInt(sfx.slice(2, 4), 16) % 12, U.gm.id]);
  await rejects(hr.approvePayroll(run.id, U.it), 403);
  await rejects(hr.approvePayroll(run.id, U.accountant), 403);
});

test('a closed month is reopened by the financial director, and not by whoever closed it', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const period = { year: 2017, month: 1 + Number.parseInt(sfx.slice(0, 2), 16) % 12 };
  await finance.closePeriod(period, U.accountant);
  await rejects(finance.reopenPeriod({ ...period, reason: 'تصحيح' }, U.accountant), 403);
  const reopened = await finance.reopenPeriod({ ...period, reason: 'تصحيح قيد' }, U.director);
  assert.equal(reopened.status, 'open');
  await finance.closePeriod(period, U.director);
  await rejects(finance.reopenPeriod({ ...period, reason: 'تصحيح' }, U.director), 403);
  assert.equal((await finance.reopenPeriod({ ...period, reason: 'تصحيح ثان' }, U.director2)).status, 'open');
});

test('no single role runs the whole purchase: order, receive and pay are held apart', () => {
  const holds = (role, ...perms) => perms.filter((p) => (RolePermissions[role] || []).includes(p));
  const gm = 'general_manager';
  assert.deepEqual(holds(gm, 'procurement:order', 'procurement:receive', 'procurement:inspect', 'supplier_payment:approve', 'supplier:manage_bank'), []);
  // someone must still be able to do every step, or the purchase cycle stops
  for (const p of ['procurement:request', 'procurement:approve', 'procurement:order', 'procurement:receive', 'procurement:inspect',
    'supplier_payment:request', 'supplier_payment:approve', 'supplier:manage_bank']) {
    assert.ok(Object.values(RolePermissions).some((l) => l.includes(p)), `nobody holds ${p}`);
  }
  // ordering and receiving never sit together in one role
  for (const [role, l] of Object.entries(RolePermissions)) {
    if (role === 'super_admin') continue;
    assert.ok(!(l.includes('procurement:order') && l.includes('procurement:receive')), `${role} orders and receives`);
  }
});
