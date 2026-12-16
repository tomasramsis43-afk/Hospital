/**
 * Electronic prescriptions, medication safety checks and the bedside medication administration record (MAR).
 *
 * Safety checks run on the server for every new prescription, against the patient's recorded allergies, the other
 * drugs on the prescription and the patient's current medicines (other prescriptions still within their duration):
 *   allergy      a drug, its components or its class is excluded by an allergy term
 *   interaction  a pair of drugs or classes listed in drug_interactions
 *   duplicate    the same drug or the same class twice
 *   dose         one dose or the daily total above drug_dose_limits
 * A prescription with a contraindicated or major alert is refused unless the prescriber gives a reason to override;
 * the alerts and the reason are kept with the prescription and in the audit log.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');

const branchOf = (user) => user?.branchId || 1;
const isSuperAdmin = (user) => (user?.roles || []).includes('super_admin');
const notFound = (msg) => new AppError(ErrorCodes.NOT_FOUND, msg, 404);

/**
 * The patient must belong to the user's branch (super_admin sees every branch). A visit or admission sent with
 * the prescription must be the same patient's, so a prescription can never be filed under someone else's encounter.
 */
async function assertPatientInBranch(client, patientId, user, { visitId, admissionId } = {}) {
  const { rows: [p] } = await client.query(
    'SELECT id FROM patients WHERE id = $1 AND is_active AND ($2::boolean OR branch_id = $3)',
    [patientId, isSuperAdmin(user), branchOf(user)]);
  if (!p) throw notFound('المريض غير موجود');
  if (visitId) {
    const { rows: [v] } = await client.query('SELECT id FROM visits WHERE id = $1 AND patient_id = $2', [Number(visitId), patientId]);
    if (!v) throw bad('الزيارة لا تخص هذا المريض', ['visitId']);
  }
  if (admissionId) {
    const { rows: [a] } = await client.query('SELECT id FROM admissions WHERE id = $1 AND patient_id = $2', [Number(admissionId), patientId]);
    if (!a) throw bad('الإقامة لا تخص هذا المريض', ['admissionId']);
  }
}
const bad = (msg, fields) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400, fields ? { fields } : undefined);
const conflict = (msg, details) => new AppError(ErrorCodes.CONFLICT, msg, 409, details);
const requireDb = () => { if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الوصفات تحتاج قاعدة بيانات', 503); };

const RANK = { contraindicated: 4, major: 3, moderate: 2, minor: 1 };
const BLOCKING = new Set(['contraindicated', 'major']);
const ROUTES = ['oral', 'iv', 'im', 'sc', 'topical', 'inhaled', 'rectal', 'sublingual', 'ophthalmic', 'otic', 'nasal', 'other'];
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const num = (v) => (v === '' || v == null ? null : Number(v));

/** Every name a drug answers to: its generic, its brand, the parts of a combination, and its classes. */
function namesOf(item, classMap) {
  const base = [norm(item.genericName), norm(item.drugName)].filter(Boolean);
  const parts = new Set(base);
  for (const b of base) for (const p of b.split(/\s*[/+]\s*/)) if (p) parts.add(p);
  for (const p of [...parts]) for (const c of classMap.get(p) || []) parts.add(c);
  return parts;
}

async function loadCurrentMedicines(client, patientId, excludeId) {
  const { rows } = await client.query(
    `SELECT i.drug_name, i.generic_name, p.rx_number
       FROM prescription_items i JOIN prescriptions p ON p.id = i.prescription_id
      WHERE p.patient_id = $1 AND p.status IN ('active', 'partially_dispensed', 'dispensed')
        AND ($2::bigint IS NULL OR p.id <> $2)
        AND p.created_at + make_interval(days => COALESCE(i.duration_days, 30)) >= NOW()`, [patientId, excludeId || null]);
  return rows.map((r) => ({ drugName: r.drug_name, genericName: r.generic_name, current: true, rxNumber: r.rx_number }));
}

/**
 * Medicines the patient reports taking (free text on the patient file, e.g. "Metformin 1000 mg twice daily"),
 * checked like current prescriptions. The drug name is the leading Latin words, before any dose.
 */
function reportedMedicines(list) {
  const out = [];
  for (const text of list || []) {
    const name = String(text || '').match(/^\s*([A-Za-z][A-Za-z\- ]*[A-Za-z])/)?.[1]?.trim();
    if (name) out.push({ drugName: name, genericName: name, current: true, rxNumber: 'أدوية يتناولها المريض' });
  }
  return out;
}

/**
 * Returns the alerts for a list of items for one patient. Items: { drugName, genericName, strengthMg, timesPerDay }.
 */
async function evaluate(client, patientId, items, { excludeId } = {}) {
  const p = await client.query('SELECT allergies, current_medications FROM patients WHERE id = $1', [patientId]);
  if (!p.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  const allergies = (p.rows[0].allergies || []).map(norm).filter(Boolean);
  const current = [...await loadCurrentMedicines(client, patientId, excludeId), ...reportedMedicines(p.rows[0].current_medications)];
  const all = [...items.map((it, index) => ({ ...it, index })), ...current];

  const tokens = new Set();
  for (const it of all) for (const n of namesOf(it, new Map())) tokens.add(n);
  const cls = await client.query('SELECT class_name, generic_name FROM drug_class_members WHERE LOWER(generic_name) = ANY($1::text[])', [[...tokens]]);
  const classMap = new Map();
  for (const r of cls.rows) {
    const g = norm(r.generic_name);
    if (!classMap.has(g)) classMap.set(g, []);
    classMap.get(g).push(norm(r.class_name));
  }
  const names = all.map((it) => namesOf(it, classMap));
  const label = (it) => it.drugName + (it.current ? ` (${it.rxNumber || 'دواء حالي'})` : '');
  const alerts = [];

  // Allergies: an allergy term excludes classes or names listed for it, and always the term itself.
  if (allergies.length) {
    const groups = await client.query('SELECT term, excludes, severity FROM allergy_groups WHERE LOWER(term) = ANY($1::text[])', [allergies]);
    const excludes = new Map(allergies.map((a) => [a, 'contraindicated']));
    for (const g of groups.rows) {
      const key = norm(g.excludes);
      if (!excludes.has(key) || RANK[g.severity] > RANK[excludes.get(key)]) excludes.set(key, g.severity);
    }
    items.forEach((it, i) => {
      let hit = null;
      for (const [term, severity] of excludes) {
        const text = `${norm(it.drugName)} ${norm(it.genericName)}`;
        if (names[i].has(term) || (term.length >= 4 && text.includes(term))) {
          if (!hit || RANK[severity] > RANK[hit.severity]) hit = { term, severity };
        }
      }
      if (hit) {
        alerts.push({
          kind: 'allergy', severity: hit.severity, drugs: [it.drugName],
          message: hit.severity === 'contraindicated'
            ? `${it.drugName}: المريض لديه حساسية مسجلة (${(p.rows[0].allergies || []).join('، ')})`
            : `${it.drugName}: احتمال حساسية متبادلة مع حساسية مسجلة (${(p.rows[0].allergies || []).join('، ')})`
        });
      }
    });
  }

  // Interactions between every new drug and every other drug, new or current.
  const allNames = new Set(names.flatMap((s) => [...s]));
  const ix = await client.query(
    `SELECT drug_a, drug_b, severity, description FROM drug_interactions
      WHERE active = true AND LOWER(drug_a) = ANY($1::text[]) AND LOWER(drug_b) = ANY($1::text[])`, [[...allNames]]);
  const seenPairs = new Set();
  for (const r of ix.rows) {
    const a = norm(r.drug_a);
    const b = norm(r.drug_b);
    for (let i = 0; i < items.length; i++) {
      for (let j = 0; j < all.length; j++) {
        if (i === j || (j < items.length && j < i)) continue;
        if (!((names[i].has(a) && names[j].has(b)) || (names[i].has(b) && names[j].has(a)))) continue;
        const key = [i, j].sort().join('-') + r.description;
        if (seenPairs.has(key)) continue;
        seenPairs.add(key);
        alerts.push({ kind: 'interaction', severity: r.severity, drugs: [items[i].drugName, label(all[j])], message: `${items[i].drugName} + ${label(all[j])}: ${r.description}` });
      }
    }
  }

  // Duplicate therapy: the same generic, or the same class, twice. One alert per new drug, naming every match.
  for (let i = 0; i < items.length; i++) {
    const same = [];
    const sameClass = new Map();
    for (let j = 0; j < all.length; j++) {
      if (i === j || (j < items.length && j < i)) continue;
      const gi = norm(items[i].genericName || items[i].drugName);
      const gj = norm(all[j].genericName || all[j].drugName);
      const cls = (classMap.get(gi) || []).find((c) => (classMap.get(gj) || []).includes(c));
      if (gi && gi === gj) same.push(label(all[j]));
      else if (cls) { if (!sameClass.has(cls)) sameClass.set(cls, []); sameClass.get(cls).push(label(all[j])); }
    }
    if (same.length) {
      alerts.push({ kind: 'duplicate', severity: 'major', drugs: [items[i].drugName, ...same], message: `تكرار نفس الدواء: ${items[i].drugName} و${same.join('، ')}` });
    }
    for (const [cls, list] of sameClass) {
      alerts.push({ kind: 'duplicate', severity: 'moderate', drugs: [items[i].drugName, ...list], message: `دواءان من نفس المجموعة (${cls}): ${items[i].drugName} و${list.join('، ')}` });
    }
  }

  // Dose limits for adults.
  const generics = items.map((it) => norm(it.genericName || it.drugName));
  const lim = await client.query('SELECT generic_name, max_single_mg, max_daily_mg FROM drug_dose_limits WHERE LOWER(generic_name) = ANY($1::text[])', [generics]);
  const limits = new Map(lim.rows.map((r) => [norm(r.generic_name), r]));
  items.forEach((it, i) => {
    const l = limits.get(generics[i]);
    const single = num(it.strengthMg);
    if (!l || !single) return;
    const daily = single * (num(it.timesPerDay) || 1);
    if (l.max_single_mg != null && single > Number(l.max_single_mg)) {
      alerts.push({ kind: 'dose', severity: 'major', drugs: [it.drugName], message: `${it.drugName}: الجرعة ${single} مجم أعلى من الحد الأقصى للجرعة الواحدة (${Number(l.max_single_mg)} مجم)` });
    } else if (l.max_daily_mg != null && daily > Number(l.max_daily_mg)) {
      alerts.push({ kind: 'dose', severity: 'major', drugs: [it.drugName], message: `${it.drugName}: الجرعة اليومية ${daily} مجم أعلى من الحد الأقصى (${Number(l.max_daily_mg)} مجم)` });
    }
  });

  // A drug the system cannot identify is checked only by its typed name: say so instead of implying it is safe.
  items.forEach((it, i) => {
    const known = it.genericName || [...names[i]].some((n) => classMap.has(n) || limits.has(n));
    if (!known) alerts.push({ kind: 'unverified', severity: 'moderate', drugs: [it.drugName], message: `${it.drugName}: الاسم العلمي غير محدد؛ فحص الحساسية والتداخلات محدود` });
  });

  return alerts.sort((x, y) => RANK[y.severity] - RANK[x.severity]);
}

function cleanItems(items) {
  if (!Array.isArray(items) || !items.length) throw bad('أضف دواءً واحدًا على الأقل', ['items']);
  if (items.length > 20) throw bad('الحد الأقصى 20 دواءً في الوصفة', ['items']);
  return items.map((it, i) => {
    const drugName = String(it.drugName || '').trim();
    if (!drugName) throw bad(`اسم الدواء مطلوب في السطر ${i + 1}`, ['items']);
    const route = it.route || 'oral';
    if (!ROUTES.includes(route)) throw bad('طريقة الإعطاء غير معروفة', ['route']);
    const strengthMg = num(it.strengthMg);
    const timesPerDay = num(it.timesPerDay);
    const durationDays = num(it.durationDays);
    const quantity = num(it.quantity) ?? 1;
    if (strengthMg != null && !(strengthMg > 0 && strengthMg < 100000)) throw bad('الجرعة بالمجم غير صحيحة', ['strengthMg']);
    if (timesPerDay != null && !(timesPerDay > 0 && timesPerDay <= 24)) throw bad('عدد المرات في اليوم غير صحيح', ['timesPerDay']);
    if (durationDays != null && !(Number.isInteger(durationDays) && durationDays >= 1 && durationDays <= 365)) throw bad('مدة العلاج غير صحيحة', ['durationDays']);
    if (!(quantity > 0 && quantity <= 10000)) throw bad('الكمية غير صحيحة', ['quantity']);
    return {
      itemId: it.itemId ? Number(it.itemId) : null,
      drugName: drugName.slice(0, 200),
      genericName: it.genericName ? String(it.genericName).trim().slice(0, 200) : null,
      strengthMg, timesPerDay, durationDays, quantity, route,
      doseText: it.doseText ? String(it.doseText).trim().slice(0, 80) : null,
      instructions: it.instructions ? String(it.instructions).trim().slice(0, 300) : null
    };
  });
}

/**
 * Fills the generic name from the pharmacy catalog: by id when the prescriber picked a stocked drug, otherwise by the
 * typed name, so a brand typed by hand ("Augmentin 1g") is still checked as amoxicillin/clavulanate.
 */
async function enrich(client, items) {
  const ids = items.map((i) => i.itemId).filter(Boolean);
  const typed = items.filter((i) => !i.itemId && !i.genericName).map((i) => i.drugName.toLowerCase());
  if (!ids.length && !typed.length) return items;
  const { rows } = await client.query(
    `SELECT id, name, generic_name FROM inventory_items
      WHERE category = 'drug' AND (id = ANY($1::int[]) OR (LOWER(name) = ANY($2::text[]) AND COALESCE(generic_name, '') <> ''))`, [ids, typed]);
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const byName = new Map(rows.filter((r) => r.generic_name).map((r) => [r.name.toLowerCase(), r]));
  return items.map((i) => {
    if (i.itemId) {
      const row = byId.get(i.itemId);
      if (!row) throw bad('الدواء المختار غير موجود في دليل الصيدلية', ['itemId']);
      return { ...i, genericName: i.genericName || row.generic_name || null };
    }
    const row = !i.genericName && byName.get(i.drugName.toLowerCase());
    return row ? { ...i, genericName: row.generic_name } : i;
  });
}

async function check({ patientId, items }, user) {
  requireDb();
  const clean = cleanItems(items);
  return withUserContext(user, async (client) => {
    await assertPatientInBranch(client, Number(patientId), user);
    return evaluate(client, Number(patientId), await enrich(client, clean));
  });
}

const SELECT = `
  SELECT p.*, pt.full_name AS patient_name, pt.mrn, pt.allergies, u.full_name AS prescriber_name,
         COALESCE((SELECT json_agg(json_build_object(
           'id', i.id, 'itemId', i.item_id, 'drugName', i.drug_name, 'genericName', i.generic_name, 'strengthMg', i.strength_mg,
           'doseText', i.dose_text, 'route', i.route, 'timesPerDay', i.times_per_day, 'durationDays', i.duration_days,
           'quantity', i.quantity, 'dispensedQuantity', i.dispensed_quantity, 'instructions', i.instructions) ORDER BY i.id)
           FROM prescription_items i WHERE i.prescription_id = p.id), '[]') AS items
    FROM prescriptions p
    JOIN patients pt ON pt.id = p.patient_id
    LEFT JOIN users u ON u.id = p.prescriber_id`;

function mapRx(r) {
  return {
    id: r.id, rxNumber: r.rx_number, patientId: r.patient_id, patientName: r.patient_name, mrn: r.mrn,
    allergies: r.allergies || [], visitId: r.visit_id, admissionId: r.admission_id,
    prescriberId: r.prescriber_id, prescriberName: r.prescriber_name, status: r.status, notes: r.notes,
    alerts: r.alerts || [], overrideReason: r.override_reason, createdAt: r.created_at,
    cancelledAt: r.cancelled_at, cancelReason: r.cancel_reason,
    items: (r.items || []).map((i) => ({ ...i, strengthMg: num(i.strengthMg), timesPerDay: num(i.timesPerDay), quantity: Number(i.quantity), dispensedQuantity: Number(i.dispensedQuantity) }))
  };
}

/** One prescription, only if it belongs to the user's branch (super_admin sees every branch). */
async function getRx(client, id, user, { lock = false } = {}) {
  if (lock) {
    const { rows: [own] } = await client.query(
      'SELECT id FROM prescriptions WHERE id = $1 AND ($2::boolean OR branch_id = $3) FOR UPDATE', [id, isSuperAdmin(user), branchOf(user)]);
    if (!own) throw notFound('الوصفة غير موجودة');
  }
  const { rows } = await client.query(`${SELECT} WHERE p.id = $1 AND ($2::boolean OR p.branch_id = $3)`, [id, isSuperAdmin(user), branchOf(user)]);
  if (!rows[0]) throw notFound('الوصفة غير موجودة');
  return mapRx(rows[0]);
}

async function createPrescription(data, user) {
  requireDb();
  const patientId = Number(data.patientId);
  if (!Number.isInteger(patientId) || patientId < 1) throw bad('حدد المريض', ['patientId']);
  const clean = cleanItems(data.items);
  const override = data.overrideReason ? String(data.overrideReason).trim().slice(0, 500) : '';
  const rx = await withTransaction(async (client) => {
    await assertPatientInBranch(client, patientId, user, { visitId: data.visitId, admissionId: data.admissionId });
    const items = await enrich(client, clean);
    const alerts = await evaluate(client, patientId, items);
    const blocking = alerts.filter((a) => BLOCKING.has(a.severity));
    if (blocking.length && override.length < 5) {
      throw conflict('الوصفة بها تنبيهات أمان خطيرة؛ راجعها أو اكتب سبب التجاوز', { alerts, requiresOverride: true });
    }
    const { rows } = await client.query(
      `INSERT INTO prescriptions (patient_id, visit_id, admission_id, prescriber_id, notes, alerts, override_reason, branch_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, created_at`,
      [patientId, data.visitId || null, data.admissionId || null, user.id, data.notes ? String(data.notes).slice(0, 1000) : null,
        JSON.stringify(alerts), blocking.length ? override : null, branchOf(user)]);
    const id = rows[0].id;
    const day = new Date(rows[0].created_at).toISOString().slice(0, 10).replace(/-/g, '');
    await client.query('UPDATE prescriptions SET rx_number = $2 WHERE id = $1', [id, `RX-${day}-${id}`]);
    for (const it of items) {
      await client.query(
        `INSERT INTO prescription_items (prescription_id, item_id, drug_name, generic_name, strength_mg, dose_text, route, times_per_day, duration_days, quantity, instructions, branch_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [id, it.itemId, it.drugName, it.genericName, it.strengthMg, it.doseText, it.route, it.timesPerDay, it.durationDays, it.quantity, it.instructions, branchOf(user)]);
    }
    await audit.record(client, { user, action: blocking.length ? 'rx.create_override' : 'rx.create', entity: 'prescription', entityId: id,
      after: { patientId, items: items.map((i) => i.drugName), alerts: alerts.map((a) => `${a.severity}:${a.kind}`), override: blocking.length ? override : undefined } });
    await outbox.enqueue(client, 'prescription.created', { prescriptionId: id, patientId, branchId: branchOf(user) });
    return getRx(client, id, user);
  }, user);
  outbox.notify();
  return rx;
}

async function listPrescriptions({ patientId, status, admissionId, limit } = {}, user) {
  requireDb();
  const params = [branchOf(user)];
  const where = ['p.branch_id = $1'];
  if (patientId) { params.push(Number(patientId)); where.push(`p.patient_id = $${params.length}`); }
  if (admissionId) { params.push(Number(admissionId)); where.push(`p.admission_id = $${params.length}`); }
  if (status === 'open') where.push("p.status IN ('active', 'partially_dispensed')");
  else if (status) { params.push(String(status)); where.push(`p.status = $${params.length}`); }
  params.push(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200));
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC LIMIT $${params.length}`, params);
    return rows.map(mapRx);
  });
}

async function getPrescription(id, user) {
  requireDb();
  return withUserContext(user, (client) => getRx(client, Number(id), user));
}

async function cancelPrescription(id, reason, user) {
  requireDb();
  const text = String(reason || '').trim();
  if (text.length < 3) throw bad('اكتب سبب الإلغاء', ['reason']);
  const rx = await withTransaction(async (client) => {
    const cur = await getRx(client, Number(id), user, { lock: true });
    if (!['active'].includes(cur.status)) throw conflict('لا يمكن إلغاء وصفة صُرف منها دواء أو أُغلقت');
    await client.query(`UPDATE prescriptions SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $2, cancel_reason = $3 WHERE id = $1`, [cur.id, user.id, text.slice(0, 300)]);
    await audit.record(client, { user, action: 'rx.cancel', entity: 'prescription', entityId: cur.id, after: { reason: text } });
    await outbox.enqueue(client, 'prescription.cancelled', { prescriptionId: cur.id, branchId: branchOf(user) });
    return getRx(client, cur.id, user);
  }, user);
  outbox.notify();
  return rx;
}

/** The pharmacist records what was handed over (after the sale at the pharmacy till, whose id is kept). */
async function dispense(id, data, user) {
  requireDb();
  const lines = Array.isArray(data?.items) ? data.items : [];
  if (!lines.length) throw bad('حدد الأدوية المصروفة', ['items']);
  const rx = await withTransaction(async (client) => {
    const cur = await getRx(client, Number(id), user, { lock: true });
    if (!['active', 'partially_dispensed'].includes(cur.status)) throw conflict('الوصفة ليست مفتوحة للصرف');
    // The sale this dispense is recorded against must be a live sale of this branch, for this patient
    // (when the sale names one), and must hold each drug handed over in at least that quantity.
    let soldByItem = null;
    if (data.saleId) {
      const { rows: [sale] } = await client.query(
        'SELECT id, patient_id, status FROM pharmacy_sales WHERE id = $1 AND branch_id = $2', [Number(data.saleId), branchOf(user)]);
      if (!sale) throw bad('فاتورة الصيدلية غير موجودة', ['saleId']);
      if (sale.status !== 'completed') throw conflict('فاتورة الصيدلية ملغاة');
      if (sale.patient_id != null && Number(sale.patient_id) !== Number(cur.patientId)) throw conflict('فاتورة الصيدلية لمريض آخر');
      const { rows: sold } = await client.query(
        'SELECT item_id, SUM(quantity)::numeric AS q FROM pharmacy_sale_items WHERE sale_id = $1 GROUP BY item_id', [sale.id]);
      soldByItem = new Map(sold.map((r) => [Number(r.item_id), Number(r.q)]));
    }
    const done = [];
    const perSaleItem = new Map();
    for (const line of lines) {
      const item = cur.items.find((i) => Number(i.id) === Number(line.prescriptionItemId));
      const qty = Number(line.quantity);
      if (!item) throw bad('دواء غير موجود في الوصفة', ['items']);
      if (!(qty > 0)) throw bad('الكمية المصروفة غير صحيحة', ['quantity']);
      if (soldByItem && item.itemId) {
        const want = (perSaleItem.get(Number(item.itemId)) || 0) + qty;
        if (want > (soldByItem.get(Number(item.itemId)) || 0)) throw conflict(`${item.drugName}: غير موجود في فاتورة الصيدلية بهذه الكمية`);
        perSaleItem.set(Number(item.itemId), want);
      }
      // Guarded in SQL, so the same line twice in one request (or two pharmacists at once) cannot pass the prescribed quantity.
      const upd = await client.query(
        'UPDATE prescription_items SET dispensed_quantity = dispensed_quantity + $2 WHERE id = $1 AND dispensed_quantity + $2 <= quantity',
        [item.id, qty]);
      if (!upd.rowCount) throw conflict(`${item.drugName}: الكمية أكبر من المتبقي في الوصفة`);
      done.push({ prescriptionItemId: item.id, drugName: item.drugName, quantity: qty });
    }
    const { rows } = await client.query(
      `SELECT BOOL_AND(dispensed_quantity >= quantity) AS full FROM prescription_items WHERE prescription_id = $1`, [cur.id]);
    const status = rows[0].full ? 'dispensed' : 'partially_dispensed';
    await client.query('UPDATE prescriptions SET status = $2 WHERE id = $1', [cur.id, status]);
    await client.query('INSERT INTO prescription_dispenses (prescription_id, sale_id, items, dispensed_by, branch_id) VALUES ($1, $2, $3, $4, $5)',
      [cur.id, data.saleId || null, JSON.stringify(done), user.id, branchOf(user)]);
    await audit.record(client, { user, action: 'rx.dispense', entity: 'prescription', entityId: cur.id, after: { items: done, saleId: data.saleId || null, status } });
    await outbox.enqueue(client, 'prescription.dispensed', { prescriptionId: cur.id, branchId: branchOf(user) });
    return getRx(client, cur.id, user);
  }, user);
  outbox.notify();
  return rx;
}

/**
 * A voided pharmacy sale gives back what was dispensed against it: the prescription lines are open again for
 * those quantities, and the prescription returns to partly dispensed (or active). Called in the void's transaction.
 */
async function reverseDispensesForSale(client, saleId, user) {
  const { rows } = await client.query(
    'SELECT id, prescription_id, items FROM prescription_dispenses WHERE sale_id = $1 AND reversed_at IS NULL FOR UPDATE', [saleId]);
  for (const d of rows) {
    for (const it of Array.isArray(d.items) ? d.items : []) {
      await client.query(
        'UPDATE prescription_items SET dispensed_quantity = GREATEST(0, dispensed_quantity - $2) WHERE id = $1 AND prescription_id = $3',
        [Number(it.prescriptionItemId), Number(it.quantity) || 0, d.prescription_id]);
    }
    await client.query(
      `UPDATE prescriptions p SET status = CASE
              WHEN (SELECT COALESCE(SUM(dispensed_quantity), 0) FROM prescription_items WHERE prescription_id = p.id) > 0
              THEN 'partially_dispensed' ELSE 'active' END
        WHERE p.id = $1 AND p.status IN ('dispensed', 'partially_dispensed')`, [d.prescription_id]);
    await client.query('UPDATE prescription_dispenses SET reversed_at = NOW() WHERE id = $1', [d.id]);
    await audit.record(client, { user, action: 'rx.dispense_reverse', entity: 'prescription', entityId: d.prescription_id,
      after: { saleId, dispenseId: d.id, items: d.items } });
  }
  return rows.length;
}

/**
 * Bedside administration. Scanning the wristband (MRN) and the drug barcode is checked against the prescription:
 * a mismatch is refused outright; giving a dose without both scans needs a note saying why.
 */
async function administer(data, user) {
  requireDb();
  const status = data.status || 'given';
  if (!['given', 'held', 'refused'].includes(status)) throw bad('حالة الإعطاء غير صحيحة', ['status']);
  const patientCode = data.patientBarcode ? String(data.patientBarcode).trim() : '';
  const drugCode = data.drugBarcode ? String(data.drugBarcode).trim() : '';
  const note = data.note ? String(data.note).trim().slice(0, 300) : '';
  // A wrong-wristband scan is kept in the audit log even though the dose is refused.
  const rec = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT i.id, i.drug_name, i.item_id, p.id AS rx_id, p.status, p.patient_id, p.admission_id, pt.mrn, inv.barcode
         FROM prescription_items i JOIN prescriptions p ON p.id = i.prescription_id
         JOIN patients pt ON pt.id = p.patient_id
         LEFT JOIN inventory_items inv ON inv.id = i.item_id
        WHERE i.id = $1 AND ($2::boolean OR p.branch_id = $3)
        FOR UPDATE OF p`, [Number(data.prescriptionItemId), isSuperAdmin(user), branchOf(user)]);
    const it = rows[0];
    if (!it) throw new AppError(ErrorCodes.NOT_FOUND, 'الدواء غير موجود', 404);
    if (it.status === 'cancelled' || it.status === 'completed') throw conflict('الوصفة ملغاة أو منتهية');
    if (patientCode && patientCode !== String(it.mrn) && patientCode !== String(it.patient_id)) {
      const err = conflict('سوار المريض لا يطابق صاحب الوصفة. توقف وتحقق من هوية المريض');
      err.wrongPatient = { itemId: it.id, scanned: patientCode };
      throw err;
    }
    if (drugCode && (!it.barcode || drugCode !== String(it.barcode))) {
      throw conflict(`الدواء الممسوح لا يطابق ${it.drug_name}. توقف وتحقق من الدواء`);
    }
    if (status === 'given' && !(patientCode && drugCode) && note.length < 3) {
      throw bad('امسح سوار المريض وباركود الدواء، أو اكتب سبب الإعطاء بدون مسح', ['note']);
    }
    if (status !== 'given' && note.length < 3) throw bad('اكتب سبب تأجيل الجرعة أو رفض المريض', ['note']);
    const ins = await client.query(
      `INSERT INTO medication_administrations (prescription_item_id, patient_id, admission_id, status, dose_text, note, patient_scanned, drug_scanned, given_by, branch_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [it.id, it.patient_id, it.admission_id, status, data.doseText ? String(data.doseText).slice(0, 80) : null, note || null,
        Boolean(patientCode), Boolean(drugCode), user.id, branchOf(user)]);
    await audit.record(client, { user, action: `mar.${status}`, entity: 'prescription_item', entityId: it.id,
      after: { patientId: it.patient_id, scanned: { patient: Boolean(patientCode), drug: Boolean(drugCode) } } });
    const r = ins.rows[0];
    return { id: r.id, prescriptionItemId: r.prescription_item_id, status: r.status, givenAt: r.given_at, patientScanned: r.patient_scanned, drugScanned: r.drug_scanned, note: r.note };
  }, user).catch(async (err) => {
    if (err.wrongPatient) {
      await withTransaction((client) => audit.record(client, { user, action: 'mar.wrong_patient', entity: 'prescription_item',
        entityId: err.wrongPatient.itemId, after: { scanned: err.wrongPatient.scanned } }), user).catch(() => {});
    }
    throw err;
  });
  return rec;
}

/** The medication chart of an admission (or of a patient): open prescriptions with each drug's administrations today. */
async function marChart({ admissionId, patientId }, user) {
  requireDb();
  if (!admissionId && !patientId) throw bad('حدد الإقامة أو المريض', ['admissionId']);
  return withUserContext(user, async (client) => {
    const params = [isSuperAdmin(user), branchOf(user)];
    let where = '($1::boolean OR p.branch_id = $2)';
    if (admissionId) { params.push(Number(admissionId)); where += ` AND p.admission_id = $3`; }
    else { params.push(Number(patientId)); where += ` AND p.patient_id = $3`; }
    const { rows } = await client.query(`${SELECT} WHERE ${where} AND p.status NOT IN ('cancelled', 'completed') ORDER BY p.created_at DESC LIMIT 50`, params);
    const list = rows.map(mapRx);
    const ids = list.flatMap((rx) => rx.items.map((i) => i.id));
    const given = ids.length ? (await client.query(
      `SELECT m.*, u.full_name AS given_by_name FROM medication_administrations m LEFT JOIN users u ON u.id = m.given_by
        WHERE m.prescription_item_id = ANY($1::bigint[]) AND m.given_at > NOW() - INTERVAL '36 hours' ORDER BY m.given_at DESC`, [ids])).rows : [];
    for (const rx of list) {
      for (const i of rx.items) {
        i.administrations = given.filter((g) => Number(g.prescription_item_id) === Number(i.id)).map((g) => ({
          id: g.id, status: g.status, givenAt: g.given_at, givenBy: g.given_by_name, note: g.note, patientScanned: g.patient_scanned, drugScanned: g.drug_scanned
        }));
      }
    }
    return list;
  });
}

/** Drug lookup for prescribers: names from the pharmacy catalog and whether they are in stock, no costs or lots. */
async function formulary(q, user) {
  requireDb();
  const term = String(q || '').trim();
  if (term.length < 2) return [];
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT id, name, generic_name, unit, quantity > 0 AS in_stock FROM inventory_items
        WHERE branch_id = $1 AND category = 'drug' AND is_active = true
          AND (name ILIKE $2 OR COALESCE(generic_name, '') ILIKE $2)
        ORDER BY (quantity > 0) DESC, name LIMIT 15`, [branchOf(user), `%${term.replace(/[\\%_]/g, (c) => '\\' + c)}%`]);
    return rows.map((r) => ({ itemId: Number(r.id), name: r.name, genericName: r.generic_name, unit: r.unit, inStock: r.in_stock }));
  });
}

module.exports = { reverseDispensesForSale, reportedMedicines, formulary, check, evaluate, createPrescription, listPrescriptions, getPrescription, cancelPrescription, dispense, administer, marChart };
