const { getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const row = (r) => ({ id: r.id, name: r.name, sampleType: r.sample_type, items: r.items, active: r.active, tatMinutes: r.tat_minutes });

async function listTests() {
  const { rows } = await getPool().query('SELECT * FROM lab_tests WHERE active ORDER BY name');
  return rows.map(row);
}

// Saving by name creates the test or replaces its items.
async function saveTest(data, user) {
  return withTransaction(async (client) => {
    const { rows: [r] } = await client.query(
      `INSERT INTO lab_tests (name, sample_type, items, active, updated_by, tat_minutes) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (name) DO UPDATE SET sample_type = $2, items = $3, active = $4, updated_by = $5, tat_minutes = $6, updated_at = NOW()
       RETURNING *`,
      [data.name, data.sampleType || 'blood', JSON.stringify(data.items), data.active !== false, user.id, data.tatMinutes ?? null]);
    await audit.record(client, { user, action: 'lab.catalog_save', entity: 'lab_test', entityId: r.id, after: row(r) });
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

function flagFor(value, r) {
  const text = String(value).trim();
  if (!r || !/^-?\d+(\.\d+)?$/.test(text)) return null;
  const v = Number(text);
  if ((r.criticalLow != null && v <= r.criticalLow) || (r.criticalHigh != null && v >= r.criticalHigh)) return 'critical';
  if (r.low != null && v < r.low) return 'low';
  if (r.high != null && v > r.high) return 'high';
  return r.low != null || r.high != null ? 'normal' : null;
}

const rangeText = (r) => (r.low != null && r.high != null ? `${r.low} - ${r.high}`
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

module.exports = { listTests, saveTest, applyCatalog, matchRange, flagFor };
