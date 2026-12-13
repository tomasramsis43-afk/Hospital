/**
 * Integration coverage for accounting report scope (branch, date range, and posted status).
 * Requires a migrated PostgreSQL database; skips when the explicit mock DB is enabled.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const ledger = require('../src/modules/ledger/ledger.service');
const { businessToday } = require('../src/core/time/businessDay');

const suffix = crypto.randomUUID();
let pool;
let branchId;
let mainBranchId;

async function createJournal({ branch, date, status = 'posted', amount, key }) {
  const referenceId = `${suffix}:${key}`;
  const { rows } = await pool.query(
    `INSERT INTO journal_entries
       (entry_number, entry_date, description, reference_type, reference_id, status, branch_id)
     VALUES ($1, $2::date, 'accounting report scope test', 'accounting_report_test', $3, $4, $5)
     RETURNING id`,
    [`JVT-${suffix.slice(0, 8)}-${key}`, date, referenceId, status, branch]
  );
  await pool.query(
    `INSERT INTO journal_lines (entry_id, account_code, debit, credit, line_memo)
     VALUES ($1, '1100', $2, 0, 'scope test'), ($1, '4100', 0, $2, 'scope test')`,
    [rows[0].id, amount]
  );
}

function account(report, code) {
  return report.accounts.find((item) => item.code === code) || { debit: 0, credit: 0 };
}

function roundedDelta(after, before, field) {
  return Number((Number(after[field]) - Number(before[field])).toFixed(2));
}

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;

  // Two branches of its own: the journal is append-only (migration 0083), so the entries
  // this test posts stay, and must not land on a branch other test files report on.
  const mkBranch = async (label) => (await pool.query(
    `INSERT INTO branches (name, code) VALUES ($1, $2) RETURNING id`,
    [`Accounting report test ${label} ${suffix}`, `AR${label}-${suffix.slice(0, 10)}`]
  )).rows[0].id;
  mainBranchId = await mkBranch('A');
  branchId = await mkBranch('B');
});

test.after(async () => {
  // Nothing to delete: posted journals are append-only and the test's branches hold them.
  if (pool) await pool.end().catch(() => {});
});

test('trial balance, income statement, and dashboard exclude other branches and unposted entries', async (t) => {
  if (!pool || isDatabaseMock()) {
    t.skip('requires a real PostgreSQL database');
    return;
  }

  const user = { branchId: mainBranchId };
  const reportDate = '2020-05-15';
  const reportBefore = await ledger.trialBalance({ from: reportDate, to: reportDate }, user);
  const incomeBefore = await ledger.incomeStatement({ from: reportDate, to: reportDate }, user);
  const dashboardBefore = await ledger.dashboard(user);

  await createJournal({ branch: mainBranchId, date: reportDate, amount: '13.27', key: 'range-posted' });
  await createJournal({ branch: branchId, date: reportDate, amount: '211.02', key: 'other-branch' });
  await createJournal({ branch: mainBranchId, date: reportDate, status: 'draft', amount: '307.03', key: 'draft' });
  await createJournal({ branch: mainBranchId, date: reportDate, status: 'voided', amount: '401.04', key: 'voided' });
  await createJournal({ branch: mainBranchId, date: '2020-05-16', amount: '503.05', key: 'outside-range' });

  const today = businessToday();
  await createJournal({ branch: mainBranchId, date: today, amount: '17.19', key: 'dashboard-posted' });
  await createJournal({ branch: branchId, date: today, amount: '23.08', key: 'dashboard-other-branch' });
  await createJournal({ branch: mainBranchId, date: today, status: 'draft', amount: '29.07', key: 'dashboard-draft' });
  await createJournal({ branch: mainBranchId, date: today, status: 'voided', amount: '31.06', key: 'dashboard-voided' });

  const reportAfter = await ledger.trialBalance({ from: reportDate, to: reportDate }, user);
  const incomeAfter = await ledger.incomeStatement({ from: reportDate, to: reportDate }, user);
  const dashboardAfter = await ledger.dashboard(user);

  assert.equal(roundedDelta(account(reportAfter, '1100'), account(reportBefore, '1100'), 'debit'), 13.27);
  assert.equal(roundedDelta(account(reportAfter, '4100'), account(reportBefore, '4100'), 'credit'), 13.27);
  assert.equal(roundedDelta(reportAfter, reportBefore, 'totalDebit'), 13.27);
  assert.equal(roundedDelta(reportAfter, reportBefore, 'totalCredit'), 13.27);
  assert.equal(reportAfter.balanced, true);

  assert.equal(Number((incomeAfter.totalRevenue - incomeBefore.totalRevenue).toFixed(2)), 13.27);
  assert.equal(Number((incomeAfter.netIncome - incomeBefore.netIncome).toFixed(2)), 13.27);

  assert.equal(Number((dashboardAfter.monthRevenue - dashboardBefore.monthRevenue).toFixed(2)), 17.19);
  assert.equal(Number((dashboardAfter.cashBalance - dashboardBefore.cashBalance).toFixed(2)), 533.51);
});
