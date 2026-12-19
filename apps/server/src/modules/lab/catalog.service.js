const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const row = (r) => ({ id: r.id, name: r.name, sampleType: r.sample_type, items: r.items, active: r.active, tatMinutes: r.tat_minutes, serviceId: r.service_id });

async function listTests() {
  const { rows } = await getPool().query('SELECT * FROM lab_tests WHERE active ORDER BY name');
  return rows.map(row);
}

// Saving by name creates the test or replaces its items.
async function saveTest(data, user) {
  return withTransaction(async (client) => {
    if (data.serviceId) {
      const { rows: [svc] } = await client.query(
        "SELECT id FROM services WHERE id = $1 AND category = 'lab' AND branch_id = $2", [data.serviceId, user.branchId || 1]);
      if (!svc) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الخدمة ليست من خدمات المعمل', 400, { fields: ['serviceId'] });
      const { rows: [other] } = await client.query(
        'SELECT name FROM lab_tests WHERE service_id = $1 AND active AND name <> $2', [data.serviceId, data.name]);
      if (other) throw new AppError(ErrorCodes.CONFLICT, `الخدمة مربوطة بالفعل بتحليل: ${other.name}`, 409);
    }
    const { rows: [r] } = await client.query(
      `INSERT INTO lab_tests (name, sample_type, items, active, updated_by, tat_minutes, service_id) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (name) DO UPDATE SET sample_type = $2, items = $3, active = $4, updated_by = $5, tat_minutes = $6,
         service_id = $7, updated_at = NOW()
       RETURNING *`,
      [data.name, data.sampleType || 'blood', JSON.stringify(data.items), data.active !== false, user.id,
        data.tatMinutes ?? null, data.serviceId ?? null]);
    await audit.record(client, { user, action: 'lab.catalog_save', entity: 'lab_test', entityId: r.id, after: row(r) });
    return row(r);
  }, user);
}

/**
 * Reads a normal range typed as text: "70 - 110", "< 5", "≤ 5", "> 10", "≥ 10".
 * Anything else (for example "Negative") cannot be compared with a number, so it is refused here.
 */
function parseRangeText(text) {
  const t = String(text || '').trim().replace(/[–—−]/g, '-').replace(/،/g, '.').replace(/٫/g, '.');
  const num = '(-?\\d+(?:\\.\\d+)?)';
  let m = new RegExp(`^${num}\\s*(?:-|to|إلى|الى)\\s*${num}$`, 'i').exec(t);
  if (m) return { low: Number(m[1]), high: Number(m[2]) };
  m = new RegExp(`^(?:<|≤|<=|up to|حتى)\\s*${num}$`, 'i').exec(t);
  if (m) return { high: Number(m[1]) };
  m = new RegExp(`^(?:>|≥|>=)\\s*${num}$`, 'i').exec(t);
  if (m) return { low: Number(m[1]) };
  return null;
}

/**
 * The lab doctor records a normal range while entering a result: it is kept in the test catalogue (the test
 * is created when it is not there yet), so the next result of that test shows it and flags high/low by itself.
 * The range applies to every patient; sex- or age-specific ranges are set in the tests guide.
 */
async function saveRange({ testId = null, serviceId = null, name, unit = null, range }, user) {
  const parsed = parseRangeText(range);
  if (!parsed || (parsed.low != null && parsed.high != null && parsed.low > parsed.high)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR,
      'اكتب المعدل بصيغة 70 - 110 أو < 5 أو > 10 ليُحسب التنبيه تلقائيًا (للنصوص مثل Negative اتركه في خانة المعدل للنتيجة فقط)', 400, { fields: ['range'] });
  }
  const itemName = String(name || '').trim();
  return withTransaction(async (client) => {
    let found;
    if (testId) found = (await client.query('SELECT * FROM lab_tests WHERE id = $1 FOR UPDATE', [testId])).rows[0];
    if (!found && serviceId) found = (await client.query('SELECT * FROM lab_tests WHERE service_id = $1 AND active ORDER BY id LIMIT 1 FOR UPDATE', [serviceId])).rows[0];
    if (!found) found = (await client.query('SELECT * FROM lab_tests WHERE name = $1 FOR UPDATE', [itemName])).rows[0];
    if (!found) {
      if (serviceId) {
        const { rows: [svc] } = await client.query(
          "SELECT id FROM services WHERE id = $1 AND category = 'lab' AND branch_id = $2", [serviceId, user.branchId || 1]);
        if (!svc) serviceId = null;
      }
      const items = [{ name: itemName, unit: unit || null, ranges: [parsed] }];
      const { rows: [r] } = await client.query(
        `INSERT INTO lab_tests (name, sample_type, items, active, updated_by, service_id) VALUES ($1,'blood',$2,true,$3,$4) RETURNING *`,
        [itemName, JSON.stringify(items), user.id, serviceId || null]);
      await audit.record(client, { user, action: 'lab.catalog_save', entity: 'lab_test', entityId: r.id, after: row(r) });
      return row(r);
    }
    const items = found.items || [];
    let item = items.find((i) => String(i.name).trim().toLowerCase() === itemName.toLowerCase());
    if (!item) { item = { name: itemName, unit: unit || null, ranges: [] }; items.push(item); }
    if (unit && !item.unit) item.unit = unit;
    // The all-patients range is replaced; sex/age-specific ones stay as they are.
    item.ranges = [...(item.ranges || []).filter((r) => r.sex || r.ageMin != null || r.ageMax != null), parsed];
    const { rows: [r] } = await client.query(
      'UPDATE lab_tests SET items = $2, updated_by = $3, updated_at = NOW() WHERE id = $1 RETURNING *', [found.id, JSON.stringify(items), user.id]);
    await audit.record(client, { user, action: 'lab.catalog_range', entity: 'lab_test', entityId: r.id, after: { item: itemName, range: parsed } });
    return row(r);
  }, user);
}

function ageYears(dob) {
  return dob ? Math.floor((Date.now() - new Date(dob).getTime()) / 31557600000) : null;
}

// A range applies only when the patient is known to match its sex and age limits.
function matchRange(ranges, { gender, age }) {
  const g = /^(m|male|ذكر)$/i.test(gender || '') ? 'male' : /^(f|female|أنثى|انثى)$/i.test(gender || '') ? 'female' : null;
  const fits = (r) => (!r.sex || r.sex === g)
    && (r.ageMin == null || (age != null && age >= r.ageMin))
    && (r.ageMax == null || (age != null && age <= r.ageMax));
  const found = (ranges || []).filter(fits);
  return found.length === 1 ? found[0] : null; // overlapping ranges: do not guess
}

const NEGATIVE_RESULT = /^(neg(ative)?|non[\s-]?reactive|not detected|nil|-ve|سالب|لا يوجد)(\s|$|\()/i;
const POSITIVE_RESULT = /^(pos(itive)?|reactive|detected|\+ve|\+|موجب)(\s|$|\()/i;

// A range with negative: true is a yes/no test: a negative result is normal, a positive one is flagged abnormal.
function flagFor(value, r) {
  const text = String(value).trim();
  if (r?.negative) return NEGATIVE_RESULT.test(text) ? 'normal' : POSITIVE_RESULT.test(text) ? 'abnormal' : null;
  if (!r || !/^-?\d+(\.\d+)?$/.test(text)) return null;
  const v = Number(text);
  if ((r.criticalLow != null && v <= r.criticalLow) || (r.criticalHigh != null && v >= r.criticalHigh)) return 'critical';
  if (r.low != null && v < r.low) return 'low';
  if (r.high != null && v > r.high) return 'high';
  return r.low != null || r.high != null ? 'normal' : null;
}

const rangeText = (r) => (r.negative ? 'Negative'
  : r.low != null && r.high != null ? `${r.low} - ${r.high}`
  : r.low != null ? `≥ ${r.low}` : r.high != null ? `≤ ${r.high}` : null);

// Server-side flags for catalogue items (code "T<testId>"); a manual "critical" is never downgraded.
async function applyCatalog(client, tests, patientId) {
  const ids = [...new Set(tests.map((t) => Number(/^T(\d+)$/.exec(t.code || '')?.[1])).filter(Boolean))];
  if (!ids.length) return tests;
  const { rows } = await client.query('SELECT id, items FROM lab_tests WHERE id = ANY($1)', [ids]);
  const { rows: [p] } = await client.query('SELECT gender, date_of_birth FROM patients WHERE id = $1', [patientId]);
  const who = { gender: p?.gender, age: ageYears(p?.date_of_birth) };
  return tests.map((t) => {
    const item = rows.find((r) => `T${r.id}` === t.code)?.items.find((i) => i.name === t.name);
    const range = item && matchRange(item.ranges, who);
    if (!range) return t;
    const flag = flagFor(t.value, range);
    return { ...t, unit: item.unit || t.unit, referenceRange: rangeText(range) || t.referenceRange,
      flag: t.flag === 'critical' ? 'critical' : flag || t.flag };
  });
}

module.exports = { listTests, saveTest, saveRange, parseRangeText, applyCatalog, matchRange, flagFor };
