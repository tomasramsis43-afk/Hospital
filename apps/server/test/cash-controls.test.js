/**
 * Cash controls from the forensic audit (P4):
 * - F-CASH-01: the first counted float of a drawer is booked once as an opening balance (Dr 1100 / Cr 3300),
 *   so the cash account equals the drawers from the first shift on.
 * - F-CASH-02: money leaves the main safe (1110) or the bank (1200) only within the balance the books show,
 *   or the overdraft limit the treasury settings name; two payments cannot both take the same balance.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock, withTransaction } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const cashier = require('../src/modules/cashier/cashier.service');
const ledger = require('../src/modules/ledger/ledger.service');
const { fund } = require('./helpers/funds');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`.toUpperCase();
let pool;

async function branch() {
  const { rows: [b] } = await pool.query("INSERT INTO branches (code, name) VALUES ($1, 'فرع اختبار نقدية') RETURNING id", [uniq('CC').slice(0, 20)]);
  return b.id;
}
async function mkUser(roles, branchId) {
  const u = await auth.createUser({ username: uniq('cc_').toLowerCase(), password: 'Cash-controls-2026!', fullName: uniq('CC '), roles });
  return { id: u.id, roles, branchId };
}
async function gl(code, branchId) {
  const { rows: [r] } = await pool.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::numeric(14,2)::text AS v
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.branch_id = $1 AND e.status = 'posted' AND l.account_code = $2`, [branchId, code]);
  return Number(r.v);
}
async function drawers(branchId) {
  const { rows: [r] } = await pool.query(`SELECT (${cashier.BRANCH_CASH_SQL})::numeric(14,2)::text AS v`, [branchId]);
  return Number(r.v);
}
const pay = (code, amount, branchId) => withTransaction(async (client) => {
  await ledger.assertFunds(client, code, amount, branchId);
  return ledger.postBalancedJournal(client, {
    description: 'صرف اختبار', branchId, createdBy: null, referenceType: 'manual',
    lines: [{ accountCode: '5200', debit: String(amount) }, { accountCode: code, credit: String(amount) }]
  });
});

test.before(async () => {
  await initDb({});
  pool = getPool();
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('the first float of each drawer is booked once as an opening balance and 1100 equals the drawers', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const b = await branch();
  const first = await mkUser(['cashier'], b);
  const next = await mkUser(['cashier'], b);
  const pharmacist = await mkUser(['pharmacist'], b);

  const shift = await cashier.openShift('2000', first, { varianceReason: 'عهدة افتتاحية' });
  assert.equal(await gl('1100', b), 2000);
  assert.equal(await gl('3300', b), -2000);
  const { rows: entries } = await pool.query(
    "SELECT reference_id FROM journal_entries WHERE branch_id = $1 AND reference_type = 'opening_float'", [b]);
  assert.deepEqual(entries.map((e) => e.reference_id), [String(shift.id)]);

  // The next treasury shift takes the drawer over: no new money, no second opening balance.
  await pool.query("UPDATE shifts SET status = 'closed', closing_balance = 2000, expected_balance = 2000, variance = 0, closed_at = NOW() WHERE id = $1", [shift.id]);
  await cashier.openShift('2000', next, {});
  assert.equal(await gl('3300', b), -2000);

  // The pharmacy drawer brings its own first float, booked once.
  await cashier.openShift('500', pharmacist, { drawer: 'pharmacy', varianceReason: 'عهدة افتتاحية' });
  assert.equal(await gl('1100', b), 2500);
  assert.equal(await gl('3300', b), -2500);
  assert.equal(await gl('1100', b), await drawers(b), 'GL 1100 equals the drawers computed from cash documents');
});

test('an empty first float books nothing', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const b = await branch();
  await cashier.openShift('0', await mkUser(['cashier'], b), {});
  assert.equal(await gl('3300', b), 0);
  assert.equal(await gl('1100', b), await drawers(b));
});

test('the main safe pays only what the books say it holds', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const b = await branch();
  await assert.rejects(pay('1110', '1', b), (e) => {
    assert.equal(e.statusCode, 409);
    assert.equal(e.details.account, '1110');
    assert.equal(e.details.balance, '0.00');
    return true;
  });
  await fund('1110', 100, b);
  await assert.rejects(pay('1110', '100.01', b), (e) => e.statusCode === 409);
  await pay('1110', '100', b);
  assert.equal(await gl('1110', b), 0);
});

test('two payments cannot both take the same balance', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const b = await branch();
  await fund('1110', 100, b);
  const results = await Promise.allSettled([pay('1110', '100', b), pay('1110', '100', b)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter((r) => r.status === 'rejected' && r.reason.statusCode === 409).length, 1);
  assert.equal(await gl('1110', b), 0);
});

test('the bank may go into overdraft only up to the limit the treasury settings name', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const b = await branch();
  await assert.rejects(pay('1200', '1', b), (e) => e.statusCode === 409);
  const { rows: [{ value: saved }] } = await pool.query("SELECT value FROM settings WHERE key = 'treasury'");
  try {
    await pool.query("UPDATE settings SET value = value || '{\"bankOverdraftLimit\": 500}'::jsonb WHERE key = 'treasury'");
    await pay('1200', '500', b);
    assert.equal(await gl('1200', b), -500);
    await assert.rejects(pay('1200', '0.01', b), (e) => e.statusCode === 409);
  } finally {
    await pool.query("UPDATE settings SET value = $1 WHERE key = 'treasury'", [saved]);
  }
});

test('the reconciliation report shows each control account against its documents and finds a gap', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const finance = require('../src/modules/ledger/finance.service');
  const b = await branch();
  const reader = await mkUser(['financial_director'], b);
  await cashier.openShift('1500', await mkUser(['cashier'], b), { varianceReason: 'عهدة افتتاحية' });
  let report = await finance.reconciliation(reader);
  assert.deepEqual(report.items.map((i) => i.key), ['cash', 'inventory', 'receivables', 'doctors', 'providers', 'advances', 'suppliers']);
  const cash = () => report.items.find((i) => i.key === 'cash');
  assert.deepEqual([cash().book, cash().documents, cash().difference, cash().reconciled], [1500, 1500, 0, true]);
  assert.equal(report.reconciled, true);
  // Cash booked with no drawer document behind it is exposed, not absorbed.
  await withTransaction((client) => ledger.postBalancedJournal(client, {
    description: 'قيد نقدية بلا مستند', branchId: b, createdBy: null, referenceType: 'manual',
    lines: [{ accountCode: '1100', debit: '300' }, { accountCode: '3300', credit: '300' }]
  }));
  report = await finance.reconciliation(reader);
  assert.deepEqual([cash().book, cash().documents, cash().difference, cash().reconciled], [1800, 1500, 300, false]);
  assert.equal(report.reconciled, false);
});
