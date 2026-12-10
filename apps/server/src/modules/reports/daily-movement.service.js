/**
 * Daily cash & credit movement: voucher type > cost centre > department > service.
 * Each payment/refund is split over its invoice lines in whole piasters, so the
 * report total always equals the money actually moved that Cairo day.
 * Credit = contract company share of invoices issued that day.
 * A case is counted once: on the day of its first collection (credit-only: issue day).
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../../core/db/pool');

const DAY = (col) => `(${col} AT TIME ZONE 'Africa/Cairo')::date`;
const CENTERS = {
  clinic: 'عيادات خارجية', dental: 'الأسنان', emergency: 'طوارئ', lab: 'معمل', radiology: 'أشعة', pharmacy: 'صيدلية',
  inpatient: 'القسم الداخلي', room: 'القسم الداخلي', nursing: 'القسم الداخلي', intermediate: 'رعاية متوسطة',
  icu: 'العناية المركزة', nursery: 'الحضانات', dialysis: 'الغسيل الكلوي', procedure: 'إجراءات', other: 'أخرى'
};

// Largest-remainder split: the parts always add up to `total`.
function split(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((w) => (sum ? (total * w) / sum : total / weights.length));
  const parts = raw.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  raw.map((v, i) => [v - parts[i], i]).sort((a, b) => b[0] - a[0])
    .forEach(([, i]) => { if (left > 0) { parts[i] += 1; left -= 1; } });
  return parts;
}

async function dailyMovementReport(date, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التقارير تحتاج قاعدة بيانات', 503);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? date
    : new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  const branchId = user?.branchId || 1;
  const pool = getPool();

  const moves = (await pool.query(
    `SELECT p.invoice_id, p.kind,
            CASE WHEN p.method = 'cash' THEN 'cash' ELSE 'bank' END AS bucket,
            (p.amount * 100)::bigint AS cents,
            p.kind = 'payment' AND NOT EXISTS (
              SELECT 1 FROM payments e WHERE e.invoice_id = p.invoice_id AND e.kind = 'payment'
                 AND ${DAY('e.created_at')} < $2::date) AS first_day
       FROM payments p
      WHERE p.branch_id = $1 AND ${DAY('p.created_at')} = $2::date
     UNION ALL
     SELECT i.id, 'payment', 'credit', (i.company_share * 100)::bigint,
            NOT EXISTS (SELECT 1 FROM payments e WHERE e.invoice_id = i.id AND e.kind = 'payment'
                           AND ${DAY('e.created_at')} <= $2::date)
       FROM invoices i
      WHERE i.branch_id = $1 AND i.status IN ('approved', 'partial', 'paid') AND i.company_share > 0
        AND ${DAY('i.created_at')} = $2::date`, [branchId, day])).rows;

  const ids = [...new Set(moves.map((m) => m.invoice_id))];
  const lines = (await pool.query(
    `SELECT ii.invoice_id, COALESCE(s.category, 'other') AS category,
            COALESCE(ms.name_ar, s.specialty) AS department,
            COALESCE(s.name_ar, ii.description) AS service,
            (ii.amount * ii.quantity * (100 + ii.vat_rate))::float8 AS weight
       FROM invoice_items ii
       LEFT JOIN services s ON s.id = ii.service_id
       LEFT JOIN medical_specialties ms ON ms.code = s.specialty
      WHERE ii.invoice_id = ANY($1::int[]) ORDER BY ii.id`, [ids])).rows;
  const byInvoice = new Map();
  for (const l of lines) byInvoice.set(l.invoice_id, [...(byInvoice.get(l.invoice_id) || []), l]);

  const rows = new Map();
  for (const m of moves) {
    const items = byInvoice.get(m.invoice_id) || [{ category: 'other', service: '-', weight: 1 }];
    const parts = split(Number(m.cents), items.map((i) => i.weight));
    items.forEach((item, index) => {
      const voucher = m.kind === 'refund' ? 'سند صرف (استرداد)' : m.bucket === 'credit' ? 'آجل' : 'سند قبض';
      const clinic = item.category === 'clinic' || (item.category === 'procedure' && item.department);
      const center = clinic ? CENTERS.clinic : CENTERS[item.category] || CENTERS.other;
      const department = clinic ? item.department || '-' : '-';
      const service = clinic || item.category === 'emergency' ? item.service : '-';
      const key = JSON.stringify([voucher, center, department, service]);
      const row = rows.get(key) || { voucher, center, department, service, cases: new Set(), cash: 0, bank: 0, credit: 0 };
      row[m.bucket] += (m.kind === 'refund' ? -1 : 1) * parts[index];
      if (m.first_day) row.cases.add(m.invoice_id);
      rows.set(key, row);
    });
  }

  const list = [...rows.values()].sort((a, b) =>
    ['voucher', 'center', 'department', 'service'].reduce((r, k) => r || a[k].localeCompare(b[k], 'ar'), 0));
  const totals = { cases: 0, cash: 0, bank: 0, credit: 0 };
  const out = list.map((r) => {
    const row = { ...r, cases: r.cases.size };
    for (const k of Object.keys(totals)) totals[k] += row[k];
    for (const k of ['cash', 'bank', 'credit']) row[k] /= 100;
    return row;
  });
  for (const k of ['cash', 'bank', 'credit']) totals[k] /= 100;
  return { date: day, currency: 'EGP', rows: out, totals };
}

module.exports = { dailyMovementReport, split };
