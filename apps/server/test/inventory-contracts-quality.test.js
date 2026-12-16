/**
 * Integration tests: inventory, blood bank, contracts/insurance claims, quality.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
const phone = '010' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
let server;
let base;
let token;
let recToken;
let patientId;

async function call(path, body, tok, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function loginAs(username) {
  const r = await call('/api/auth/login', { username, password });
  assert.strictEqual(r.status, 200, `login ${username}`);
  return r.body.token;
}

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `icq_admin_${suffix}`, password, fullName: 'ICQ Admin', roles: ['super_admin'] });
  await auth.createUser({ username: `icq_rec_${suffix}`, password, fullName: 'ICQ Reception', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  token = await loginAs(`icq_admin_${suffix}`);
  recToken = await loginAs(`icq_rec_${suffix}`);
  const p = await call('/api/patients', { fullName: `Icq Patient ${suffix}`, phone, bloodType: 'AB-' }, token);
  assert.strictEqual(p.status, 201);
  patientId = p.body.id;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('write endpoints refuse reception and anonymous callers', async () => {
  assert.strictEqual((await call('/api/inventory/items', { sku: 'X', name: 'X' }, recToken)).status, 403);
  assert.strictEqual((await call('/api/blood/units', { bloodType: 'O+', expiryDate: day(10) }, recToken)).status, 403);
  assert.strictEqual((await call('/api/contracts', { companyName: 'X' }, recToken)).status, 403);
  assert.strictEqual((await call('/api/inventory/items')).status, 401);
  assert.strictEqual((await call('/api/blood/summary')).status, 401);
});

test('inventory: stock in/out, no negative stock, validation, low-stock filter', async () => {
  const sku = `INV-${suffix}`.toUpperCase();
  const item = await call('/api/inventory/items', { sku, name: 'Gauze', category: 'supply', minStock: 5, quantity: 0 }, token);
  assert.strictEqual(item.status, 201);

  assert.strictEqual((await call('/api/inventory/move', { sku, quantity: 10, type: 'in', lotNumber: 'L1' }, token)).status, 201);
  assert.strictEqual((await call('/api/inventory/move', { sku, quantity: 4, type: 'out', reason: 'ward' }, token)).status, 201);

  const items = await call('/api/inventory/items?category=supply', null, token);
  const mine = items.body.find((i) => i.sku === sku);
  assert.strictEqual(Number(mine.quantity), 6);

  // Cannot take out more than is in stock; stock is unchanged afterwards.
  assert.strictEqual((await call('/api/inventory/move', { sku, quantity: 7, type: 'out' }, token)).status, 409);
  const { rows } = await getPool().query('SELECT quantity FROM inventory_items WHERE sku = $1', [sku]);
  assert.strictEqual(Number(rows[0].quantity), 6);

  assert.strictEqual((await call('/api/inventory/move', { sku, quantity: 0, type: 'in' }, token)).status, 400);
  assert.strictEqual((await call('/api/inventory/move', { sku: 'NOPE-' + suffix, quantity: 1, type: 'in' }, token)).status, 404);

  // Dropping to or below the minimum shows in the low-stock list.
  assert.strictEqual((await call('/api/inventory/move', { sku, quantity: 3, type: 'out' }, token)).status, 201);
  const low = await call('/api/inventory/items?lowStockOnly=true', null, token);
  assert.ok(low.body.some((i) => i.sku === sku));
});

test('blood bank: add, issue once, expired units are refused', async () => {
  assert.strictEqual((await call('/api/blood/units', { bloodType: 'Z+', expiryDate: day(10) }, token)).status, 400);

  const unit = await call('/api/blood/units', { bloodType: 'AB-', expiryDate: day(20) }, token);
  assert.strictEqual(unit.status, 201);

  const avail = await call('/api/blood/available?bloodType=AB-', null, token);
  assert.strictEqual(avail.status, 200);
  assert.ok(JSON.stringify(avail.body).includes(String(unit.body.id)));

  // Issue needs a compatible cross-match on record (blood-crossmatch.test.js covers the rules).
  assert.strictEqual((await call('/api/blood/crossmatches', { unitId: unit.body.id, patientId, result: 'compatible' }, token)).status, 201);
  const issued = await call('/api/blood/issue', { unitId: unit.body.id, patientId }, token);
  assert.strictEqual(issued.status, 200);
  assert.strictEqual(issued.body.status, 'issued');
  assert.strictEqual((await call('/api/blood/issue', { unitId: unit.body.id, patientId }, token)).status, 409, 'cannot issue twice');

  const old = await call('/api/blood/units', { bloodType: 'B-', expiryDate: day(-2) }, token);
  assert.strictEqual(old.status, 201);
  assert.strictEqual((await call('/api/blood/issue', { unitId: old.body.id, patientId }, token)).status, 409);
  const { rows } = await getPool().query('SELECT status FROM blood_units WHERE id = $1', [old.body.id]);
  assert.strictEqual(rows[0].status, 'expired', 'expired unit is marked, not issued');

  assert.strictEqual((await call('/api/blood/issue', { unitId: 999999999, patientId }, token)).status, 404);
  assert.strictEqual((await call('/api/blood/summary', null, token)).status, 200);
});

test('contracts: share limits, patient link, monthly claim and claim status', async () => {
  const number = `C-${suffix}`;
  const body = { companyName: 'Test Insurance', contractNumber: number, startDate: day(-30), endDate: day(300), coveragePercent: 70, hospitalSharePercent: 10 };

  // Company + hospital shares may not exceed 100%.
  assert.strictEqual((await call('/api/contracts', { ...body, contractNumber: number + 'X', coveragePercent: 80, hospitalSharePercent: 30 }, token)).status, 400);
  assert.strictEqual((await call('/api/contracts', { ...body, startDate: 'bad' }, token)).status, 400);

  const contract = await call('/api/contracts', body, token);
  assert.strictEqual(contract.status, 201);
  const cid = contract.body.id;

  const linked = await call('/api/contracts/link-patient', { patientId, contractId: cid, membershipNumber: 'M-1' }, token);
  assert.strictEqual(linked.status, 200);
  assert.strictEqual((await call('/api/contracts/link-patient', { patientId, contractId: 999999999 }, token)).status, 404);
  assert.strictEqual((await call(`/api/patients/${patientId}/contract`, null, token)).status, 200);

  const d = new Date();
  const claim = await call(`/api/contracts/${cid}/claims`, { year: d.getFullYear(), month: d.getMonth() + 1 }, token);
  assert.strictEqual(claim.status, 201);
  assert.strictEqual((await call(`/api/contracts/${cid}/claims`, { year: d.getFullYear(), month: 13 }, token)).status, 400);

  // Generating the same month again updates the draft, it does not create a duplicate.
  const again = await call(`/api/contracts/${cid}/claims`, { year: d.getFullYear(), month: d.getMonth() + 1 }, token);
  assert.strictEqual(again.status, 201);
  const { rows } = await getPool().query('SELECT COUNT(*)::int AS n FROM insurance_claims WHERE contract_id = $1', [cid]);
  assert.strictEqual(rows[0].n, 1);

  // A draft may be refreshed, but submission freezes the billed values.
  await getPool().query(
    'UPDATE insurance_claims SET total_invoices = 1, total_company_share = $2, total_patient_share = 0 WHERE id = $1',
    [claim.body.id, '123.45']);
  assert.strictEqual((await call(`/api/contracts/claims/${claim.body.id}/status`, { status: 'bogus' }, token)).status, 400);
  const submitted = await call(`/api/contracts/claims/${claim.body.id}/status`, { status: 'submitted' }, token);
  assert.strictEqual(submitted.status, 200);
  assert.strictEqual(submitted.body.status, 'submitted');
  assert.strictEqual((await call(`/api/contracts/${cid}/claims`, { year: d.getFullYear(), month: d.getMonth() + 1 }, token)).status, 409);
  // Settling needs the amount the company actually paid (F-INS-02).
  assert.strictEqual((await call(`/api/contracts/claims/${claim.body.id}/status`, { status: 'paid' }, token)).status, 400);
  assert.strictEqual((await call(`/api/contracts/claims/${claim.body.id}/status`, { status: 'paid', receivedAmount: '200' }, token)).status, 400,
    'more than the company share is refused');
  assert.strictEqual((await call(`/api/contracts/claims/${claim.body.id}/status`, { status: 'paid', receivedAmount: '100' }, token)).status, 400,
    'a shortfall needs its reason');
  const settled = await call(`/api/contracts/claims/${claim.body.id}/status`, { status: 'paid', receivedAmount: '123.45' }, token);
  assert.strictEqual(settled.status, 200, JSON.stringify(settled.body));
  assert.strictEqual(settled.body.status, 'paid');
  assert.ok(settled.body.journalId, 'settlement posts a formal journal entry');
  const { rows: journalRows } = await getPool().query(
    `SELECT jl.account_code, jl.debit::text, jl.credit::text FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
      WHERE je.reference_type = 'insurance_claim' AND je.reference_id = $1 ORDER BY jl.id`, [String(claim.body.id)]);
  assert.deepStrictEqual(journalRows.filter((r) => Number(r.debit) > 0).map((r) => [r.account_code, r.debit]), [['1200', '123.45']]);
  const replay = await call(`/api/contracts/claims/${claim.body.id}/status`, { status: 'paid' }, token);
  assert.strictEqual(replay.status, 200);
  assert.strictEqual(replay.body.journalId, null);
  for (const status of ['draft', 'submitted', 'rejected']) {
    assert.strictEqual((await call(`/api/contracts/claims/${claim.body.id}/status`, { status }, token)).status, 409,
      `paid claim cannot move back to ${status}`);
  }
  assert.strictEqual((await call(`/api/contracts/${cid}/claims`, { year: d.getFullYear(), month: d.getMonth() + 1 }, token)).status, 409);
  const { rows: [frozen] } = await getPool().query(
    'SELECT status, total_invoices, total_company_share FROM insurance_claims WHERE id = $1', [claim.body.id]);
  assert.strictEqual(frozen.status, 'paid');
  assert.strictEqual(frozen.total_invoices, 1);
  assert.strictEqual(frozen.total_company_share, '123.45');
  assert.strictEqual((await call('/api/contracts/claims', null, token)).status, 200);
});

test('claim paid in part: bank gets what arrived, the shortfall is booked with its reason (F-INS-02)', async () => {
  const contract = await call('/api/contracts', { companyName: 'Part Payer', contractNumber: `CP-${suffix}`,
    startDate: day(-30), endDate: day(300), coveragePercent: 80, hospitalSharePercent: 0 }, token);
  assert.strictEqual(contract.status, 201);
  const d = new Date();
  const claim = await call(`/api/contracts/${contract.body.id}/claims`, { year: d.getFullYear(), month: d.getMonth() + 1 }, token);
  await getPool().query('UPDATE insurance_claims SET total_invoices = 1, total_company_share = 800 WHERE id = $1', [claim.body.id]);
  assert.strictEqual((await call(`/api/contracts/claims/${claim.body.id}/status`, { status: 'submitted' }, token)).status, 200);

  const settled = await call(`/api/contracts/claims/${claim.body.id}/status`,
    { status: 'paid', receivedAmount: '600', reason: 'رفض بندين لعدم وجود موافقة مسبقة' }, token);
  assert.strictEqual(settled.status, 200, JSON.stringify(settled.body));
  const { rows } = await getPool().query(
    `SELECT jl.account_code, SUM(jl.debit)::text AS debit, SUM(jl.credit)::text AS credit
       FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
      WHERE je.reference_type = 'insurance_claim' AND je.reference_id = $1 GROUP BY jl.account_code`, [String(claim.body.id)]);
  const by = Object.fromEntries(rows.map((r) => [r.account_code, r]));
  assert.strictEqual(by['1200'].debit, '600.00', 'bank gets only what the company paid');
  assert.strictEqual(by['4150'].debit, '200.00', 'the shortfall reduces revenue');
  assert.strictEqual(rows.reduce((t, r) => t + Number(r.credit), 0), 800, 'the whole company share is cleared');

  const list = await call('/api/contracts/claims', null, token);
  const row = list.body.find((c) => c.id === claim.body.id);
  assert.strictEqual(row.receivedAmount, 600);
  assert.strictEqual(row.shortfallAmount, 200);
  assert.match(row.shortfallReason, /موافقة/);
});

test('quality: indicators summarise and incidents are reported then resolved', async () => {
  const code = `IND-${suffix}`;
  assert.strictEqual((await call('/api/quality/indicators', { code, name: 'Wait time', value: 'abc' }, token)).status, 400);
  assert.strictEqual((await call('/api/quality/indicators', { code, name: 'Wait time', value: 10 }, token)).status, 201);
  assert.strictEqual((await call('/api/quality/indicators', { code, name: 'Wait time', value: 20 }, token)).status, 201);
  const summary = await call('/api/quality/summary', null, token);
  const row = summary.body.find((s) => s.code === code);
  assert.strictEqual(row.records, 2);
  assert.strictEqual(Number(row.avg_value), 15);

  assert.strictEqual((await call('/api/quality/incidents', { title: 'x', severity: 'huge' }, token)).status, 400);
  const inc = await call('/api/quality/incidents', { title: 'Patient fall', category: 'fall', severity: 'moderate', patientId }, token);
  assert.strictEqual(inc.status, 201);
  assert.strictEqual(inc.body.status, 'open');

  const res = await call(`/api/quality/incidents/${inc.body.id}/resolve`, { resolutionNotes: 'rails added' }, token);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.status, 'resolved');
  assert.strictEqual((await call('/api/quality/incidents/999999999/resolve', {}, token)).status, 404);

  const open = await call('/api/quality/incidents?status=open', null, token);
  assert.ok(!open.body.some((i) => i.id === inc.body.id));
});
