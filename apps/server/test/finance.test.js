/**
 * Integration tests: trial balance filters, balance sheet, cash flow, period closing,
 * team fee payments and revenue breakdown. Entries are dated in 2021 so they stay apart from
 * the other test files (accounting-reports uses 2020). Needs a freshly migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const { fund } = require('./helpers/funds');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
let server;
let base;
let token;
let recToken;
let doctorId;

async function call(path, body, tok, method, key = crypto.randomUUID()) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const loginAs = async (username) => {
  const r = await call('/api/auth/login', { username, password });
  assert.strictEqual(r.status, 200, `login ${username}`);
  return r.body.token;
};
const journal = (entryDate, lines, description = 'test') =>
  call('/api/accounting/journals', { entryDate, description, lines }, token);

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `fin_admin_${suffix}`, password, fullName: 'Fin Admin', roles: ['super_admin'] });
  await auth.createUser({ username: `fin_rec_${suffix}`, password, fullName: 'Fin Reception', roles: ['reception'] });
  const doctor = await auth.createUser({ username: `fin_doc_${suffix}`, password, fullName: `Fin Doctor ${suffix}`, roles: ['doctor'] });
  doctorId = doctor.id;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  token = await loginAs(`fin_admin_${suffix}`);
  recToken = await loginAs(`fin_rec_${suffix}`);
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('finance endpoints refuse reception and anonymous callers', async () => {
  for (const path of ['/api/accounting/balance-sheet', '/api/accounting/cash-flow?from=2021-01-01',
    '/api/accounting/periods', '/api/accounting/team-fees', '/api/accounting/revenue-breakdown']) {
    assert.strictEqual((await call(path, null, recToken)).status, 403, path);
    assert.strictEqual((await call(path)).status, 401, path);
  }
  assert.strictEqual((await call('/api/accounting/periods/close', { year: 2021, month: 3 }, recToken)).status, 403);
  assert.strictEqual((await call('/api/accounting/team-fees/pay', { userId: 1, amount: 1 }, recToken)).status, 403);
});

test('trial balance honours date range and ignores voided entries', async () => {
  // capital, a sale and an expense in March 2021, one entry outside the range, one voided
  assert.strictEqual((await journal('2021-03-02', [{ accountCode: '1100', debit: 500 }, { accountCode: '3100', credit: 500 }], 'capital')).status, 201);
  assert.strictEqual((await journal('2021-03-10', [{ accountCode: '1100', debit: 100 }, { accountCode: '4100', credit: 100 }], 'sale')).status, 201);
  assert.strictEqual((await journal('2021-03-15', [{ accountCode: '5200', debit: 30 }, { accountCode: '1100', credit: 30 }], 'expense')).status, 201);
  assert.strictEqual((await journal('2021-04-05', [{ accountCode: '1100', debit: 9 }, { accountCode: '4100', credit: 9 }], 'april')).status, 201);
  // A posted journal is append-only (migration 0083), so the voided entry is stored voided.
  const { rows: [voided] } = await getPool().query(
    `INSERT INTO journal_entries (entry_number, entry_date, description, status, branch_id)
     VALUES ($1, '2021-03-20', 'to void', 'voided', 1) RETURNING id`, [`JVT-FIN-${suffix}`]);
  await getPool().query(
    `INSERT INTO journal_lines (entry_id, account_code, debit, credit) VALUES ($1, '1100', 7, 0), ($1, '4100', 0, 7)`,
    [voided.id]);

  const tb = await call('/api/accounting/trial-balance?from=2021-03-01&to=2021-03-31', null, token);
  assert.strictEqual(tb.status, 200);
  assert.strictEqual(tb.body.totalDebit, 630);
  assert.strictEqual(tb.body.totalCredit, 630);
  assert.strictEqual(tb.body.balanced, true);
  const income = await call('/api/accounting/income-statement?from=2021-03-01&to=2021-03-31', null, token);
  assert.strictEqual(income.body.totalRevenue, 100);
  assert.strictEqual(income.body.netIncome, 70);
});

test('balance sheet balances and shows current earnings', async () => {
  const bs = await call('/api/accounting/balance-sheet?asOf=2021-03-31', null, token);
  assert.strictEqual(bs.status, 200);
  assert.strictEqual(bs.body.totalAssets, 570);
  assert.strictEqual(bs.body.totalLiabilities, 0);
  assert.strictEqual(bs.body.currentEarnings, 70);
  assert.strictEqual(bs.body.totalEquity, 570);
  assert.strictEqual(bs.body.balanced, true);
  assert.strictEqual((await call('/api/accounting/balance-sheet?asOf=nope', null, token)).status, 400);
});

test('cash flow splits operating and financing and reconciles to the balance', async () => {
  const cf = await call('/api/accounting/cash-flow?from=2021-03-01&to=2021-03-31', null, token);
  assert.strictEqual(cf.status, 200);
  assert.strictEqual(cf.body.opening, 0);
  assert.strictEqual(cf.body.operating.inflows, 100);
  assert.strictEqual(cf.body.operating.outflows, 30);
  assert.strictEqual(cf.body.operating.net, 70);
  assert.strictEqual(cf.body.financing.net, 500);
  assert.strictEqual(cf.body.netChange, 570);
  assert.strictEqual(cf.body.closing, 570);

  // The next month opens with March's closing cash.
  const april = await call('/api/accounting/cash-flow?from=2021-04-01&to=2021-04-30', null, token);
  assert.strictEqual(april.body.opening, 570);
  assert.strictEqual(april.body.closing, 579);

  assert.strictEqual((await call('/api/accounting/cash-flow', null, token)).status, 400, 'from is required');
  assert.strictEqual((await call('/api/accounting/cash-flow?from=2021-05-01&to=2021-04-01', null, token)).status, 400);
});

test('period closing blocks backdated entries until reopened', async () => {
  const close = { year: 2021, month: 3 };
  assert.strictEqual((await call('/api/accounting/periods/close', { year: 2021, month: 13 }, token)).status, 400);
  const now = new Date();
  assert.strictEqual((await call('/api/accounting/periods/close', { year: now.getFullYear(), month: now.getMonth() + 1 }, token)).status, 409, 'month not over yet');

  assert.strictEqual((await call('/api/accounting/periods/close', close, token)).status, 200);
  assert.strictEqual((await call('/api/accounting/periods/close', close, token)).status, 409, 'already closed');

  const blocked = await journal('2021-03-25', [{ accountCode: '1100', debit: 1 }, { accountCode: '4100', credit: 1 }]);
  assert.strictEqual(blocked.status, 409);
  // other months and today's entries are unaffected
  assert.strictEqual((await journal('2021-04-06', [{ accountCode: '1100', debit: 1 }, { accountCode: '4100', credit: 1 }])).status, 201);
  assert.strictEqual((await call('/api/accounting/journals', { description: 'today', lines: [{ accountCode: '1100', debit: 1 }, { accountCode: '4100', credit: 1 }] }, token)).status, 201);

  // the database refuses it too, even without the service check
  await assert.rejects(getPool().query(
    "INSERT INTO journal_entries (entry_number, entry_date, status, branch_id) VALUES ($1, '2021-03-26', 'posted', 1)", ['TRG-' + suffix]));

  assert.strictEqual((await call('/api/accounting/periods/reopen', close, token)).status, 400, 'reason required');
  assert.strictEqual((await call('/api/accounting/periods/reopen', { ...close, reason: 'correction' }, token)).status, 200);
  assert.strictEqual((await call('/api/accounting/periods/reopen', { ...close, reason: 'again' }, token)).status, 404);
  assert.strictEqual((await journal('2021-03-25', [{ accountCode: '1100', debit: 1 }, { accountCode: '4100', credit: 1 }])).status, 201);
  const periods = await call('/api/accounting/periods', null, token);
  assert.strictEqual(periods.body.find((p) => p.year === 2021 && p.month === 3).status, 'open');
});

test('team fees: balance from completed surgeries, payment posts a journal, no overpaying', async () => {
  const pool = getPool();
  const p = await call('/api/patients', { fullName: `Fin Patient ${suffix}`, phone: '010' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0') }, token);
  assert.strictEqual(p.status, 201);
  const { rows: [room] } = await pool.query('SELECT id FROM operating_rooms LIMIT 1');
  const mk = async (status, hour) => {
    const { rows: [s] } = await pool.query(
      `INSERT INTO surgeries (patient_id, room_id, surgeon_id, procedure_name, scheduled_at, ends_at, status, branch_id)
       VALUES ($1,$2,$3,'test', $4::timestamptz, $4::timestamptz + interval '1 hour', $5, 1) RETURNING id`,
      [p.body.id, room.id, doctorId, `2021-06-01T${hour}:00:00Z`, status]);
    await pool.query("INSERT INTO surgery_team (surgery_id, user_id, role, fee) VALUES ($1,$2,'surgeon',$3)", [s.id, doctorId, status === 'completed' ? '300' : '999']);
  };
  await mk('completed', '08');
  await mk('scheduled', '10'); // not completed: not owed yet

  const mine = async () => (await call('/api/accounting/team-fees', null, token)).body.find((b) => b.userId === doctorId);
  assert.deepStrictEqual([(await mine()).owed, (await mine()).paid, (await mine()).balance], [300, 0, 300]);

  assert.strictEqual((await call('/api/accounting/team-fees/pay', { userId: doctorId, amount: 0 }, token)).status, 400);
  assert.strictEqual((await call('/api/accounting/team-fees/pay', { userId: doctorId, amount: 10, method: 'cheque' }, token)).status, 400);
  assert.strictEqual((await call('/api/accounting/team-fees/pay', { userId: 999999999, amount: 10 }, token)).status, 404);
  assert.strictEqual((await call('/api/accounting/team-fees/pay', { userId: doctorId, amount: 300.01 }, token)).status, 409);

  await fund('1110', 100);
  await fund('1200', 200);
  const payKey = crypto.randomUUID();
  const paid = await call('/api/accounting/team-fees/pay', { userId: doctorId, amount: 100, method: 'cash' }, token, undefined, payKey);
  assert.strictEqual(paid.status, 201);
  // pressing again after a timeout sends the same key: the first payment is replayed, not paid twice
  const again = await call('/api/accounting/team-fees/pay', { userId: doctorId, amount: 100, method: 'cash' }, token, undefined, payKey);
  assert.strictEqual(again.body.journal, paid.body.journal);
  assert.strictEqual(paid.body.remaining, 200);
  const { rows: lines } = await pool.query(
    `SELECT l.account_code, l.debit::text AS debit, l.credit::text AS credit FROM journal_entries e
       JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.reference_type = 'team_fee_payment' AND e.entry_number = $1 ORDER BY l.account_code`, [paid.body.journal]);
  assert.deepStrictEqual(lines.map((l) => [l.account_code, l.debit, l.credit]), [['1110', '0.00', '100.00'], ['2400', '100.00', '0.00']]);

  assert.strictEqual((await mine()).balance, 200);
  assert.strictEqual((await call('/api/accounting/team-fees/pay', { userId: doctorId, amount: 250 }, token)).status, 409);
  assert.strictEqual((await call('/api/accounting/team-fees/pay', { userId: doctorId, amount: 200, method: 'bank' }, token)).status, 201);
  assert.strictEqual((await mine()).balance, 0);
});

test('revenue breakdown groups invoices by doctor and by specialty and skips voided and draft ones', async () => {
  const pool = getPool();
  const p = await call('/api/patients', { fullName: `Fin Rev ${suffix}`, phone: '010' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0') }, token);
  const { rows: [visit] } = await pool.query(
    `INSERT INTO visits (visit_number, patient_id, specialty, doctor_id, status, branch_id)
     VALUES ($1,$2,$3,$4,'open',1) RETURNING id`, ['FV-' + suffix, p.body.id, `Spec-${suffix}`, doctorId]);
  // What is still owed counts invoices whose issue the books carry (F-RPT-01), so the issued ones get
  // their invoice_issue entry as approval would have written it.
  const inv = async (n, total, paid, status) => {
    const { rows: [i] } = await pool.query(
      `INSERT INTO invoices (invoice_number, visit_id, patient_id, total, subtotal, paid_amount, status, branch_id, created_at)
       VALUES ($1,$2,$3,$4,$4,$5,$6,1,'2021-05-10') RETURNING id`, [`FI-${suffix}-${n}`, visit.id, p.body.id, total, paid, status]);
    if (['partial', 'paid'].includes(status)) {
      await pool.query(
        `INSERT INTO journal_entries (entry_number, entry_date, branch_id, reference_type, reference_id)
         VALUES ($1, '2021-05-10', 1, 'invoice_issue', $2)`, [`FJ-${suffix}-${n}`, String(i.id)]);
    }
  };
  await inv(1, '200', '50', 'partial');
  await inv(2, '100', '100', 'paid');
  await inv(3, '999', '0', 'voided');
  await inv(4, '777', '0', 'draft');

  const byDoctor = await call('/api/accounting/revenue-breakdown?by=doctor&from=2021-05-01&to=2021-05-31', null, token);
  assert.strictEqual(byDoctor.status, 200);
  const doc = byDoctor.body.items.find((i) => i.name === `Fin Doctor ${suffix}`);
  assert.deepStrictEqual([doc.invoices, doc.invoiced, doc.paid, doc.outstanding], [2, 300, 150, 150]);

  const bySpec = await call('/api/accounting/revenue-breakdown?by=specialty&from=2021-05-01&to=2021-05-31', null, token);
  assert.strictEqual(bySpec.body.items.find((i) => i.name === `Spec-${suffix}`).invoiced, 300);
  assert.strictEqual((await call('/api/accounting/revenue-breakdown?by=nurse', null, token)).status, 400);
});

test('a pharmacy sale cannot record more paid than its total or more discount than its subtotal', async () => {
  const pool = getPool();
  const insert = (subtotal, discount, total, paid) => pool.query(
    `INSERT INTO pharmacy_sales (invoice_number, subtotal, discount, total, paid_amount, payment_method, branch_id)
     VALUES ($1, $2, $3, $4, $5, 'card', 1)`, [`PHT-${suffix}-${crypto.randomBytes(2).toString('hex')}`, subtotal, discount, total, paid]);
  await assert.rejects(insert('100', '0', '100', '100.01'), /pharmacy_sales_paid_not_over_total/);
  await assert.rejects(insert('100', '150', '0', '0'), /pharmacy_sales_discount_not_over_subtotal/);
  await insert('100', '10', '90', '90');
});
