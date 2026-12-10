/**
 * Ledger integrity rules of migration 0083 (findings F-GL-01/02/03/05/06 of the forensic audit):
 * the posted journal is append-only, lines go only to active detail accounts outside closed
 * periods, every entry balances, and an account with postings keeps its type and its balance.
 * Needs a freshly migrated database in DATABASE_URL; skips on the mock database.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { initDb, getPool, isDatabaseMock, withTransaction } = require('../src/core/db/pool');
const ledger = require('../src/modules/ledger/ledger.service');

const suffix = crypto.randomBytes(4).toString('hex');
let pool;
let branchId;
let user;

async function entry(client, date = '2019-06-10') {
  const { rows } = await client.query(
    `INSERT INTO journal_entries (entry_number, entry_date, description, status, branch_id)
     VALUES ('JVI-' || $1 || '-' || nextval('journal_entry_seq'), $2::date, 'integrity test', 'posted', $3) RETURNING id`,
    [suffix, date, branchId]);
  return rows[0].id;
}
const lines = (client, id, rows) => client.query(
  `INSERT INTO journal_lines (entry_id, account_code, debit, credit) VALUES ${rows.map((_, i) => `($1, $${i * 3 + 2}, $${i * 3 + 3}, $${i * 3 + 4})`).join(', ')}`,
  [id, ...rows.flat()]);
const refused = (err) => err.code === 'HL001' || /append-only|مقفلة/.test(err.message);

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  branchId = (await pool.query(
    `INSERT INTO branches (name, code) VALUES ($1, $2) RETURNING id`, [`Ledger integrity ${suffix}`, `LI-${suffix}`])).rows[0].id;
  user = { id: null, branchId, roles: ['super_admin'] };
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

const real = (t) => { if (!pool || isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return false; } return true; };

test('a posted journal entry and its lines cannot be updated or deleted', async (t) => {
  if (!real(t)) return;
  const id = await withTransaction(async (c) => { const e = await entry(c); await lines(c, e, [['1100', 50, 0], ['4100', 0, 50]]); return e; });
  await assert.rejects(pool.query('UPDATE journal_lines SET debit = 5 WHERE entry_id = $1 AND debit > 0', [id]), refused);
  await assert.rejects(pool.query("UPDATE journal_entries SET entry_date = '2001-01-01' WHERE id = $1", [id]), refused);
  await assert.rejects(pool.query('DELETE FROM journal_lines WHERE entry_id = $1', [id]), refused);
  await assert.rejects(pool.query('DELETE FROM journal_entries WHERE id = $1', [id]), refused);
  const { rows } = await pool.query('SELECT SUM(debit) AS d FROM journal_lines WHERE entry_id = $1', [id]);
  assert.equal(Number(rows[0].d), 50);
});

test('an unbalanced entry is refused at commit, even when written straight to the tables', async (t) => {
  if (!real(t)) return;
  await assert.rejects(withTransaction(async (c) => {
    const e = await entry(c); await lines(c, e, [['1100', 100, 0], ['4100', 0, 90]]);
  }), (err) => err.code === 'HL001' && /غير متوازن/.test(err.message));
});

test('header and inactive accounts do not accept postings', async (t) => {
  if (!real(t)) return;
  await assert.rejects(withTransaction(async (c) => {
    const e = await entry(c); await lines(c, e, [['1000', 10, 0], ['4100', 0, 10]]);
  }), (err) => err.code === 'HL001' && /تجميعي/.test(err.message));
  await assert.rejects(ledger.postJournal({ entryDate: '2019-06-11', lines: [
    { accountCode: '1000', debit: 10 }, { accountCode: '4100', credit: 10 }] }, user),
  (err) => err.statusCode === 400 && /تجميعي/.test(err.message));

  const code = `9${suffix.slice(0, 5)}`;
  await ledger.upsertAccount({ code, nameAr: 'حساب اختبار غير نشط', type: 'expense', active: false }, user);
  await assert.rejects(ledger.postJournal({ entryDate: '2019-06-11', lines: [
    { accountCode: code, debit: 10 }, { accountCode: '1100', credit: 10 }] }, user),
  (err) => err.statusCode === 400 && /غير نشط/.test(err.message));
});

test('an account with postings keeps its type, stays a detail account, and stays active while it has a balance', async (t) => {
  if (!real(t)) return;
  const code = `8${suffix.slice(0, 5)}`;
  await ledger.upsertAccount({ code, nameAr: 'مصروف اختبار', type: 'expense' }, user);
  await ledger.postJournal({ entryDate: '2019-06-12', lines: [
    { accountCode: code, debit: 55 }, { accountCode: '1100', credit: 55 }] }, user);

  for (const change of [{ type: 'liability' }, { isPostable: false }, { active: false }]) {
    await assert.rejects(ledger.upsertAccount({ code, nameAr: 'مصروف اختبار', type: 'expense', ...change }, user),
      (err) => err.code === 'HL001', JSON.stringify(change));
  }
  const tb = await ledger.trialBalance({}, user);
  assert.equal(tb.balanced, true);
  assert.equal(tb.accounts.find((a) => a.code === code).debit, 55);

  // Once the balance is cleared the account may be retired, and the trial balance still shows its history.
  await ledger.postJournal({ entryDate: '2019-06-13', lines: [
    { accountCode: '1100', debit: 55 }, { accountCode: code, credit: 55 }] }, user);
  await ledger.upsertAccount({ code, nameAr: 'مصروف اختبار', type: 'expense', active: false }, user);
  const after = await ledger.trialBalance({}, user);
  assert.equal(after.balanced, true);
  assert.ok(after.accounts.find((a) => a.code === code), 'inactive account with postings stays in the trial balance');
});

test('a line cannot be added to an entry dated in a closed period', async (t) => {
  if (!real(t)) return;
  const id = await withTransaction(async (c) => { const e = await entry(c, '2019-02-10'); await lines(c, e, [['1100', 20, 0], ['4100', 0, 20]]); return e; });
  await pool.query(
    `INSERT INTO accounting_periods (branch_id, period_year, period_month, status) VALUES ($1, 2019, 2, 'closed')`, [branchId]);
  await assert.rejects(withTransaction(async (c) => {
    await lines(c, id, [['1100', 5, 0], ['4100', 0, 5]]);
  }), (err) => /مقفلة/.test(err.message));
});

test('a manual journal cannot claim a system document reference or a future date (F-GL-08)', async (t) => {
  if (!real(t)) return;
  const entry = await ledger.postJournal({
    entryDate: '2019-06-14', description: 'forged reference',
    referenceType: 'invoice_void', referenceId: '999999',
    lines: [{ accountCode: '1100', debit: 5 }, { accountCode: '4100', credit: 5 }]
  }, user);
  const { rows } = await pool.query('SELECT reference_type, reference_id FROM journal_entries WHERE id = $1', [entry.id]);
  assert.equal(rows[0].reference_type, null);
  assert.equal(rows[0].reference_id, null);

  const tomorrow = new Date(Date.now() + 2 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  await assert.rejects(ledger.postJournal({ entryDate: tomorrow, lines: [
    { accountCode: '1100', debit: 5 }, { accountCode: '4100', credit: 5 }] }, user),
  (err) => err.statusCode === 400 && /مستقبلي/.test(err.message));
  await assert.rejects(ledger.postJournal({ entryDate: '2019-02-30', lines: [
    { accountCode: '1100', debit: 5 }, { accountCode: '4100', credit: 5 }] }, user),
  (err) => err.statusCode === 400);
});

test('the manual journal route validates its body and drops reference fields', () => {
  const { validate } = require('../src/middleware/validate');
  const run = (body) => { const req = { body }; let error; validate('manualJournal')(req, {}, (e) => { error = e; }); return { req, error }; };
  const ok = run({ description: 'x', referenceType: 'invoice_issue', referenceId: '1',
    lines: [{ accountCode: '1100', debit: 10, credit: 0 }, { accountCode: '4100', credit: '10' }] });
  assert.equal(ok.error, undefined);
  assert.equal(ok.req.body.referenceType, undefined);
  assert.equal(ok.req.body.referenceId, undefined);
  assert.equal(run({ lines: [{ accountCode: '1100', debit: 10 }] }).error.statusCode, 400);
  assert.equal(run({ lines: [{ accountCode: '1100', debit: -10 }, { accountCode: '4100', credit: 10 }] }).error.statusCode, 400);
  assert.equal(run({ lines: [{ accountCode: '1100', debit: '1.234' }, { accountCode: '4100', credit: 1 }] }).error.statusCode, 400);
});
