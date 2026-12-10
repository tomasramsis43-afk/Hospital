/**
 * Remitting payroll withholdings (finding F-HR-02 of the forensic audit): what was withheld (2420) and
 * the employer's insurance (2430) are paid to the authority, never above what the books owe and never
 * beyond the funds the books show. Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock, withTransaction } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const hr = require('../src/modules/hr/hr.service');
const ledger = require('../src/modules/ledger/ledger.service');
const { fund } = require('./helpers/funds');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`.toUpperCase();
let pool;

async function setup() {
  const { rows: [b] } = await pool.query("INSERT INTO branches (code, name) VALUES ($1, 'فرع توريد') RETURNING id", [uniq('WR').slice(0, 20)]);
  const u = await auth.createUser({ username: uniq('wr_').toLowerCase(), password: 'Withholding-2026!', fullName: 'WR', roles: ['accountant'] });
  const user = { id: u.id, roles: ['accountant'], branchId: b.id };
  // A payroll accrual as approvePayroll writes it: 1,000 withheld, 750 employer insurance.
  await withTransaction((client) => ledger.postBalancedJournal(client, {
    description: 'استحقاق رواتب للاختبار', branchId: b.id, createdBy: u.id, referenceType: 'payroll_accrual',
    lines: [{ accountCode: '5300', debit: '1000' }, { accountCode: '5310', debit: '750' },
      { accountCode: '2420', credit: '1000' }, { accountCode: '2430', credit: '750' }]
  }));
  return { branchId: b.id, user };
}
async function gl(code, branchId) {
  const { rows: [r] } = await pool.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::numeric(14,2)::text AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.branch_id = $1 AND e.status = 'posted' AND l.account_code = $2`, [branchId, code]);
  return Number(r.v);
}
async function rejects(fn, status) {
  await assert.rejects(fn, (e) => { assert.equal(e.statusCode, status, `${e.statusCode} ${e.message}`); return true; });
}

test.before(async () => { await initDb({}); pool = getPool(); });
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('withheld tax and insurance are paid to the authority and the liability falls', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const { branchId, user } = await setup();
  await rejects(() => hr.remitWithholdings({ accountCode: '2420', amount: '600', method: 'bank', reference: 'R-1' }, user), 409); // empty bank
  await fund('1200', 600, branchId);
  await rejects(() => hr.remitWithholdings({ accountCode: '2420', amount: '1000.01', method: 'bank', reference: 'R-1' }, user), 409); // above owed
  await rejects(() => hr.remitWithholdings({ accountCode: '2410', amount: '10', method: 'bank', reference: 'R-1' }, user), 400);
  await rejects(() => hr.remitWithholdings({ accountCode: '2420', amount: '10', method: 'bank' }, user), 400); // no receipt
  const r = await hr.remitWithholdings({ accountCode: '2420', amount: '600', method: 'bank', reference: 'ETA-778', periodYear: 2026, periodMonth: 11 }, user);
  assert.equal(r.remaining, 400);
  assert.equal(await gl('2420', branchId), -400);
  assert.equal(await gl('1200', branchId), 0);

  await fund('1110', 750, branchId);
  await hr.remitWithholdings({ accountCode: '2430', amount: '750', method: 'cash', reference: 'NOSI-12' }, user);
  assert.equal(await gl('2430', branchId), 0);
  assert.equal(await gl('1110', branchId), 0);
  const list = await hr.listRemittances(user);
  assert.deepEqual(list.outstanding, { 2420: 400, 2430: 0 });
  assert.deepEqual(list.items.map((i) => [i.accountCode, i.amount, i.reference]).sort(), [['2420', 600, 'ETA-778'], ['2430', 750, 'NOSI-12']]);
});
