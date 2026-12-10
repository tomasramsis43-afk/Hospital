/**
 * Cashbox: other revenue + cash expenses that need accountant approval.
 * Requires a migrated DATABASE_URL (skips on the mock DB).
 */
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Cashbox-test-1234';
const sfx = Date.now().toString(36);
const names = { cashier: `cb_cash_${sfx}`, accountant: `cb_acct_${sfx}`, both: `cb_both_${sfx}`, reception: `cb_recp_${sfx}` };
let server, base, pool;
const tokens = {};

async function call(path, { method, body, token, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key !== false && (body !== undefined || method === 'POST' || method === 'PUT')) headers['Idempotency-Key'] = key || crypto.randomUUID();
  const res = await fetch(base + path, {
    method: method || (body !== undefined ? 'POST' : 'GET'),
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const expected = async (token) => Number((await call('/api/shifts/current', { token })).body.shift.expectedBalance);
const journalLines = async (type, id) => (await pool.query(
  `SELECT l.account_code, l.debit, l.credit FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
    WHERE e.reference_type = $1 AND e.reference_id = $2 ORDER BY l.debit DESC`, [type, String(id)])).rows;

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  const auth = require('../src/modules/auth/auth.service');
  await auth.createUser({ username: names.cashier, password, fullName: 'CB Cashier', roles: ['cashier'] });
  await auth.createUser({ username: names.accountant, password, fullName: 'CB Accountant', roles: ['accountant'] });
  await auth.createUser({ username: names.both, password, fullName: 'CB Both', roles: ['cashier', 'accountant'] });
  await auth.createUser({ username: names.reception, password, fullName: 'CB Reception', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [k, u] of Object.entries(names)) {
    const r = await call('/api/auth/login', { body: { username: u, password }, key: false });
    assert.equal(r.status, 200, `login ${k}: ${JSON.stringify(r.body)}`);
    tokens[k] = r.body.token;
  }
});

test.after(async () => {
  if (server) server.close();
  if (pool) {
    await pool.query(`UPDATE shifts SET status = 'closed', closed_at = NOW(), closing_balance = opening_balance
                        WHERE status = 'open' AND user_id IN (SELECT id FROM users WHERE username = ANY($1))`, [Object.values(names)]).catch(() => {});
    await pool.end().catch(() => {});
  }
});

const live = (t) => { if (isDatabaseMock() || !base) { t.skip('requires real DATABASE_URL'); return false; } return true; };

test('income-item catalog: accounting manages it, cashier only reads active items', async (t) => {
  if (!live(t)) return;
  const forbidden = await call('/api/cashbox/income-items', { body: { nameAr: `عمولة ${sfx}` }, token: tokens.cashier });
  assert.equal(forbidden.status, 403);
  const created = await call('/api/cashbox/income-items', { body: { nameAr: `عمولة طبيب ${sfx}`, accountCode: '4300' }, token: tokens.accountant });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const dup = await call('/api/cashbox/income-items', { body: { nameAr: `عمولة طبيب ${sfx}`, accountCode: '4300' }, token: tokens.accountant });
  assert.equal(dup.status, 409);
  const badAccount = await call('/api/cashbox/income-items', { body: { nameAr: `بند ${sfx}`, accountCode: '5200' }, token: tokens.accountant });
  assert.equal(badAccount.status, 400, 'an expense account cannot back a revenue item');
  const seen = await call('/api/cashbox/income-items', { token: tokens.cashier });
  assert.ok(seen.body.some((i) => i.id === created.body.id));
  const off = await call(`/api/cashbox/income-items/${created.body.id}`, { method: 'PUT', body: { nameAr: created.body.nameAr, accountCode: '4300', active: false }, token: tokens.accountant });
  assert.equal(off.status, 200);
  const after = await call('/api/cashbox/income-items', { token: tokens.cashier });
  assert.ok(!after.body.some((i) => i.id === created.body.id), 'inactive items are hidden from the cashier');
});

let itemId;
test('collect other revenue: needs an open shift, posts a journal, moves the drawer only for cash', async (t) => {
  if (!live(t)) return;
  const item = await call('/api/cashbox/income-items', { body: { nameAr: `إيجار كافتيريا ${sfx}`, accountCode: '4300' }, token: tokens.accountant });
  itemId = item.body.id;

  const noShift = await call('/api/cashbox/receipts', { body: { itemId, amount: '100', payerName: 'د. أحمد' }, token: tokens.cashier });
  assert.equal(noShift.status, 409, 'no collection without an open shift');
  const noPerm = await call('/api/cashbox/receipts', { body: { itemId, amount: '100', payerName: 'د. أحمد' }, token: tokens.reception });
  assert.equal(noPerm.status, 403);

  await freeTreasury();
  const open = await call('/api/shifts/open', { body: { openingBalance: '100', varianceReason: 'فرق اختبار' }, token: tokens.cashier });
  assert.equal(open.status, 201, JSON.stringify(open.body));

  const cash = await call('/api/cashbox/receipts', { body: { itemId, amount: '250.50', method: 'cash', payerName: 'د. أحمد محمود', notes: 'عمولة شهر ديسمبر' }, token: tokens.cashier });
  assert.equal(cash.status, 201, JSON.stringify(cash.body));
  assert.match(cash.body.receiptNumber, /^OR\d{6}$/);
  assert.equal(Number(cash.body.amount), 250.5);
  const lines = await journalLines('other_income', cash.body.id);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].account_code, '1100');
  assert.equal(Number(lines[0].debit), 250.5);
  assert.equal(lines[1].account_code, '4300');
  assert.equal(Number(lines[1].credit), 250.5);

  const card = await call('/api/cashbox/receipts', { body: { itemId, amount: '90', method: 'card', payerName: 'شركة س' }, token: tokens.cashier });
  assert.equal(card.status, 201);
  assert.equal((await journalLines('other_income', card.body.id))[0].account_code, '1200', 'card goes to the bank account');
  assert.equal(await expected(tokens.cashier), 350.5, 'drawer = opening 100 + cash 250.50 (card is not in the drawer)');

  const bad = await call('/api/cashbox/receipts', { body: { itemId, amount: '-5', payerName: 'x' }, token: tokens.cashier });
  assert.equal(bad.status, 400);
  const list = await call('/api/cashbox/receipts', { token: tokens.cashier });
  assert.equal(list.body.length, 2);
});

let expenseId;
test('expense request does not touch the drawer until the accountant approves (any amount)', async (t) => {
  if (!live(t)) return;
  const noPerm = await call('/api/cashbox/expenses', { body: { amount: '50', beneficiary: 'x', reason: 'y' }, token: tokens.accountant });
  assert.equal(noPerm.status, 403, 'only the cashier side requests');

  const req = await call('/api/cashbox/expenses', { body: { amount: '200', beneficiary: 'مورد نظافة', reason: 'مستلزمات', expenseAccount: '5200' }, token: tokens.cashier });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  assert.equal(req.body.status, 'pending');
  expenseId = req.body.id;
  assert.equal(await expected(tokens.cashier), 350.5, 'pending request leaves the drawer unchanged');
  assert.equal((await journalLines('cash_expense', expenseId)).length, 0, 'no journal before approval');

  const byCashier = await call(`/api/cashbox/expenses/${expenseId}/decision`, { body: { decision: 'approve' }, token: tokens.cashier });
  assert.equal(byCashier.status, 403, 'the cashier cannot approve');

  const noNote = await call(`/api/cashbox/expenses/${expenseId}/decision`, { body: { decision: 'reject' }, token: tokens.accountant });
  assert.equal(noNote.status, 400, 'a rejection needs a reason');

  const approved = await call(`/api/cashbox/expenses/${expenseId}/decision`, { body: { decision: 'approve', note: 'تمام' }, token: tokens.accountant });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.status, 'approved');
  assert.ok(approved.body.paidShiftId);
  assert.equal(await expected(tokens.cashier), 150.5, 'approved expense leaves the drawer');
  const lines = await journalLines('cash_expense', expenseId);
  assert.equal(lines[0].account_code, '5200');
  assert.equal(lines[1].account_code, '1100');
  assert.equal(Number(lines[1].credit), 200);

  const again = await call(`/api/cashbox/expenses/${expenseId}/decision`, { body: { decision: 'approve' }, token: tokens.accountant });
  assert.equal(again.status, 409, 'a decided request cannot be decided twice');
});

test('reject, cancel, insufficient drawer and no self-approval', async (t) => {
  if (!live(t)) return;
  const r1 = await call('/api/cashbox/expenses', { body: { amount: '20', beneficiary: 'س', reason: 'ص' }, token: tokens.cashier });
  const rej = await call(`/api/cashbox/expenses/${r1.body.id}/decision`, { body: { decision: 'reject', note: 'غير مبرر' }, token: tokens.accountant });
  assert.equal(rej.status, 200);
  assert.equal(rej.body.status, 'rejected');
  assert.equal(await expected(tokens.cashier), 150.5, 'rejection never moves money');

  const r2 = await call('/api/cashbox/expenses', { body: { amount: '30', beneficiary: 'س', reason: 'ص' }, token: tokens.cashier });
  const other = await call(`/api/cashbox/expenses/${r2.body.id}/cancel`, { body: {}, token: tokens.both });
  assert.equal(other.status, 403, 'only the requester cancels');
  const cancelled = await call(`/api/cashbox/expenses/${r2.body.id}/cancel`, { body: {}, token: tokens.cashier });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'cancelled');

  const big = await call('/api/cashbox/expenses', { body: { amount: '99999', beneficiary: 'مورد', reason: 'كبير' }, token: tokens.cashier });
  const noFunds = await call(`/api/cashbox/expenses/${big.body.id}/decision`, { body: { decision: 'approve' }, token: tokens.accountant });
  assert.equal(noFunds.status, 409, 'the drawer cannot go negative');
  assert.equal(await expected(tokens.cashier), 150.5);

});

test('shift summary exposes other income and expenses; approvers list all, cashiers only their own', async (t) => {
  if (!live(t)) return;
  const cur = (await call('/api/shifts/current', { token: tokens.cashier })).body.shift;
  assert.equal(Number(cur.otherIncome.total), 340.5);
  assert.equal(cur.otherIncome.count, 2);
  assert.equal(Number(cur.expenses.approved), 200);
  const mineOnly = await call('/api/cashbox/expenses', { token: tokens.cashier });
  assert.ok(mineOnly.body.length >= 3);
  const names2 = await pool.query('SELECT id FROM users WHERE username = $1', [names.cashier]);
  assert.ok(mineOnly.body.every((e) => e.requestedBy === names2.rows[0].id), 'a cashier only sees their own requests');
  const pending = await call('/api/cashbox/expenses?status=pending', { token: tokens.accountant });
  assert.ok(pending.body.every((e) => e.status === 'pending'));
  const audit = await pool.query(`SELECT DISTINCT action FROM audit_log WHERE action LIKE 'cashbox.%'`);
  const acts = audit.rows.map((r) => r.action);
  for (const a of ['cashbox.collect', 'cashbox.expense.request', 'cashbox.expense.approve', 'cashbox.expense.reject', 'cashbox.expense.cancel']) {
    assert.ok(acts.includes(a), `audit log has ${a}`);
  }

  // a user who holds both permissions still cannot approve their own request (the treasury passes to them,
  // so this runs after the cashier's shift has been read)
  await freeTreasury();
  await call('/api/shifts/open', { body: { openingBalance: '500', varianceReason: 'فرق اختبار' }, token: tokens.both });
  const mine = await call('/api/cashbox/expenses', { body: { amount: '10', beneficiary: 'س', reason: 'ص' }, token: tokens.both });
  assert.equal(mine.status, 201, JSON.stringify(mine.body));
  const self = await call(`/api/cashbox/expenses/${mine.body.id}/decision`, { body: { decision: 'approve' }, token: tokens.both });
  assert.equal(self.status, 403, 'no self-approval');
  const ok = await call(`/api/cashbox/expenses/${mine.body.id}/decision`, { body: { decision: 'approve' }, token: tokens.accountant });
  assert.equal(ok.status, 200);
});
