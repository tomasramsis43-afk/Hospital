/**
 * Coverage ceilings: read as a limit on the company's share or on the covered amount, per department or per
 * contract, and accumulated per invoice, per visit or per contract year.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const contracts = require('../src/modules/contracts/contracts.service');
const { initDb, isDatabaseMock, getPool } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const cents = (v) => Math.round(Number(v) * 100);
const dental = (cap) => ({ coveragePercent: 50, hospitalSharePercent: 0, maxCoverageAmount: null,
  categoryRates: [{ category: 'dental', coveragePercent: 20, hospitalSharePercent: 0, maxAmount: 5000, ...cap }] });

// ---------- the calculation alone ----------

test('covered amount: 20% of the first 5,000 only; the patient pays the rest of a 10,000 dental bill', () => {
  const r = contracts.splitCoverage(dental({ capBasis: 'covered_amount' }), [{ base: 10000, category: 'dental' }], '10000.00');
  assert.equal(r.companyShare, '1000.00');
  assert.equal(r.patientShare, '9000.00');
  assert.equal(r.lines[0].coveredAmount, '5000.00');
  assert.deepEqual(r.capsApplied.map((c) => [c.category, c.basis, c.before, c.after]), [['dental', 'covered_amount', '10000.00', '5000.00']]);
});

test('company share: 20% of everything, the company never pays more than 5,000', () => {
  const small = contracts.splitCoverage(dental({ capBasis: 'company_share' }), [{ base: 10000, category: 'dental' }], '10000.00');
  assert.equal(small.companyShare, '2000.00', 'below the ceiling it does not bite');
  assert.equal(small.patientShare, '8000.00');
  assert.equal(small.capsApplied.length, 0);
  const big = contracts.splitCoverage(dental({ capBasis: 'company_share' }), [{ base: 30000, category: 'dental' }], '30000.00');
  assert.equal(big.companyShare, '5000.00');
  assert.equal(big.patientShare, '25000.00');
});

test('a department ceiling leaves the other departments of the same invoice alone', () => {
  const r = contracts.splitCoverage(dental({ capBasis: 'covered_amount' }),
    [{ base: 10000, category: 'dental' }, { base: 1000, category: 'lab' }], '11000.00');
  // dental 20% x 5,000 + lab at the contract's 50% x 1,000
  assert.equal(r.companyShare, '1500.00');
  assert.deepEqual(r.lines.map((l) => l.companyShare), ['1000.00', '500.00']);
});

test('a department without its own basis or scope follows the contract', () => {
  const contract = { ...dental({}), capBasis: 'covered_amount', capScope: 'year' };
  const r = contracts.splitCoverage(contract, [{ base: 10000, category: 'dental' }], '10000.00', { dental: cents(3000) });
  // 2,000 of the 5,000 is left this contract year: 20% of 2,000
  assert.equal(r.companyShare, '400.00');
  assert.equal(r.capsApplied[0].scope, 'year');
  assert.equal(r.capsApplied[0].alreadyUsed, '3000.00');
});

test('what earlier invoices used only counts for visit and year ceilings', () => {
  const perInvoice = contracts.splitCoverage(dental({ capBasis: 'company_share', capScope: 'invoice' }),
    [{ base: 30000, category: 'dental' }], '30000.00', { dental: cents(4000) });
  assert.equal(perInvoice.companyShare, '5000.00');
  const perVisit = contracts.splitCoverage(dental({ capBasis: 'company_share', capScope: 'visit' }),
    [{ base: 30000, category: 'dental' }], '30000.00', { dental: cents(4000) });
  assert.equal(perVisit.companyShare, '1000.00');
  const spent = contracts.splitCoverage(dental({ capBasis: 'company_share', capScope: 'visit' }),
    [{ base: 300, category: 'dental' }], '300.00', { dental: cents(9000) });
  assert.equal(spent.companyShare, '0.00');
  assert.equal(spent.patientShare, '300.00');
});

test('the contract ceiling still caps the whole invoice on top of department ceilings', () => {
  const contract = { ...dental({ capBasis: 'covered_amount' }), maxCoverageAmount: 1200, capBasis: 'company_share' };
  const r = contracts.splitCoverage(contract, [{ base: 10000, category: 'dental' }, { base: 1000, category: 'lab' }], '11000.00');
  assert.equal(r.companyShare, '1200.00');
  assert.equal(r.capsApplied.length, 2);
  const covered = { coveragePercent: 50, hospitalSharePercent: 0, maxCoverageAmount: 2000, capBasis: 'covered_amount' };
  const c = contracts.splitCoverage(covered, [{ base: 3000, category: 'lab' }, { base: 1000, category: 'radiology' }], '4000.00');
  // 50% of the first 2,000, spread over both lines in proportion
  assert.equal(c.companyShare, '1000.00');
  assert.deepEqual(c.lines.map((l) => l.coveredAmount), ['1500.00', '500.00']);
});

test('shares always add up, never go negative, and never break a ceiling', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const cats = ['dental', 'lab', 'clinic'];
  for (let n = 0; n < 400; n++) {
    const basis = rnd() < 0.5 ? 'company_share' : 'covered_amount';
    const contract = {
      coveragePercent: Math.floor(rnd() * 101), hospitalSharePercent: 0,
      maxCoverageAmount: rnd() < 0.5 ? Math.round(rnd() * 3000) : null, capBasis: rnd() < 0.5 ? 'company_share' : 'covered_amount', capScope: 'visit',
      categoryRates: [{ category: 'dental', coveragePercent: Math.floor(rnd() * 80), hospitalSharePercent: Math.floor(rnd() * 20),
        maxAmount: Math.round(rnd() * 2000) + 0.37, capBasis: basis }]
    };
    const lines = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => ({ base: Math.round(rnd() * 500000) / 100, category: cats[Math.floor(rnd() * 3)] }));
    const total = (lines.reduce((a, l) => a + cents(l.base), 0) / 100).toFixed(2);
    const used = { dental: Math.floor(rnd() * 100000), '*': Math.floor(rnd() * 100000) };
    const r = contracts.splitCoverage(contract, lines, total, used);
    const sum = (k) => r.lines.reduce((a, l) => a + cents(l[k]), 0);
    assert.equal(sum('companyShare'), cents(r.companyShare));
    assert.equal(sum('hospitalShare'), cents(r.hospitalShare));
    assert.equal(sum('patientShare'), cents(r.patientShare));
    assert.equal(cents(r.companyShare) + cents(r.hospitalShare) + cents(r.patientShare), cents(total));
    for (const l of r.lines) for (const k of ['companyShare', 'hospitalShare', 'patientShare', 'coveredAmount']) assert.ok(cents(l[k]) >= 0, k);
    const dentalLines = r.lines.filter((_, i) => lines[i].category === 'dental');
    const room = Math.max(0, cents(contract.categoryRates[0].maxAmount) - used.dental);
    const metric = basis === 'company_share' ? 'companyShare' : 'coveredAmount';
    assert.ok(dentalLines.reduce((a, l) => a + cents(l[metric]), 0) <= room, `dental ${basis} ceiling`);
    if (contract.maxCoverageAmount != null) {
      const whole = Math.max(0, cents(contract.maxCoverageAmount) - used['*']);
      const m = contract.capBasis === 'company_share' ? 'companyShare' : 'coveredAmount';
      assert.ok(r.lines.reduce((a, l) => a + cents(l[m]), 0) <= whole, 'contract ceiling');
    }
  }
});

// ---------- through the API ----------

const password = `Cap-${crypto.randomUUID()}`;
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
    admin = await login('cap_admin', 'super_admin');
    reception = await login('cap_rec', 'reception');
  });
  test.after(() => server.close());

  const contract = async (number, extra = {}) => {
    const r = await call('/api/contracts', admin, { companyName: `شركة سقف ${number}`, contractNumber: `${number}-${sfx}`, startDate: '2020-01-01', endDate: '2099-01-01', coveragePercent: 50, hospitalSharePercent: 0, ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const service = async (code, category, price) => {
    const r = await call('/api/services', admin, { code: `${code}-${sfx}`, nameAr: `خدمة ${code} ${sfx}`, category, price });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id;
  };
  const patient = async (n) => (await call('/api/patients', reception, { fullName: `مريض سقف ${n} ${sfx}`, phone: `018${sfx}${n}` })).body.id;

  test('dental exists as a department, ceilings are saved with the rates, and bad settings are refused', async () => {
    const c = await contract('CAPA', { maxCoverageAmount: '20000', capBasis: 'company_share', capScope: 'year' });
    assert.equal(c.capBasis, 'company_share');
    assert.equal(c.capScope, 'year');
    assert.equal((await call('/api/contracts', admin, { companyName: 'x', contractNumber: `BAD-${sfx}`, startDate: '2020-01-01', endDate: '2099-01-01', capBasis: 'nope' })).status, 400);
    const bad = await call(`/api/contracts/${c.id}/category-rates`, admin, { rates: [{ category: 'dental', coveragePercent: 20, maxAmount: 5000, capScope: 'forever' }] }, 'PUT');
    assert.equal(bad.status, 400);
    const saved = await call(`/api/contracts/${c.id}/category-rates`, admin,
      { rates: [{ category: 'dental', coveragePercent: 20, hospitalSharePercent: 0, maxAmount: 5000, capBasis: 'covered_amount', capScope: 'visit' }] }, 'PUT');
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.categoryRates[0], { category: 'dental', coveragePercent: 20, hospitalSharePercent: 0, maxAmount: 5000, capBasis: 'covered_amount', capScope: 'visit' });
    // The edit form changes the contract's own basis and scope
    const edited = await call(`/api/contracts/${c.id}`, admin, { capBasis: 'covered_amount', capScope: 'invoice' }, 'PATCH');
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    const listed = (await call('/api/contracts', admin)).body.find((x) => x.id === c.id);
    assert.equal(listed.capBasis, 'covered_amount');
    assert.equal(listed.capScope, 'invoice');
    assert.equal((await call(`/api/contracts/${c.id}`, admin, { capScope: 'forever' }, 'PATCH')).status, 400);
  });

  test('covered-amount ceiling per visit: the second dental invoice of the visit gets only what is left', async () => {
    const c = await contract('CAPV');
    await call(`/api/contracts/${c.id}/category-rates`, admin,
      { rates: [{ category: 'dental', coveragePercent: 20, hospitalSharePercent: 0, maxAmount: 5000, capBasis: 'covered_amount', capScope: 'visit' }] }, 'PUT');
    const crown = await service('CAPV1', 'dental', '4000');
    const lab = await service('CAPV2', 'lab', '1000');
    const pid = await patient(1);

    const first = await call('/api/invoices', reception, { patientId: pid, contractId: c.id, specialty: 'أسنان', items: [{ serviceId: crown }] });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.companyShare, '800.00'); // 20% x 4,000: under the ceiling
    const second = await call('/api/invoices', reception, { visitId: first.body.visitId, contractId: c.id, items: [{ serviceId: crown }, { serviceId: lab }] });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    // 1,000 of the 5,000 left this visit: 20% x 1,000 = 200, and the lab line at the contract's 50% = 500
    assert.equal(second.body.companyShare, '700.00');
    assert.equal(second.body.patientShare, '4300.00');
    const items = (await call(`/api/invoices/${second.body.id}`, reception)).body.items;
    assert.deepEqual(items.map((i) => [Number(i.companyShare), Number(i.patientShare)]), [[200, 3800], [500, 500]]);

    // Every ceiling that bit is in the audit log
    const { rows } = await getPool().query(
      `SELECT after_data FROM audit_log WHERE action = 'invoice.coverage_cap' AND entity_id = $1::text`, [String(second.body.id)]);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].after_data.caps[0].category, rows[0].after_data.caps[0].alreadyUsed], ['dental', '4000.00']);

    // A new visit starts again from the whole ceiling
    const other = await call('/api/invoices', reception, { patientId: pid, contractId: c.id, specialty: `أسنان ${sfx}`, items: [{ serviceId: crown }] });
    assert.notEqual(other.body.visitId, first.body.visitId);
    assert.equal(other.body.companyShare, '800.00');
  });

  test('company-share ceiling per contract year: shared across visits, and a voided invoice gives its share back', async () => {
    const c = await contract('CAPY', { coveragePercent: 20, maxCoverageAmount: '1000', capBasis: 'company_share', capScope: 'year' });
    const svc = await service('CAPY1', 'dental', '3000');
    const pid = await patient(2);
    const a = await call('/api/invoices', reception, { patientId: pid, contractId: c.id, specialty: `أ ${sfx}`, items: [{ serviceId: svc }] });
    assert.equal(a.body.companyShare, '600.00');
    const b = await call('/api/invoices', reception, { patientId: pid, contractId: c.id, specialty: `ب ${sfx}`, items: [{ serviceId: svc }] });
    assert.notEqual(a.body.visitId, b.body.visitId);
    assert.equal(b.body.companyShare, '400.00', 'only 400 of the 1,000 left this year');
    // Another patient on the same contract has a ceiling of their own
    const other = await call('/api/invoices', reception, { patientId: await patient(3), contractId: c.id, items: [{ serviceId: svc }] });
    assert.equal(other.body.companyShare, '600.00');

    await getPool().query(`UPDATE invoices SET status = 'voided' WHERE id = $1`, [a.body.id]);
    const d = await call('/api/invoices', reception, { patientId: pid, contractId: c.id, specialty: `ج ${sfx}`, items: [{ serviceId: svc }] });
    assert.equal(d.body.companyShare, '600.00', '400 used by b, 600 free again after voiding a');
    const e = await call('/api/invoices', reception, { patientId: pid, contractId: c.id, specialty: `د ${sfx}`, items: [{ serviceId: svc }] });
    assert.equal(e.body.companyShare, '0.00');
    assert.equal(e.body.patientShare, '3000.00');
  });

  test('without ceiling settings an invoice bills exactly as before', async () => {
    const c = await contract('CAPN', { maxCoverageAmount: '100' });
    const svc = await service('CAPN1', 'clinic', '1000');
    const pid = await patient(4);
    const a = await call('/api/invoices', reception, { patientId: pid, contractId: c.id, items: [{ serviceId: svc }] });
    assert.equal(a.body.companyShare, '100.00');
    const b = await call('/api/invoices', reception, { patientId: pid, contractId: c.id, items: [{ serviceId: svc }] });
    assert.equal(b.body.companyShare, '100.00', 'an invoice-scoped ceiling is not shared');
  });
});
