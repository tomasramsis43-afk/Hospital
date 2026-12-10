/** A contract can give each department (service category) its own company % and hospital %. */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const contracts = require('../src/modules/contracts/contracts.service');
const { initDb, isDatabaseMock, getPool } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

// ---------- the calculation alone ----------

const base = { coveragePercent: 25, hospitalSharePercent: 50, maxCoverageAmount: null };
const sumOf = (lines, k) => lines.reduce((a, l) => a + Math.round(Number(l[k]) * 100), 0) / 100;

test('a contract without department rates splits exactly like calculateCoverage', () => {
  for (const total of ['100.00', '333.33', '0.07', '1234.56']) {
    const flat = contracts.calculateCoverage(base, total);
    const split = contracts.splitCoverage(base, [{ base: Number(total) * 0.3, category: 'lab' }, { base: Number(total) * 0.7, category: 'clinic' }], total);
    assert.equal(split.companyShare, flat.companyShare, total);
    assert.equal(split.hospitalShare, flat.hospitalShare, total);
    assert.equal(split.patientShare, flat.patientShare, total);
    assert.equal(split.coveragePercent, 25);
  }
});

test('each line takes its department rate; departments without one use the contract rate', () => {
  const contract = { ...base, categoryRates: [
    { category: 'clinic', coveragePercent: 25, hospitalSharePercent: 0 },
    { category: 'lab', coveragePercent: 30, hospitalSharePercent: 10 },
    { category: 'radiology', coveragePercent: 40, hospitalSharePercent: 0 }
  ] };
  const r = contracts.splitCoverage(contract, [
    { base: 200, category: 'clinic' }, { base: 300, category: 'lab' }, { base: 500, category: 'radiology' }, { base: 100, category: 'procedure' }
  ], '1100.00');
  // 50 + 90 + 200 + 25 (procedure: contract's 25%)
  assert.equal(r.companyShare, '365.00');
  // 0 + 30 + 0 + 50 (procedure: contract's 50%)
  assert.equal(r.hospitalShare, '80.00');
  assert.equal(r.patientShare, '655.00');
  assert.equal(r.coveragePercent, null, 'mixed rates have no single invoice rate');
  assert.deepEqual(r.lines.map((l) => [l.coveragePercent, l.companyShare, l.hospitalShare, l.patientShare]), [
    [25, '50.00', '0.00', '150.00'], [30, '90.00', '30.00', '180.00'], [40, '200.00', '0.00', '300.00'], [25, '25.00', '50.00', '25.00']
  ]);
});

test('lines always add up to the invoice, with odd amounts, rounding and the coverage cap', () => {
  const contract = { coveragePercent: 33, hospitalSharePercent: 33, maxCoverageAmount: 100,
    categoryRates: [{ category: 'lab', coveragePercent: 67, hospitalSharePercent: 33 }, { category: 'radiology', coveragePercent: 0, hospitalSharePercent: 100 }] };
  for (const [total, lines] of [
    ['100.01', [{ base: 33.337, category: 'lab' }, { base: 33.337, category: 'radiology' }, { base: 33.336, category: 'other' }]],
    ['999.99', [{ base: 999.99, category: 'lab' }]],
    ['0.03', [{ base: 0.01, category: 'lab' }, { base: 0.01, category: 'radiology' }, { base: 0.01, category: 'other' }]]
  ]) {
    const r = contracts.splitCoverage(contract, lines, total);
    assert.ok(Number(r.companyShare) <= 100, 'cap');
    assert.equal(sumOf(r.lines, 'companyShare'), Number(r.companyShare));
    assert.equal(sumOf(r.lines, 'hospitalShare'), Number(r.hospitalShare));
    assert.equal(sumOf(r.lines, 'patientShare'), Number(r.patientShare));
    assert.equal(Math.round((Number(r.companyShare) + Number(r.hospitalShare) + Number(r.patientShare)) * 100), Math.round(Number(total) * 100));
    for (const l of r.lines) for (const k of ['companyShare', 'hospitalShare', 'patientShare']) assert.ok(Number(l[k]) >= 0, `${k} ${total}`);
  }
});

// ---------- through the API ----------

const password = `Dr-${crypto.randomUUID()}`;
const sfx = String(Date.now()).slice(-7);
let server, url, admin, reception;

async function call(path, token, body, method) {
  const res = await fetch(url + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': crypto.randomUUID() },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test.describe('API', () => {
  test.before(async () => {
    await initDb({});
    assert.ok(!isDatabaseMock(), 'tests need a real database');
    server = createApp().listen(0);
    url = `http://127.0.0.1:${server.address().port}`;
    const login = async (name, role) => {
      await auth.createUser({ username: `${name}_${sfx}`, password, fullName: name, roles: [role] });
      const res = await fetch(`${url}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: `${name}_${sfx}`, password })
      });
      return (await res.json()).token;
    };
    admin = await login('dr_admin', 'super_admin');
    reception = await login('dr_rec', 'reception');
  });
  test.after(() => server.close());

  test('department rates are saved, listed, and bill each line at its own rate', async () => {
    const made = await call('/api/contracts', admin, { companyName: 'مركز أقسام', contractNumber: `DR-${sfx}`, startDate: '2020-01-01', endDate: '2099-01-01', coveragePercent: 25, hospitalSharePercent: 0 });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const id = made.body.id;

    // Only contract managers set rates, and nonsense is refused
    const rates = [{ category: 'lab', coveragePercent: 30, hospitalSharePercent: 0 }, { category: 'radiology', coveragePercent: 40, hospitalSharePercent: 10 }];
    assert.equal((await call(`/api/contracts/${id}/category-rates`, reception, { rates }, 'PUT')).status, 403);
    assert.equal((await call(`/api/contracts/${id}/category-rates`, admin, { rates: [{ category: 'lab', coveragePercent: 80, hospitalSharePercent: 30 }] }, 'PUT')).status, 400);
    assert.equal((await call(`/api/contracts/${id}/category-rates`, admin, { rates: [{ category: 'nope', coveragePercent: 10 }] }, 'PUT')).status, 400);
    const saved = await call(`/api/contracts/${id}/category-rates`, admin, { rates }, 'PUT');
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.categoryRates.map((r) => [r.category, r.coveragePercent, r.hospitalSharePercent]), [['lab', 30, 0], ['radiology', 40, 10]]);
    const listed = (await call('/api/contracts', reception)).body.find((c) => c.id === id);
    assert.equal(listed.categoryRates.length, 2);

    const svc = async (category, price) => {
      const r = await call('/api/services', admin, { code: `DR${category.slice(0, 3)}-${sfx}`, nameAr: `خدمة ${category} ${sfx}`, category, price });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.id;
    };
    const lab = await svc('lab', '300');
    const rad = await svc('radiology', '500');
    const proc = await svc('procedure', '200');
    const patient = await call('/api/patients', reception, { fullName: `مريض أقسام ${sfx}`, phone: `015${sfx}4` });

    const inv = await call('/api/invoices', reception, { patientId: patient.body.id, contractId: id, items: [{ serviceId: lab }, { serviceId: rad }, { serviceId: proc }] });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    // company: 90 + 200 + 50 = 340; hospital: 0 + 50 + 0 = 50
    assert.equal(Number(inv.body.companyShare), 340);
    assert.equal(Number(inv.body.hospitalShare), 50);
    assert.equal(Number(inv.body.patientShare), 610);
    assert.equal(inv.body.coveragePercent, null);

    const full = await call(`/api/invoices/${inv.body.id}`, reception);
    assert.equal(full.status, 200);
    const byService = Object.fromEntries(full.body.items.map((i) => [i.serviceId, i]));
    assert.equal(byService[lab].coveragePercent, 30);
    assert.equal(Number(byService[lab].companyShare), 90);
    assert.equal(Number(byService[rad].hospitalShare), 50);
    assert.equal(Number(byService[proc].companyShare), 50);
    assert.equal(Number(byService[proc].patientShare), 150);

    // An invoice with lines of one department keeps that department's single rate
    const one = await call('/api/invoices', reception, { patientId: patient.body.id, contractId: id, items: [{ serviceId: lab }] });
    assert.equal(one.status, 201, JSON.stringify(one.body));
    assert.equal(one.body.coveragePercent, 30);
    assert.equal(Number(one.body.companyShare), 90);

    // Clearing the rates puts every department back on the contract's own rate for new invoices
    assert.equal((await call(`/api/contracts/${id}/category-rates`, admin, { rates: [] }, 'PUT')).status, 200);
    const again = await call('/api/invoices', reception, { patientId: patient.body.id, contractId: id, items: [{ serviceId: lab }, { serviceId: rad }] });
    assert.equal(Number(again.body.companyShare), 200);
    assert.equal(again.body.coveragePercent, 25);
    // ...and invoices already issued keep what they were billed at
    const kept = await getPool().query('SELECT company_share FROM invoices WHERE id = $1', [inv.body.id]);
    assert.equal(Number(kept.rows[0].company_share), 340);
  });
});
