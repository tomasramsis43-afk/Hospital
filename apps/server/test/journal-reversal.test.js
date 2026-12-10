/**
 * Reversing a manual journal (finding F-GL-07 of the forensic audit): the original stays, a linked
 * entry with the lines swapped cancels it, once; entries posted for documents are not reversed here.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const ledger = require('../src/modules/ledger/ledger.service');
const finance = require('../src/modules/ledger/finance.service');
const cashier = require('../src/modules/cashier/cashier.service');

const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`.toUpperCase();
let pool;

async function branchUser(roles = ['accountant']) {
  const { rows: [b] } = await pool.query("INSERT INTO branches (code, name) VALUES ($1, 'فرع عكس') RETURNING id", [uniq('JR').slice(0, 20)]);
  const u = await auth.createUser({ username: uniq('jr_').toLowerCase(), password: 'Journal-reverse-2026!', fullName: 'JR', roles });
  return { id: u.id, roles, branchId: b.id };
}
async function balances(branchId) {
  const { rows } = await pool.query(
    `SELECT l.account_code, SUM(l.debit - l.credit)::numeric(14,2)::text AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.branch_id = $1 AND e.status = 'posted' GROUP BY 1 ORDER BY 1`, [branchId]);
  return Object.fromEntries(rows.map((r) => [r.account_code, Number(r.v)]));
}
async function rejects(fn, status) {
  await assert.rejects(fn, (e) => { assert.equal(e.statusCode, status, `${e.statusCode} ${e.message}`); return true; });
}
const manual = (user, entryDate) => ledger.postJournal({
  description: 'إيجار مسجل خطأ', entryDate,
  lines: [{ accountCode: '5200', debit: '1200' }, { accountCode: '1200', credit: '1000' }, { accountCode: '2100', credit: '200' }]
}, user);

test.before(async () => { await initDb({}); pool = getPool(); });
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('a manual journal is reversed once by a linked entry that cancels every line', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const user = await branchUser();
  const original = await manual(user);
  await rejects(() => ledger.reverseJournal(original.id, {}, user), 400);
  const reversal = await ledger.reverseJournal(original.id, { reason: 'حساب خطأ' }, user);
  assert.equal(String(reversal.reversalOf), String(original.id));
  assert.equal(reversal.referenceType, 'journal_reversal');
  assert.deepEqual(reversal.lines.map((l) => [l.accountCode, l.debit, l.credit]),
    [['5200', 0, 1200], ['1200', 1000, 0], ['2100', 200, 0]]);
  for (const v of Object.values(await balances(user.branchId))) assert.equal(v, 0);
  // The original is untouched and points to its reversal.
  const again = await ledger.getJournal(original.id, user);
  assert.equal(again.status, 'posted');
  assert.equal(again.reversedBy.entry_number, reversal.entryNumber);
  await rejects(() => ledger.reverseJournal(original.id, { reason: 'مرة ثانية' }, user), 409);
  await rejects(() => ledger.reverseJournal(reversal.id, { reason: 'عكس العكس' }, user), 409);
});

test('an entry posted for a document is not reversed by hand', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const user = await branchUser();
  const shift = await cashier.openShift('300', { ...user, roles: ['cashier'] }, { varianceReason: 'عهدة' });
  const { rows: [e] } = await pool.query("SELECT id FROM journal_entries WHERE reference_type = 'opening_float' AND reference_id = $1", [String(shift.id)]);
  await rejects(() => ledger.reverseJournal(e.id, { reason: 'تجربة' }, user), 409);
  await rejects(() => ledger.reverseJournal(999999999, { reason: 'تجربة' }, user), 404);
});

test('a journal in a closed month is reversed today, in an open period', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const user = await branchUser(['financial_director']);
  const original = await manual(user, '2025-01-15');
  await finance.closePeriod({ year: 2025, month: 1 }, user);
  const reversal = await ledger.reverseJournal(original.id, { reason: 'تصحيح بعد الإقفال' }, user);
  const { rows: [r] } = await pool.query("SELECT entry_date = (NOW() AT TIME ZONE 'Africa/Cairo')::date AS today FROM journal_entries WHERE id = $1", [reversal.id]);
  assert.equal(r.today, true);
  for (const v of Object.values(await balances(user.branchId))) assert.equal(v, 0);
});
