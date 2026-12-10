/**
 * Phase 1 audit fixes (2026-12-09):
 *  - money maths on computed (float) amounts no longer throws
 *  - contract shares always add up to the total
 *  - updateUser/createUser follow the same role-grant rules as the organization screen
 *  - supervisor approval does not leak whether a password is right, and locks like login
 *  - pharmacy: list price, discount policy, no self-void, no double void, idempotency key
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { Money } = require('../src/core/money/Money');
const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const contracts = require('../src/modules/contracts/contracts.service');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
const sku = `P1-${suffix}`;
let server;
let base;
const tok = {};
const ids = {};

async function call(path, body, token, { method, key = true } = {}) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && key && { 'Idempotency-Key': crypto.randomUUID() })
    },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function loginAs(username) {
  const r = await call('/api/auth/login', { username, password });
  assert.strictEqual(r.status, 200, `login ${username}`);
  return r.body.token;
}

test('Money rounds computed numbers to the piaster but keeps strings strict', () => {
  assert.strictEqual(Money.normalize(1234.56 + 100.1), '1334.66');
  assert.strictEqual(Money.normalize(100.5 * 0.15), '15.08');
  assert.strictEqual(Money.normalize(1.005), '1.01');
  assert.strictEqual(Money.normalize(0.1 + 0.2), '0.30');
  assert.strictEqual(Money.normalize(-2.675), '-2.68');
  assert.strictEqual(Money.normalize(-0.001), '0.00');
  assert.throws(() => Money.normalize('1.555'));
  assert.throws(() => Money.normalize(NaN));
  assert.throws(() => Money.normalize(Infinity));
});

test('contract coverage: shares never throw and always add up to the total', () => {
  for (const [total, company, hospital] of [['100.50', 15, 0], ['333.33', 33.3, 10], ['0.01', 50, 50], ['999.99', 80, 20], ['10.00', 70, 40]]) {
    const r = contracts.calculateCoverage({ coveragePercent: company, hospitalSharePercent: hospital }, total);
    const sum = Money.add(Money.add(r.companyShare, r.hospitalShare), r.patientShare);
    assert.strictEqual(sum, Money.normalize(total), `${total} @ ${company}/${hospital}`);
    assert.ok(Money.compare(r.patientShare, 0) >= 0);
  }
  const capped = contracts.calculateCoverage({ coveragePercent: 90, maxCoverageAmount: '50.00' }, '200.00');
  assert.strictEqual(capped.companyShare, '50.00');
  assert.strictEqual(capped.patientShare, '150.00');
});

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  const mk = async (name, roles) => {
    const u = await auth.createUser({ username: `p1_${name}_${suffix}`, password, fullName: `P1 ${name}`, roles });
    ids[name] = u.id;
  };
  await mk('admin', ['super_admin']);
  await mk('it', ['it_admin']);
  await mk('rec', ['reception']);
  await mk('sup', ['reception_supervisor']);
  await mk('ph1', ['pharmacist']);
  await mk('ph2', ['pharmacist']);
  await mk('victim', ['accountant']);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const n of ['admin', 'it', 'ph1', 'ph2']) tok[n] = await loginAs(`p1_${n}_${suffix}`);
  // Cash sales and cash voids go through each pharmacist's own pharmacy drawer.
  for (const n of ['ph1', 'ph2']) {
    const shift = await call('/api/shifts/open', { countedBalance: '0', drawer: 'pharmacy', varianceReason: 'اختبار' }, tok[n]);
    assert.strictEqual(shift.status, 201, JSON.stringify(shift.body));
  }
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('it_admin cannot escalate through PATCH /users/:id or POST /users', async () => {
  const self = await call(`/api/users/${ids.it}`, { roles: ['it_admin', 'financial_director'] }, tok.it, { method: 'PATCH', key: false });
  assert.strictEqual(self.status, 403, 'no self-grant');

  const above = await call(`/api/users/${ids.rec}`, { roles: ['financial_director'] }, tok.it, { method: 'PATCH', key: false });
  assert.strictEqual(above.status, 403, 'cannot grant a role above own permissions');

  const sysAdmin = await call('/api/users', {
    username: `p1_new_${suffix}`, password, fullName: 'New', roles: ['it_admin']
  }, tok.it, { key: false });
  assert.strictEqual(sysAdmin.status, 403, 'cannot create another system admin');

  const takeover = await call(`/api/users/${ids.admin}`, { password: 'Another-password-456' }, tok.it, { method: 'PATCH', key: false });
  assert.strictEqual(takeover.status, 403, 'cannot reset a super_admin password');

  const rename = await call(`/api/users/${ids.rec}`, { fullName: 'P1 Reception Renamed' }, tok.it, { method: 'PATCH', key: false });
  assert.strictEqual(rename.status, 200, 'ordinary edits still work');

  const byAdmin = await call(`/api/users/${ids.rec}`, { roles: ['reception', 'cashier'] }, tok.admin, { method: 'PATCH', key: false });
  assert.strictEqual(byAdmin.status, 200, 'super_admin may grant');
});

test('supervisor approval: same 401 for wrong password and missing permission, and it locks', async () => {
  const wrong = await auth.verifyCredentials(`p1_sup_${suffix}`, 'wrong-password-xx', 'discount:approve').catch((e) => e);
  const noPerm = await auth.verifyCredentials(`p1_rec_${suffix}`, password, 'discount:approve').catch((e) => e);
  assert.strictEqual(wrong.statusCode || wrong.status, 401);
  assert.strictEqual(noPerm.statusCode || noPerm.status, 401);
  assert.strictEqual(wrong.message, noPerm.message, 'no oracle');

  const ok = await auth.verifyCredentials(`p1_sup_${suffix}`, password, 'discount:approve');
  assert.strictEqual(ok.id, ids.sup);

  for (let i = 0; i < 5; i++) {
    await auth.verifyCredentials(`p1_victim_${suffix}`, 'wrong-password-xx', 'discount:approve').catch(() => {});
  }
  const { rows } = await getPool().query('SELECT locked_until > NOW() AS locked FROM users WHERE id = $1', [ids.victim]);
  assert.strictEqual(rows[0].locked, true, 'five wrong approvals lock the account');
  const locked = await auth.verifyCredentials(`p1_victim_${suffix}`, password, null).catch((e) => e);
  assert.strictEqual(locked.statusCode || locked.status, 401, 'locked account cannot approve');
});

test('pharmacy sale: list price, discount policy, idempotency key', async () => {
  assert.strictEqual((await call('/api/pharmacy/drugs', { sku, name: 'P1 Drug', unitCost: 10, sellPrice: 20 }, tok.admin)).status, 201);
  const later = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
  assert.strictEqual((await call('/api/pharmacy/receive', { sku, quantity: 50, lotNumber: 'L1', expiryDate: later, unitCost: 10 }, tok.admin)).status, 201);

  const noKey = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 1 }] }, tok.ph1, { key: false });
  assert.strictEqual(noKey.status, 400, 'Idempotency-Key required');

  const cheap = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 1, unitPrice: 1 }] }, tok.ph1);
  assert.strictEqual(cheap.status, 403, 'pharmacist cannot change the list price');

  const tooMuch = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 1 }], discount: 25 }, tok.ph1);
  assert.strictEqual(tooMuch.status, 400, 'discount above subtotal');

  const bigDisc = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 1 }], discount: 10, discountReason: 'x' }, tok.ph1);
  assert.strictEqual(bigDisc.status, 403, '50% needs a supervisor');
  assert.strictEqual(bigDisc.body.error?.details?.requiresApproval, true);

  const approved = await call('/api/pharmacy/sales', {
    items: [{ sku, quantity: 1 }], discount: 2, discountReason: 'x',
    approvalUsername: `p1_sup_${suffix}`, approvalPassword: password
  }, tok.ph1);
  assert.strictEqual(approved.status, 201, '10% approved by a supervisor');
  assert.strictEqual(Number(approved.body.total), 18);

  const fractional = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 1.333 }] }, tok.ph1);
  assert.strictEqual(fractional.status, 201, 'fractional quantity priced without crashing');
  assert.strictEqual(Number(fractional.body.total), 26.66);

  const key = crypto.randomUUID();
  const send = () => fetch(`${base}/api/pharmacy/sales`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok.ph1}`, 'Idempotency-Key': key },
    body: JSON.stringify({ items: [{ sku, quantity: 1 }] })
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const first = await send();
  const replay = await send();
  assert.strictEqual(first.status, 201);
  assert.strictEqual(replay.body.id, first.body.id, 'retry with the same key does not sell twice');
});

test('pharmacy void: seller cannot void own sale, concurrent voids restore stock once', async () => {
  const sale = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 3 }] }, tok.ph1);
  assert.strictEqual(sale.status, 201);
  const { rows: before } = await getPool().query('SELECT quantity FROM inventory_items WHERE sku = $1', [sku]);

  const own = await call(`/api/pharmacy/sales/${sale.body.id}/void`, { reason: 'mine' }, tok.ph1);
  assert.strictEqual(own.status, 403);

  const results = await Promise.all([1, 2, 3].map(() =>
    call(`/api/pharmacy/sales/${sale.body.id}/void`, { reason: 'race' }, tok.ph2)));
  assert.strictEqual(results.filter((r) => r.status === 200).length, 1, 'exactly one void wins');

  const { rows: after } = await getPool().query('SELECT quantity FROM inventory_items WHERE sku = $1', [sku]);
  assert.strictEqual(Number(after[0].quantity), Number(before[0].quantity) + 3, 'stock restored once');

  const tb = await call('/api/accounting/trial-balance', null, tok.admin);
  assert.strictEqual(tb.body.balanced, true);
});

test('supplier reports endpoint answers (monthly query used a reserved word as alias)', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const r = await call(`/api/supplier-reports?from=2020-01-01&to=${today}`, null, tok.admin);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.ok(Array.isArray(r.body.monthly));
});

test('equipment maintenance log answers (route was shadowed by /equipment/:id)', async () => {
  const r = await call('/api/equipment/maintenance', null, tok.admin);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.ok(Array.isArray(r.body));
});
