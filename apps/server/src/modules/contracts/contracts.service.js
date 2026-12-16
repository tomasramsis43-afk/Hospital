/**
 * Contracts & Insurance Service — Phase 9 (PostgreSQL)
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { Money } = require('../../core/money/Money');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const ledger = require('../ledger/ledger.service');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'إدارة العقود تحتاج قاعدة بيانات', 503);
}

/** Service categories (services.category) a contract can give its own shares. */
const RATE_CATEGORIES = ['clinic', 'dental', 'lab', 'radiology', 'procedure', 'emergency', 'inpatient', 'intermediate', 'icu',
  'nursery', 'dialysis', 'pharmacy', 'room', 'nursing', 'other'];

// Rates of one contract as a JSON array, for the SELECTs below (alias c = contracts).
const RATES_SQL = `COALESCE((SELECT json_agg(json_build_object('category', r.category, 'coveragePercent', r.coverage_percent,
    'hospitalSharePercent', r.hospital_share_percent, 'maxAmount', r.max_amount, 'capBasis', r.cap_basis, 'capScope', r.cap_scope) ORDER BY r.category)
    FROM contract_category_rates r WHERE r.contract_id = c.id), '[]'::json) AS category_rates`;

/** How a ceiling is read: a limit on what the company pays, or on the part of the bill the rate applies to. */
const CAP_BASES = ['company_share', 'covered_amount'];
/** Over what a ceiling accumulates: each invoice, the invoices of one visit, or one patient's contract year. */
const CAP_SCOPES = ['invoice', 'visit', 'year'];

const mapRates = (v) => (Array.isArray(v) ? v : []).map((r) => ({
  category: r.category, coveragePercent: Number(r.coveragePercent), hospitalSharePercent: Number(r.hospitalSharePercent || 0),
  maxAmount: r.maxAmount != null ? Number(r.maxAmount) : null, capBasis: r.capBasis || null, capScope: r.capScope || null
}));
const capOf = (r) => ({ capBasis: r.cap_basis || 'company_share', capScope: r.cap_scope || 'invoice' });

const mapContract = (r) => ({
  id: r.id, companyName: r.company_name, contractNumber: r.contract_number,
  startDate: r.start_date, endDate: r.end_date, coveragePercent: r.coverage_percent,
  hospitalSharePercent: r.hospital_share_percent != null ? Number(r.hospital_share_percent) : 0,
  patientSharePercent: Math.max(0, 100 - Number(r.coverage_percent || 0) - Number(r.hospital_share_percent || 0)),
  maxCoverageAmount: r.max_coverage_amount != null ? Number(r.max_coverage_amount) : null,
  ...capOf(r),
  requiresApprovalAbove: Number(r.requires_approval_above),
  active: r.active, branchId: r.branch_id, createdBy: r.created_by, createdAt: r.created_at,
  categoryRates: mapRates(r.category_rates)
});

async function createContract(data, user) {
  requireDb();
  const {
    companyName, contractNumber, startDate, endDate,
    coveragePercent = 80, hospitalSharePercent = 0, maxCoverageAmount = null,
    capBasis = 'company_share', capScope = 'invoice',
    requiresApprovalAbove = 5000, active = true
  } = data;
  if (!CAP_BASES.includes(capBasis) || !CAP_SCOPES.includes(capScope)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'طريقة حساب السقف غير صالحة', 400, { fields: ['capBasis', 'capScope'] });
  }
  const branchId = branchOf(user);
  if (!companyName || !contractNumber) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اسم الشركة ورقم العقد مطلوبان', 400);
  }
  const companyPct = Number(coveragePercent) || 0;
  const hospitalPct = Number(hospitalSharePercent) || 0;
  if (companyPct < 0 || hospitalPct < 0 || companyPct + hospitalPct > 100) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نسب التحمل غير صالحة (الشركة + المستشفى ≤ 100%)', 400);
  }
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO contracts (company_name,contract_number,start_date,end_date,coverage_percent,
        hospital_share_percent,max_coverage_amount,requires_approval_above,active,branch_id,created_by,cap_basis,cap_scope)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [companyName, contractNumber, startDate, endDate, companyPct, hospitalPct,
       maxCoverageAmount != null ? Money.normalize(maxCoverageAmount) : null,
       Money.normalize(requiresApprovalAbove), active, branchId, user?.id ?? null, capBasis, capScope]);
    const contract = mapContract(rows[0]);
    await audit.record(client, { user, action: 'contracts.create', entity: 'contract', entityId: contract.id,
      after: { companyName, contractNumber, coveragePercent, maxCoverageAmount, capBasis, capScope } });
    return contract;
  }, user);
}

async function linkPatientToContract(patientId, contractId, membershipNumber = null, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: contracts } = await client.query(
      'SELECT id FROM contracts WHERE id = $1 AND branch_id = $2 AND active = true',
      [contractId, branchOf(user)]);
    if (!contracts[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'العقد غير موجود', 404);
    const patient = await client.query(
      'SELECT id FROM patients WHERE id = $1 AND branch_id = $2 AND is_active = true',
      [patientId, branchOf(user)]);
    if (!patient.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    const { rows: existing } = await client.query('SELECT id FROM patient_contracts WHERE patient_id = $1', [patientId]);
    if (existing[0]) {
      await client.query(
        'UPDATE patient_contracts SET contract_id = $1, membership_number = $2, linked_at = NOW() WHERE patient_id = $3',
        [contractId, membershipNumber, patientId]);
    } else {
      await client.query(
        'INSERT INTO patient_contracts (patient_id, contract_id, membership_number) VALUES ($1,$2,$3)',
        [patientId, contractId, membershipNumber]);
    }
    await audit.record(client, { user, action: 'contracts.link_patient', entity: 'patient_contract',
      entityId: patientId, after: { contractId, membershipNumber } });
    return getPatientContract(patientId, user);
  }, user);
}

function calculateCoverage(contract, totalAmount) {
  const total = parseFloat(Money.normalize(totalAmount));
  const companyPct = Number(contract.coveragePercent || 0);
  const hospitalPct = Number(contract.hospitalSharePercent || 0);
  const patientPct = Math.max(0, 100 - companyPct - hospitalPct);

  let companyShare = total * (companyPct / 100);
  if (contract.maxCoverageAmount != null) {
    const max = parseFloat(contract.maxCoverageAmount);
    if (companyShare > max) companyShare = max;
  }
  // Hospital share on the same total base (after staff discount), then patient gets remainder
  const hospitalShare = total * (hospitalPct / 100);
  // Round each payer share to the piaster, then give the patient the exact
  // remainder so company + hospital + patient always equals the total.
  const totalStr = Money.normalize(total);
  let companyStr = Money.normalize(companyShare);
  let hospitalStr = Money.normalize(hospitalShare);
  if (Money.compare(companyStr, totalStr) > 0) companyStr = totalStr;
  if (Money.compare(Money.add(companyStr, hospitalStr), totalStr) > 0) hospitalStr = Money.subtract(totalStr, companyStr);
  const patientStr = Money.subtract(Money.subtract(totalStr, companyStr), hospitalStr);
  companyShare = parseFloat(companyStr);
  return {
    total: totalStr,
    companyShare: companyStr,
    hospitalShare: hospitalStr,
    patientShare: patientStr,
    coveragePercent: companyPct,
    hospitalSharePercent: hospitalPct,
    patientSharePercent: patientPct,
    requiresApproval: companyShare >= parseFloat(contract.requiresApprovalAbove || 0)
  };
}

const toCents = (v) => Math.round(Number(v || 0) * 100);
const fromCents = (c) => (c / 100).toFixed(2);

/**
 * Split `totalCents` over lines in proportion to `weights` (largest remainder), never giving a line more
 * than its `caps` entry. Returns whole piasters that add up exactly to totalCents (or to the sum of the caps).
 */
function apportion(totalCents, weights, caps) {
  const n = weights.length;
  const out = new Array(n).fill(0);
  const sumW = weights.reduce((a, w) => a + w, 0);
  if (!(totalCents > 0) || !(sumW > 0)) return out;
  const exact = weights.map((w) => (totalCents * w) / sumW);
  for (let i = 0; i < n; i++) out[i] = Math.min(Math.floor(exact[i]), caps ? caps[i] : Infinity);
  let left = totalCents - out.reduce((a, v) => a + v, 0);
  // Remaining piasters go to the lines with the largest fractions first, then to any line with room left.
  const order = exact.map((e, i) => [e - Math.floor(e), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(([, i]) => i);
  for (const pass of [order, order]) {
    for (const i of pass) {
      if (left <= 0) break;
      if (caps && out[i] >= caps[i]) continue;
      out[i] += 1; left -= 1;
    }
    if (left <= 0) break;
  }
  while (left > 0) {
    const i = out.findIndex((v, k) => !caps || v < caps[k]);
    if (i < 0) break;
    const room = caps ? caps[i] - out[i] : left;
    const add = Math.min(room, left);
    out[i] += add; left -= add;
  }
  return out;
}

/** The company % and hospital % a contract gives one department; a department without its own rate uses the contract's. */
function rateFor(contract, category) {
  const own = (contract.categoryRates || []).find((r) => r.category === (category || 'other'));
  return own
    ? { coveragePercent: Number(own.coveragePercent), hospitalSharePercent: Number(own.hospitalSharePercent || 0) }
    : { coveragePercent: Number(contract.coveragePercent || 0), hospitalSharePercent: Number(contract.hospitalSharePercent || 0) };
}

/**
 * The ceilings that apply to an invoice under this contract: one per department that has its own, then the
 * contract's own over the whole invoice. A department ceiling without its own basis or scope takes the contract's.
 */
function capsOf(contract) {
  const basis = contract.capBasis || 'company_share';
  const scope = contract.capScope || 'invoice';
  const caps = (contract.categoryRates || [])
    .filter((r) => r.maxAmount != null)
    .map((r) => ({ category: r.category, limit: toCents(r.maxAmount), basis: r.capBasis || basis, scope: r.capScope || scope }));
  if (contract.maxCoverageAmount != null) caps.push({ category: null, limit: toCents(contract.maxCoverageAmount), basis, scope });
  return caps;
}

const capKey = (cap) => cap.category || '*';

/**
 * Company / hospital / patient shares of an invoice whose lines may belong to departments with different rates.
 * lines: [{ base, category }] where base is the line's value after the staff discount and with VAT (unrounded);
 * total: the invoice total. Each line gets its department's rates.
 *
 * Ceilings (capsOf): a department ceiling limits that department's lines, the contract ceiling limits the whole
 * invoice. A "covered_amount" ceiling limits the part of the bill the rate applies to (20% of the first 5,000);
 * a "company_share" ceiling limits what the company pays (20% of everything, at most 5,000). `used` gives, per
 * ceiling (key: department, or '*' for the contract), how much earlier invoices in the same visit or contract
 * year already took from it, in piasters; an invoice-scoped ceiling starts from zero.
 *
 * A contract with one rate for everything and no ceiling gives exactly what calculateCoverage gives.
 * Returns invoice totals (strings, 2 dp), per-line shares that add up to them, and the ceilings that bit.
 */
function splitCoverage(contract, lines, totalAmount, used = {}) {
  const T = toCents(Money.normalize(totalAmount));
  const rates = lines.map((l) => rateFor(contract, l.category));
  const cats = lines.map((l) => l.category || 'other');
  const lineCents = apportion(T, lines.map((l) => Math.max(0, Number(l.base) || 0)));
  const caps = capsOf(contract);
  const applied = [];
  const room = (cap) => Math.max(0, cap.limit - (cap.scope === 'invoice' ? 0 : Math.max(0, Number(used[capKey(cap)]) || 0)));
  const inCap = (cap) => lineCents.map((_, i) => cap.category == null || cats[i] === cap.category);
  const sumWhere = (arr, mask) => arr.reduce((a, v, i) => a + (mask[i] ? v : 0), 0);

  // 1. Covered-amount ceilings shrink the part of each line the rate applies to: departments first, then the contract.
  let covered = lineCents.slice();
  for (const cap of caps.filter((c) => c.basis === 'covered_amount').sort((a, b) => (a.category == null) - (b.category == null))) {
    const mask = inCap(cap);
    const before = sumWhere(covered, mask);
    const limit = room(cap);
    if (before > limit) {
      const part = apportion(limit, covered.map((c, i) => (mask[i] ? c : 0)), covered);
      covered = covered.map((c, i) => (mask[i] ? part[i] : c));
      applied.push({ ...cap, before, after: limit });
    }
  }

  // 2. The company's share of what is covered, rounded per group so a department ceiling is met to the piaster.
  const companyRaw = covered.map((c, i) => (c * rates[i].coveragePercent) / 100);
  const deptCaps = caps.filter((c) => c.basis === 'company_share' && c.category != null);
  const groups = deptCaps.map((cap) => ({ cap, mask: inCap(cap) }));
  const rest = lineCents.map((_, i) => !groups.some((g) => g.mask[i]));
  groups.push({ cap: null, mask: rest });
  let company = new Array(lineCents.length).fill(0);
  for (const { cap, mask } of groups) {
    const raw = companyRaw.map((v, i) => (mask[i] ? v : 0));
    const exact = Math.round(raw.reduce((a, v) => a + v, 0));
    let target = exact;
    if (cap && exact > room(cap)) { target = room(cap); applied.push({ ...cap, before: exact, after: target }); }
    const part = apportion(Math.min(target, sumWhere(covered, mask)), raw, covered);
    company = company.map((v, i) => (mask[i] ? part[i] : v));
  }
  let companyTotal = Math.min(T, company.reduce((a, v) => a + v, 0));
  const whole = caps.find((c) => c.basis === 'company_share' && c.category == null);
  if (whole && companyTotal > room(whole)) {
    applied.push({ ...whole, before: companyTotal, after: room(whole) });
    companyTotal = room(whole);
  }
  if (companyTotal !== company.reduce((a, v) => a + v, 0)) company = apportion(companyTotal, company, company);

  // 3. The hospital's share stays on the full line; the patient pays the rest.
  const hospitalRaw = lineCents.map((c, i) => (c * rates[i].hospitalSharePercent) / 100);
  const space = lineCents.map((c, i) => c - company[i]);
  const hospitalTotal = Math.min(T - companyTotal, Math.round(hospitalRaw.reduce((a, v) => a + v, 0)));
  const hospital = apportion(hospitalTotal, hospitalRaw, space);
  const companySum = company.reduce((a, v) => a + v, 0);
  const hospitalSum = hospital.reduce((a, v) => a + v, 0);
  const same = (k) => rates.every((r) => r[k] === rates[0][k]);
  const uniform = rates.length > 0 && same('coveragePercent') && same('hospitalSharePercent');
  return {
    total: fromCents(T),
    companyShare: fromCents(companySum),
    hospitalShare: fromCents(hospitalSum),
    patientShare: fromCents(T - companySum - hospitalSum),
    // One rate for the whole invoice when every line has the same; null when departments differ.
    coveragePercent: uniform ? rates[0].coveragePercent : null,
    hospitalSharePercent: uniform ? rates[0].hospitalSharePercent : null,
    lines: lineCents.map((c, i) => ({
      coveragePercent: rates[i].coveragePercent, hospitalSharePercent: rates[i].hospitalSharePercent,
      coveredAmount: fromCents(covered[i]),
      companyShare: fromCents(company[i]), hospitalShare: fromCents(hospital[i]), patientShare: fromCents(c - company[i] - hospital[i])
    })),
    capsApplied: applied.map((a) => ({
      category: a.category, basis: a.basis, scope: a.scope, limit: fromCents(a.limit),
      alreadyUsed: fromCents(a.scope === 'invoice' ? 0 : Math.max(0, Number(used[capKey(a)]) || 0)),
      before: fromCents(a.before), after: fromCents(a.after)
    }))
  };
}

/**
 * How much of each visit- or year-scoped ceiling the patient's other invoices under this contract already used,
 * in piasters, keyed like splitCoverage's `used`. Voided and returned invoices do not count (a returned invoice
 * takes its share again when it is resent). Locks the patient's contract usage for the rest of the transaction,
 * so two invoices billed at the same moment cannot both spend the same room.
 */
async function coverageUsed(client, contract, { invoiceId, patientId, visitId }) {
  const caps = capsOf(contract).filter((c) => c.scope !== 'invoice');
  if (!caps.length) return {};
  await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [Number(contract.id) || 0, Number(patientId) || 0]);
  const out = {};
  for (const cap of caps) {
    const metric = cap.basis === 'covered_amount'
      ? 'COALESCE(it.covered_amount, it.company_share * 100 / NULLIF(it.coverage_percent, 0), 0)'
      : 'COALESCE(it.company_share, 0)';
    const where = cap.scope === 'visit'
      ? 'i.visit_id = $5'
      // The contract year that contains today: counted from the contract's start date, in Cairo days.
      : `i.created_at >= (((c.start_date + (EXTRACT(YEAR FROM age((NOW() AT TIME ZONE 'Africa/Cairo')::date, c.start_date))::int * INTERVAL '1 year'))::date)::timestamp AT TIME ZONE 'Africa/Cairo')`;
    const { rows: [r] } = await client.query(
      `SELECT COALESCE(SUM(${metric}), 0) AS used
         FROM invoices i
         JOIN contracts c ON c.id = i.contract_id
         JOIN invoice_items it ON it.invoice_id = i.id
         LEFT JOIN services s ON s.id = it.service_id
        WHERE i.contract_id = $1 AND i.patient_id = $2 AND i.id <> $3 AND i.status NOT IN ('voided', 'returned')
          AND ($4::text IS NULL OR COALESCE(s.category, 'other') = $4) AND ${where}`,
      [contract.id, patientId, invoiceId || 0, cap.category, ...(cap.scope === 'visit' ? [visitId || 0] : [])]);
    out[capKey(cap)] = toCents(r.used);
  }
  return out;
}

/** Replace a contract's department rates. A department left out (or sent empty) uses the contract's own rate. */
async function setCategoryRates(contractId, rates, user) {
  requireDb();
  const list = Array.isArray(rates) ? rates : [];
  const seen = new Set();
  for (const r of list) {
    const cov = Number(r.coveragePercent);
    const hosp = Number(r.hospitalSharePercent || 0);
    if (!RATE_CATEGORIES.includes(r.category) || seen.has(r.category)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'قسم غير صالح أو مكرر في نسب الأقسام', 400, { fields: ['rates'] });
    }
    if (![cov, hosp].every((v) => Number.isInteger(v) && v >= 0 && v <= 100) || cov + hosp > 100) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نسب القسم غير صالحة (الشركة + المستشفى ≤ 100%)', 400, { fields: ['rates'], category: r.category });
    }
    const max = r.maxAmount == null || r.maxAmount === '' ? null : Number(r.maxAmount);
    if (max != null && !(Number.isFinite(max) && max >= 0)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سقف القسم غير صالح', 400, { fields: ['rates'], category: r.category });
    }
    if ((r.capBasis && !CAP_BASES.includes(r.capBasis)) || (r.capScope && !CAP_SCOPES.includes(r.capScope))) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'طريقة حساب سقف القسم غير صالحة', 400, { fields: ['rates'], category: r.category });
    }
    r.maxAmount = max == null ? null : Money.normalize(max);
    seen.add(r.category);
  }
  return withTransaction(async (client) => {
    const { rows: [c] } = await client.query(
      'SELECT id FROM contracts WHERE id = $1 AND branch_id = $2 FOR UPDATE', [contractId, branchOf(user)]);
    if (!c) throw new AppError(ErrorCodes.NOT_FOUND, 'العقد غير موجود', 404);
    const { rows: before } = await client.query(
      `SELECT category, coverage_percent, hospital_share_percent, max_amount, cap_basis, cap_scope
         FROM contract_category_rates WHERE contract_id = $1 ORDER BY category`, [contractId]);
    await client.query('DELETE FROM contract_category_rates WHERE contract_id = $1', [contractId]);
    if (list.length) {
      await client.query(
        `INSERT INTO contract_category_rates (contract_id, category, coverage_percent, hospital_share_percent, updated_by,
                                              max_amount, cap_basis, cap_scope)
         SELECT $1, cat, cov, hosp, $5, mx::numeric, cb, cs
           FROM unnest($2::text[], $3::int[], $4::int[], $6::text[], $7::text[], $8::text[]) AS t(cat, cov, hosp, mx, cb, cs)`,
        [contractId, list.map((r) => r.category), list.map((r) => Number(r.coveragePercent)),
         list.map((r) => Number(r.hospitalSharePercent || 0)), user?.id ?? null,
         list.map((r) => r.maxAmount), list.map((r) => r.capBasis || null), list.map((r) => r.capScope || null)]);
    }
    await audit.record(client, { user, action: 'contracts.set_category_rates', entity: 'contract', entityId: contractId,
      before: { rates: before }, after: { rates: list } });
    const { rows } = await client.query(`SELECT c.*, ${RATES_SQL} FROM contracts c WHERE c.id = $1`, [contractId]);
    return mapContract(rows[0]);
  }, user);
}

async function getPatientContract(patientId, user, client = null) {
  requireDb();
  // Inside a transaction callers must pass their client: a second pool connection per request deadlocks the pool under load
  const { rows } = await (client || getPool()).query(
    `SELECT pc.id, pc.membership_number, pc.linked_at,
            c.id AS contract_id, c.company_name, c.contract_number, c.start_date, c.end_date,
            c.coverage_percent, c.hospital_share_percent, c.max_coverage_amount, c.cap_basis, c.cap_scope,
            c.requires_approval_above, c.active, ${RATES_SQL}
       FROM patient_contracts pc
       JOIN contracts c ON c.id = pc.contract_id
      WHERE pc.patient_id = $1 AND c.branch_id = $2 AND c.active = true
        AND c.start_date <= CURRENT_DATE AND c.end_date >= CURRENT_DATE`,
    [patientId, branchOf(user)]);
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    id: r.id, patientId: Number(patientId), contractId: r.contract_id,
    membershipNumber: r.membership_number, linkedAt: r.linked_at,
    contract: {
      id: r.contract_id, companyName: r.company_name, contractNumber: r.contract_number,
      startDate: r.start_date, endDate: r.end_date, coveragePercent: r.coverage_percent,
      hospitalSharePercent: r.hospital_share_percent != null ? Number(r.hospital_share_percent) : 0,
      maxCoverageAmount: r.max_coverage_amount != null ? Number(r.max_coverage_amount) : null,
      ...capOf(r),
      requiresApprovalAbove: Number(r.requires_approval_above), active: r.active,
      categoryRates: mapRates(r.category_rates)
    }
  };
}

/**
 * One contract by id, in the shape getPatientContract returns under `contract`.
 * Used when reception picks a contract for a single invoice (it is not saved on the patient).
 * requireValid: the contract must be active and inside its dates today.
 */
async function getContractById(client, contractId, user, { requireValid = true } = {}) {
  requireDb();
  const { rows: [r] } = await (client || getPool()).query(
    `SELECT id, company_name, contract_number, start_date, end_date, coverage_percent, hospital_share_percent,
            max_coverage_amount, cap_basis, cap_scope, requires_approval_above, active,
            (active AND start_date <= CURRENT_DATE AND end_date >= CURRENT_DATE) AS valid, ${RATES_SQL}
       FROM contracts c WHERE id = $1 AND branch_id = $2`,
    [contractId, branchOf(user)]);
  if (!r) throw new AppError(ErrorCodes.NOT_FOUND, 'التعاقد غير موجود', 404);
  if (requireValid && !r.valid) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'التعاقد غير ساري اليوم', 400, { fields: ['contractId'] });
  }
  return {
    id: r.id, companyName: r.company_name, contractNumber: r.contract_number,
    startDate: r.start_date, endDate: r.end_date, coveragePercent: r.coverage_percent,
    hospitalSharePercent: r.hospital_share_percent != null ? Number(r.hospital_share_percent) : 0,
    maxCoverageAmount: r.max_coverage_amount != null ? Number(r.max_coverage_amount) : null,
    ...capOf(r),
    requiresApprovalAbove: Number(r.requires_approval_above), active: r.active,
    categoryRates: mapRates(r.category_rates)
  };
}

async function listContracts(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT c.*, ${RATES_SQL} FROM contracts c WHERE c.branch_id = $1 ORDER BY c.company_name ASC`, [branchOf(user)]);
  return rows.map(mapContract);
}

async function setServicePrice(contractId, serviceId, price, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: c } = await client.query(
      'SELECT id FROM contracts WHERE id = $1 AND branch_id = $2', [contractId, branchOf(user)]);
    if (!c[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'العقد غير موجود', 404);
    const { rows } = await client.query(
      `INSERT INTO contract_service_prices (contract_id, service_id, price)
       VALUES ($1, $2, $3)
       ON CONFLICT (contract_id, service_id) DO UPDATE SET price = EXCLUDED.price
       RETURNING *`,
      [contractId, serviceId, Money.normalize(price)]);
    await audit.record(client, { user, action: 'contracts.set_service_price', entity: 'contract_service_price',
      entityId: rows[0].id, after: { contractId, serviceId, price: rows[0].price } });
    return { id: rows[0].id, contractId, serviceId, price: Number(rows[0].price) };
  }, user);
}

async function listServicePrices(contractId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT csp.*, s.name_ar, s.code
       FROM contract_service_prices csp
       JOIN services s ON s.id = csp.service_id
       JOIN contracts c ON c.id = csp.contract_id
      WHERE csp.contract_id = $1 AND c.branch_id = $2
      ORDER BY s.name_ar`,
    [contractId, branchOf(user)]);
  return rows.map((r) => ({
    id: r.id, contractId: r.contract_id, serviceId: r.service_id,
    price: Number(r.price), serviceName: r.name_ar, serviceCode: r.code
  }));
}

/** Resolve unit price for a service under a contract (contract price or catalog). */
async function resolveServicePrice(client, contractId, serviceId, catalogPrice) {
  if (!contractId) return catalogPrice;
  const { rows } = await client.query(
    'SELECT price FROM contract_service_prices WHERE contract_id = $1 AND service_id = $2',
    [contractId, serviceId]);
  return rows[0] ? rows[0].price : catalogPrice;
}

async function generateMonthlyClaim(contractId, year, month, user) {
  requireDb();
  const y = Number(year); const m = Number(month);
  if (!y || !m || m < 1 || m > 12) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سنة وشهر صالحان مطلوبان', 400);
  return withTransaction(async (client) => {
    const { rows: c } = await client.query(
      'SELECT id FROM contracts WHERE id = $1 AND branch_id = $2', [contractId, branchOf(user)]);
    if (!c[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'العقد غير موجود', 404);
    // Only invoices the treasury approved (approved, partly or fully paid) are claimed (F-INS-04);
    // returned or unapproved ones are not owed by the company yet. An invoice already listed in
    // another claim is not claimed twice. Months are Cairo months (the session time zone, 0085).
    // An invoice belongs to the month the treasury approved it (when the company starts to owe it), so one
    // drafted on the 31st and approved on the 1st is claimed in the new month instead of falling between two.
    const { rows: eligible } = await client.query(
      `SELECT i.id, i.company_share, COALESCE(i.patient_share, i.total - i.company_share) AS patient_share
         FROM invoices i
        WHERE i.contract_id = $1 AND i.branch_id = $2
          AND i.status IN ('approved', 'partial', 'paid')
          AND EXTRACT(YEAR FROM COALESCE(i.approved_at, i.created_at)) = $3
          AND EXTRACT(MONTH FROM COALESCE(i.approved_at, i.created_at)) = $4
          AND NOT EXISTS (
            SELECT 1 FROM insurance_claim_items ci JOIN insurance_claims oc ON oc.id = ci.claim_id
             WHERE ci.invoice_id = i.id
               AND NOT (oc.contract_id = $1 AND oc.period_year = $3 AND oc.period_month = $4 AND oc.branch_id = $2))
        ORDER BY i.id
        FOR UPDATE OF i`,
      [contractId, branchOf(user), y, m]);
    const sum = (k) => eligible.reduce((t, r) => Money.add(t, Money.normalize(r[k] || 0)), '0.00');
    const agg = [{ cnt: eligible.length, company_share: sum('company_share'), patient_share: sum('patient_share') }];
    const a = agg[0];
    const { rows } = await client.query(
      `INSERT INTO insurance_claims
         (contract_id, period_year, period_month, total_invoices, total_company_share, total_patient_share, status, branch_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8)
       ON CONFLICT (contract_id, period_year, period_month, branch_id) DO UPDATE SET
         total_invoices = EXCLUDED.total_invoices,
         total_company_share = EXCLUDED.total_company_share,
         total_patient_share = EXCLUDED.total_patient_share
       WHERE insurance_claims.status = 'draft'
       RETURNING *`,
      [contractId, y, m, a.cnt, a.company_share, a.patient_share, branchOf(user), user?.id ?? null]);
    const claim = rows[0];
    if (!claim) {
      throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن إعادة إنشاء مطالبة تم إرسالها أو تسويتها؛ أعدها لمسودة بعد رفضها أولاً', 409);
    }
    await client.query('DELETE FROM insurance_claim_items WHERE claim_id = $1', [claim.id]);
    for (const r of eligible) {
      await client.query(
        `INSERT INTO insurance_claim_items (claim_id, invoice_id, company_share, patient_share) VALUES ($1,$2,$3,$4)`,
        [claim.id, r.id, Money.normalize(r.company_share || 0), Money.normalize(r.patient_share || 0)]);
    }
    await audit.record(client, { user, action: 'contracts.generate_claim', entity: 'insurance_claim',
      entityId: claim.id, after: { year: y, month: m, totalInvoices: a.cnt } });
    return {
      id: claim.id, contractId, year: y, month: m,
      totalInvoices: claim.total_invoices,
      totalCompanyShare: Number(claim.total_company_share),
      totalPatientShare: Number(claim.total_patient_share),
      status: claim.status
    };
  }, user);
}

async function listClaims(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT ic.*, c.company_name, c.contract_number
       FROM insurance_claims ic
       JOIN contracts c ON c.id = ic.contract_id
      WHERE ic.branch_id = $1
      ORDER BY ic.period_year DESC, ic.period_month DESC
      LIMIT 100`, [branchOf(user)]);
  return rows.map((r) => ({
    id: r.id, contractId: r.contract_id, companyName: r.company_name, contractNumber: r.contract_number,
    year: r.period_year, month: r.period_month, totalInvoices: r.total_invoices,
    totalCompanyShare: Number(r.total_company_share), totalPatientShare: Number(r.total_patient_share),
    receivedAmount: r.received_amount == null ? null : Number(r.received_amount),
    shortfallAmount: r.shortfall_amount == null ? null : Number(r.shortfall_amount), shortfallReason: r.shortfall_reason || null,
    status: r.status, createdAt: r.created_at
  }));
}

/**
 * Moves a claim through draft → submitted → paid | rejected. Settling ('paid') needs the amount the
 * company actually paid: the bank is debited with that, any shortfall (rejected lines, contractual
 * discounts) goes to 4150 with its reason, and the claim's receivable is cleared in full (F-INS-02).
 */
async function updateClaimStatus(id, status, user, { receivedAmount, reason } = {}) {
  requireDb();
  const allowed = ['draft', 'submitted', 'paid', 'rejected'];
  if (!allowed.includes(status)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حالة مطالبة غير صالحة', 400);
  }
  return withTransaction(async (client) => {
    const cur = await client.query(
      'SELECT * FROM insurance_claims WHERE id = $1 AND branch_id = $2 FOR UPDATE',
      [id, branchOf(user)]);
    const prev = cur.rows[0];
    if (!prev) throw new AppError(ErrorCodes.NOT_FOUND, 'المطالبة غير موجودة', 404);
    if (prev.status === status) {
      return { id: prev.id, status: prev.status, journalId: null };
    }
    const transitions = {
      draft: ['submitted', 'paid', 'rejected'],
      submitted: ['paid', 'rejected'],
      rejected: ['draft'],
      paid: []
    };
    if (!transitions[prev.status]?.includes(status)) {
      throw new AppError(ErrorCodes.CONFLICT, 'انتقال حالة المطالبة غير مسموح؛ المطالبة المسددة نهائية', 409,
        { from: prev.status, to: status });
    }
    if (status === 'submitted' || status === 'paid') {
      // A draft can go stale: an invoice voided after the draft was generated is not owed.
      const { rows: stale } = await client.query(
        `SELECT i.invoice_number FROM insurance_claim_items ci JOIN invoices i ON i.id = ci.invoice_id
          WHERE ci.claim_id = $1 AND (i.status NOT IN ('approved', 'partial', 'paid') OR i.company_share IS DISTINCT FROM ci.company_share)
          LIMIT 5`, [id]);
      if (stale.length) {
        throw new AppError(ErrorCodes.CONFLICT,
          `فواتير في المطالبة تغيّرت أو أُلغيت (${stale.map((r) => r.invoice_number).join('، ')})؛ أعد توليد المطالبة`, 409);
      }
    }
    const companyShare = Money.normalize(prev.total_company_share || 0);
    let received = null;
    let shortfall = '0.00';
    if (status === 'paid') {
      if (receivedAmount == null || receivedAmount === '') {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أدخل المبلغ المحصّل فعلاً من الشركة', 400, { fields: ['receivedAmount'] });
      }
      try { received = Money.normalize(String(receivedAmount)); } catch {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المبلغ المحصّل غير صالح', 400, { fields: ['receivedAmount'] });
      }
      if (Money.compare(received, 0) < 0 || Money.compare(received, companyShare) > 0) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR,
          `المبلغ المحصّل بين 0 وحصة الشركة ${companyShare}`, 400, { fields: ['receivedAmount'] });
      }
      shortfall = Money.subtract(companyShare, received);
      if (Money.isPositive(shortfall) && !String(reason || '').trim()) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR,
          `اذكر سبب الفرق ${shortfall} (رفض بنود أو خصم تعاقدي)`, 400, { fields: ['reason'] });
      }
      const existing = await client.query(
        `SELECT 1 FROM ledger_entries WHERE reference_type = 'insurance_claim' AND reference_id = $1
         UNION ALL
         SELECT 1 FROM journal_entries WHERE reference_type = 'insurance_claim' AND reference_id = $2 LIMIT 1`,
        [id, String(id)]);
      if (existing.rows[0]) {
        throw new AppError(ErrorCodes.CONFLICT, 'يوجد قيد تحصيل سابق لهذه المطالبة؛ يلزم مراجعة محاسبية', 409);
      }
    }
    const { rows } = await client.query(
      `UPDATE insurance_claims SET status = $2,
              received_amount = CASE WHEN $8 THEN $4::numeric ELSE received_amount END,
              shortfall_amount = CASE WHEN $8 THEN $5::numeric ELSE shortfall_amount END,
              shortfall_reason = CASE WHEN $8 THEN $6::text ELSE shortfall_reason END,
              settled_by = CASE WHEN $8 THEN $7::int ELSE settled_by END,
              settled_at = CASE WHEN $8 THEN NOW() ELSE settled_at END
        WHERE id = $1 AND branch_id = $3 RETURNING *`,
      [id, status, branchOf(user), received, shortfall, String(reason || '').trim() || null, user?.id ?? null,
        status === 'paid']);
    let journalId = null;
    if (status === 'paid' && Money.isPositive(companyShare)) {
      // The part already accrued as a receivable clears 1300; older (cash-basis) invoices were never
      // booked, so their part is revenue now.
      // Claims generated before claim lines existed (0087) have none and keep the month query.
      const { rows: [{ n: lineCount }] } = await client.query(
        'SELECT COUNT(*)::int AS n FROM insurance_claim_items WHERE claim_id = $1', [id]);
      const acc = lineCount > 0
        ? await client.query(
          `SELECT COALESCE(SUM(ci.company_share),0) AS accrued FROM insurance_claim_items ci
            WHERE ci.claim_id = $1
              AND (SELECT COUNT(*) FILTER (WHERE je.reference_type = 'invoice_issue')
                        - COUNT(*) FILTER (WHERE je.reference_type = 'invoice_unissue')
                     FROM journal_entries je WHERE je.reference_id = ci.invoice_id::text AND je.status = 'posted'
                      AND je.reference_type IN ('invoice_issue', 'invoice_unissue')) > 0`, [id])
        : await client.query(
          `SELECT COALESCE(SUM(i.company_share),0) AS accrued FROM invoices i
            WHERE i.contract_id = $1 AND i.branch_id = $2 AND i.status <> 'voided'
              AND EXTRACT(YEAR FROM i.created_at) = $3 AND EXTRACT(MONTH FROM i.created_at) = $4
              AND (SELECT COUNT(*) FILTER (WHERE je.reference_type = 'invoice_issue')
                        - COUNT(*) FILTER (WHERE je.reference_type = 'invoice_unissue')
                     FROM journal_entries je WHERE je.reference_id = i.id::text AND je.status = 'posted'
                      AND je.reference_type IN ('invoice_issue', 'invoice_unissue')) > 0`,
          [prev.contract_id, branchOf(user), prev.period_year, prev.period_month]);
      const accruedRaw = Money.normalize(acc.rows[0].accrued || 0);
      const accrued = Money.compare(accruedRaw, companyShare) > 0 ? companyShare : accruedRaw;
      const legacy = Money.subtract(companyShare, accrued);
      const entry = await ledger.postBalancedJournal(client, {
        description: `تسوية مطالبة تأمين #${id}: محصّل ${received}${Money.isPositive(shortfall) ? ` وفرق ${shortfall}` : ''}`,
        referenceType: 'insurance_claim', referenceId: id,
        branchId: branchOf(user), createdBy: user?.id ?? null,
        lines: [
          { accountCode: ledger.Accounts.BANK, debit: received, memo: 'تحصيل من شركة التأمين' },
          { accountCode: ledger.Accounts.CLAIM_SHORTFALL, debit: shortfall, memo: String(reason || '').trim().slice(0, 300) || null },
          { accountCode: ledger.Accounts.AR, credit: accrued, memo: 'تسوية ذمم حصة الشركة' },
          { accountCode: ledger.Accounts.REVENUE, credit: legacy, memo: 'حصة الشركة لفواتير قبل الاستحقاق' }
        ]
      });
      journalId = entry?.id || null;
    }
    await audit.record(client, { user, action: 'contracts.claim_status', entity: 'insurance_claim',
      entityId: id, before: { status: prev.status },
      after: { status, journalId, ...(status === 'paid' && { receivedAmount: received, shortfall, reason: reason || null }) } });
    return {
      id: rows[0].id, status: rows[0].status, journalId, companyShare: prev.total_company_share,
      receivedAmount: rows[0].received_amount, shortfallAmount: rows[0].shortfall_amount
    };
  }, user);
}

const isoDay = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : null);

/** Split an invoice-level amount (piasters) over lines by weight; the last line takes the rounding. */
function spread(totalCents, weights) {
  const sum = weights.reduce((a, w) => a + w, 0);
  let left = totalCents;
  return weights.map((w, i) => {
    if (i === weights.length - 1) return left;
    const part = sum > 0 ? Math.round((totalCents * w) / sum) : 0;
    left -= part;
    return part;
  });
}

/**
 * Statement of a contract for a period: every patient who was billed under it, each service line with its
 * department and the company / hospital / patient shares, totals per patient, per department and overall.
 * Counts invoices the treasury approved (approved, partial, paid) dated (Cairo) within from..to, like the
 * monthly claim. Lines of invoices issued before department rates have their invoice's shares spread by value.
 */
async function getContractStatement(contractId, { from, to } = {}, user) {
  requireDb();
  const f = isoDay(from);
  const t = isoDay(to);
  if ((from && !f) || (to && !t) || (f && t && f > t)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الفترة غير صحيحة', 400, { fields: ['from', 'to'] });
  }
  const pool = getPool();
  const { rows: [c] } = await pool.query(
    `SELECT c.*, ${RATES_SQL} FROM contracts c WHERE c.id = $1 AND c.branch_id = $2`, [contractId, branchOf(user)]);
  if (!c) throw new AppError(ErrorCodes.NOT_FOUND, 'العقد غير موجود', 404);

  const { rows } = await pool.query(
    `SELECT i.id AS invoice_id, i.invoice_number, i.status, i.created_at, i.total, i.paid_amount,
            i.company_share AS inv_company, i.hospital_share AS inv_hospital,
            COALESCE(i.patient_share, i.total - i.company_share - i.hospital_share) AS inv_patient,
            p.id AS patient_id, p.full_name, p.mrn, pc.membership_number,
            it.id AS item_id, it.description, it.quantity, it.amount, s.category,
            it.company_share, it.hospital_share, it.patient_share, it.coverage_percent
       FROM invoices i
       JOIN patients p ON p.id = i.patient_id
       JOIN invoice_items it ON it.invoice_id = i.id
       LEFT JOIN services s ON s.id = it.service_id
       LEFT JOIN patient_contracts pc ON pc.patient_id = p.id AND pc.contract_id = i.contract_id
      WHERE i.contract_id = $1 AND i.branch_id = $2 AND i.status IN ('approved', 'partial', 'paid')
        AND ($3::date IS NULL OR (i.created_at AT TIME ZONE 'Africa/Cairo')::date >= $3::date)
        AND ($4::date IS NULL OR (i.created_at AT TIME ZONE 'Africa/Cairo')::date <= $4::date)
      ORDER BY p.full_name, i.created_at, i.id, it.id`,
    [contractId, branchOf(user), f, t]);

  // Group the lines by invoice, filling in shares for lines billed before they were kept per line
  const invoices = new Map();
  for (const r of rows) {
    if (!invoices.has(r.invoice_id)) invoices.set(r.invoice_id, { head: r, lines: [] });
    invoices.get(r.invoice_id).lines.push(r);
  }
  const patients = new Map();
  const byCategory = new Map();
  const totals = { invoices: 0, total: 0, company: 0, hospital: 0, patient: 0, paid: 0 };
  for (const { head, lines } of invoices.values()) {
    const kept = lines.every((l) => l.company_share != null);
    const gross = lines.map((l) => Number(l.amount) * Number(l.quantity));
    const share = (k, invK) => (kept ? lines.map((l) => toCents(l[k])) : spread(toCents(head[invK]), gross));
    const co = share('company_share', 'inv_company');
    const ho = share('hospital_share', 'inv_hospital');
    const pa = share('patient_share', 'inv_patient');
    if (!patients.has(head.patient_id)) {
      patients.set(head.patient_id, { patientId: head.patient_id, name: head.full_name, mrn: head.mrn, membershipNumber: head.membership_number,
        invoices: 0, total: 0, company: 0, hospital: 0, patient: 0, lines: [] });
    }
    const pt = patients.get(head.patient_id);
    pt.invoices += 1;
    totals.invoices += 1;
    totals.paid += toCents(head.paid_amount);
    lines.forEach((l, i) => {
      const net = co[i] + ho[i] + pa[i];
      const cat = l.category || 'other';
      pt.lines.push({ date: head.created_at, invoiceNumber: head.invoice_number, invoiceStatus: head.status, description: l.description,
        category: cat, quantity: Number(l.quantity), coveragePercent: l.coverage_percent,
        total: fromCents(net), companyShare: fromCents(co[i]), hospitalShare: fromCents(ho[i]), patientShare: fromCents(pa[i]) });
      for (const acc of [pt, totals]) { acc.total += net; acc.company += co[i]; acc.hospital += ho[i]; acc.patient += pa[i]; }
      if (!byCategory.has(cat)) byCategory.set(cat, { category: cat, lines: 0, total: 0, company: 0, hospital: 0, patient: 0 });
      const bc = byCategory.get(cat);
      bc.lines += 1; bc.total += net; bc.company += co[i]; bc.hospital += ho[i]; bc.patient += pa[i];
    });
  }
  const money = (o) => ({ ...o, total: fromCents(o.total), company: fromCents(o.company), hospital: fromCents(o.hospital), patient: fromCents(o.patient) });
  const patientList = [...patients.values()].map(money);
  if (patientList.length) await audit.recordAccess(user, patientList.map((p) => p.patientId), 'contract.statement');
  return {
    contract: mapContract(c),
    from: f, to: t,
    summary: { ...money(totals), paid: fromCents(totals.paid), patients: patientList.length },
    byCategory: RATE_CATEGORIES.filter((k) => byCategory.has(k)).map((k) => money(byCategory.get(k))),
    patients: patientList
  };
}

module.exports = {
  createContract, linkPatientToContract, calculateCoverage, splitCoverage, coverageUsed, CAP_BASES, CAP_SCOPES, setCategoryRates, RATE_CATEGORIES, getPatientContract, getContractById, listContracts,
  setServicePrice, listServicePrices, resolveServicePrice, generateMonthlyClaim, listClaims,
  updateClaimStatus, getContractStatement
};
