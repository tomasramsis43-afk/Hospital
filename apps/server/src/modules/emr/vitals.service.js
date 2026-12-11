/**
 * Vital signs recorded in the clinic (or by nursing) against a visit, and the patient's vitals history
 * across clinic visits, nursing notes and emergency triage, for the doctor's trend view.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

/** Accepted measurements: [min, max]. Anything outside is a typing mistake, not a reading. */
const RANGES = {
  bpSys: [40, 300], bpDia: [20, 200], pulse: [20, 250], temp: [30, 45], rr: [4, 80],
  spo2: [50, 100], weightKg: [0.3, 400], heightCm: [30, 250], glucose: [10, 1000], pain: [0, 10]
};
const LABELS = {
  bpSys: 'الضغط الانقباضي', bpDia: 'الضغط الانبساطي', pulse: 'النبض', temp: 'الحرارة', rr: 'معدل التنفس',
  spo2: 'تشبع الأكسجين', weightKg: 'الوزن', heightCm: 'الطول', glucose: 'السكر', pain: 'درجة الألم'
};

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'العلامات الحيوية تحتاج قاعدة بيانات', 503);
}

/** Keep only known keys with numbers in range; at least one reading, and both blood pressure parts together. */
function cleanVitals(input) {
  const out = {};
  const bad = [];
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const raw = input?.[key];
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(String(raw).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
    if (!Number.isFinite(n) || n < min || n > max) { bad.push(key); continue; }
    out[key] = Math.round(n * 10) / 10;
  }
  if (bad.length) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, `قيمة غير منطقية: ${bad.map((k) => LABELS[k]).join('، ')}`, 400, { fields: bad });
  }
  if ((out.bpSys === undefined) !== (out.bpDia === undefined)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أدخل الضغط الانقباضي والانبساطي معاً', 400, { fields: ['bpSys', 'bpDia'] });
  }
  if (out.bpSys !== undefined && out.bpSys <= out.bpDia) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الضغط الانقباضي يجب أن يكون أعلى من الانبساطي', 400, { fields: ['bpSys', 'bpDia'] });
  }
  if (!Object.keys(out).length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أدخل قراءة واحدة على الأقل', 400);
  if (out.weightKg && out.heightCm) out.bmi = Math.round((out.weightKg / ((out.heightCm / 100) ** 2)) * 10) / 10;
  return out;
}

/** Nursing notes and ER triage store free keys ("bp": "120/80", "hr": 80); read them into the same shape. */
function normalizeLegacy(v) {
  if (!v || typeof v !== 'object') return {};
  const out = {};
  const num = (x) => (x === undefined || x === null || x === '' ? undefined : Number(x));
  const bp = String(v.bp ?? v.BP ?? '').match(/^(\d{2,3})\s*\/\s*(\d{2,3})$/);
  if (bp) { out.bpSys = Number(bp[1]); out.bpDia = Number(bp[2]); }
  const map = { pulse: v.pulse ?? v.hr, temp: v.temp, rr: v.rr, spo2: v.spo2, weightKg: v.weightKg ?? v.weight, heightCm: v.heightCm ?? v.height, glucose: v.glucose, pain: v.pain };
  for (const [k, x] of Object.entries(map)) { const n = num(x); if (Number.isFinite(n)) out[k] = n; }
  return out;
}

async function recordVitals(visitId, data, user, { ensureClinicalAccess }) {
  requireDb();
  const vitals = cleanVitals(data || {});
  const note = data?.note ? String(data.note).trim().slice(0, 500) : null;
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT id, patient_id, branch_id FROM visits WHERE id = $1', [visitId]);
    const visit = rows[0];
    if (!visit || visit.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
    await ensureClinicalAccess(client, visit.patient_id, user);
    const source = (user?.roles || []).includes('nurse') && !(user?.roles || []).includes('doctor') ? 'nursing' : 'clinic';
    const ins = await client.query(
      `INSERT INTO patient_vitals (patient_id, visit_id, source, vitals, note, recorded_by, branch_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, recorded_at`,
      [visit.patient_id, visit.id, source, JSON.stringify(vitals), note, userId(user), visit.branch_id]);
    await audit.record(client, { user, action: 'emr.vitals.record', entity: 'patient_vitals', entityId: ins.rows[0].id,
      after: { visitId: visit.id, patientId: visit.patient_id, keys: Object.keys(vitals) } });
    return { id: ins.rows[0].id, visitId: visit.id, patientId: visit.patient_id, source, values: vitals, note,
      recordedAt: ins.rows[0].recorded_at, recordedBy: user?.fullName || user?.username || null };
  }, user);
}

/** Newest first, from clinic/nursing vitals, inpatient nursing notes and ER triage. */
async function listVitals(patientId, user, { ensureClinicalAccess, limit = 60 } = {}) {
  requireDb();
  const max = Math.min(Math.max(Number(limit) || 60, 1), 200);
  return withUserContext(user, async (client) => {
    const p = await client.query('SELECT id, branch_id FROM patients WHERE id = $1', [patientId]);
    if (!p.rows[0] || p.rows[0].branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    await ensureClinicalAccess(client, patientId, user);
    // one connection: run the reads one after another
    const own = await client.query(`SELECT v.id, v.visit_id, v.source, v.vitals, v.note, v.recorded_at, u.full_name AS by_name
                      FROM patient_vitals v LEFT JOIN users u ON u.id = v.recorded_by
                     WHERE v.patient_id = $1 ORDER BY v.recorded_at DESC LIMIT $2`, [patientId, max]);
    const nursing = await client.query(`SELECT n.id, n.vitals, n.created_at FROM nursing_notes n
                     WHERE n.patient_id = $1 AND n.vitals IS NOT NULL AND n.vitals <> '{}'::jsonb
                     ORDER BY n.created_at DESC LIMIT $2`, [patientId, max]);
    const er = await client.query(`SELECT t.id, t.vitals, t.created_at FROM er_tickets t
                     WHERE t.patient_id = $1 AND t.vitals IS NOT NULL AND t.vitals <> '{}'::jsonb
                     ORDER BY t.created_at DESC LIMIT $2`, [patientId, max]);
    const rows = [
      ...own.rows.map((r) => ({ id: `v${r.id}`, source: r.source, visitId: r.visit_id, values: r.vitals, note: r.note, at: r.recorded_at, by: r.by_name })),
      ...nursing.rows.map((r) => ({ id: `n${r.id}`, source: 'nursing', values: normalizeLegacy(r.vitals), at: r.created_at })),
      ...er.rows.map((r) => ({ id: `e${r.id}`, source: 'er', values: normalizeLegacy(r.vitals), at: r.created_at }))
    ].filter((r) => r.values && Object.keys(r.values).length);
    rows.sort((a, b) => new Date(b.at) - new Date(a.at));
    return rows.slice(0, max);
  });
}

module.exports = { recordVitals, listVitals, cleanVitals, normalizeLegacy, RANGES };
