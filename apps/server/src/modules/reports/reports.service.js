/**
 * Reports Service — Phase 2/3 financial and Phase 10 operational reports.
 * All money aggregation happens in PostgreSQL NUMERIC; results are strings.
 * Days are Cairo calendar days, storage stays UTC.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { isDatabaseMock, getPool } = require('../../core/db/pool');
const { INVOICE_DUE_SQL, ISSUED_INVOICE_SQL } = require('../ledger/finance.service');
const { hasPermission } = require('../../../../../packages/shared/roles');

/** Money figures (revenue, amounts owed) are for report:financial; report:operational gets counts only. */
const seesMoney = (user) => hasPermission(user?.roles || [], 'report:financial');

// Revenue as the books and the management dashboard count it (F-RPT-01): invoices whose issue is booked,
// net of their credit notes. Every revenue figure here uses it, so the home page, the reports and the
// management dashboard show the same number. The queries alias invoices as i.
const REVENUE_AMOUNT = '(i.total - i.credited_amount)';

const DAY = (col) => `(${col} AT TIME ZONE 'Africa/Cairo')::date`;

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التقارير تحتاج قاعدة بيانات', 503);
}

const branchOf = (user) => user?.branchId || 1;
const isoDate = (value, fallback) => {
  const s = String(value || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return fallback || new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
};

async function dailyRevenueReport(date, user) {
  requireDb();
  const day = isoDate(date);
  const branchId = branchOf(user);
  const pool = getPool();
  const [invoices, payments, shifts] = await Promise.all([
    pool.query(
      `SELECT COALESCE(SUM(i.subtotal), 0) AS gross,
              COALESCE(SUM(i.discount), 0) AS discounts,
              COALESCE(SUM(i.credited_amount), 0) AS credits,
              COALESCE(SUM(${REVENUE_AMOUNT}), 0) AS net,
              COUNT(*)::int AS invoices,
              COUNT(*) FILTER (WHERE i.discount > 0)::int AS discounted
         FROM invoices i
        WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL} AND ${DAY('i.created_at')} = $2::date`,
      [branchId, day]),
    pool.query(
      `SELECT method, kind, COALESCE(SUM(amount), 0) AS amount, COUNT(*)::int AS n
         FROM payments
        WHERE branch_id = $1 AND ${DAY('created_at')} = $2::date
        GROUP BY method, kind`, [branchId, day]),
    pool.query(
      `SELECT COALESCE(SUM(variance), 0) AS variance, COUNT(*)::int AS closed
         FROM shifts
        WHERE branch_id = $1 AND status = 'closed' AND ${DAY('closed_at')} = $2::date`,
      [branchId, day])
  ]);

  const byMethod = { cash: '0.00', card: '0.00', transfer: '0.00' };
  let collected = 0;
  let refunds = 0;
  let paymentsCount = 0;
  for (const row of payments.rows) {
    const amount = Number(row.amount);
    if (row.kind === 'payment') {
      byMethod[row.method] = (Number(byMethod[row.method]) + amount).toFixed(2);
      collected += amount;
      paymentsCount += row.n;
    } else {
      refunds += amount;
    }
  }

  return {
    date: day,
    currency: 'EGP',
    gross: invoices.rows[0].gross,
    credits: invoices.rows[0].credits,
    discounts: invoices.rows[0].discounts,
    net: invoices.rows[0].net,
    invoicesCount: invoices.rows[0].invoices,
    discountedInvoices: invoices.rows[0].discounted,
    collected: collected.toFixed(2),
    refunds: refunds.toFixed(2),
    paymentsCount,
    byMethod,
    shiftVariance: shifts.rows[0].variance,
    shiftsClosed: shifts.rows[0].closed
  };
}

async function patientFlowReport(fromDate, toDate, user) {
  requireDb();
  const to = isoDate(toDate);
  const from = isoDate(fromDate, to);
  const branchId = branchOf(user);
  const { rows } = await getPool().query(
    `SELECT
       (SELECT COUNT(*)::int FROM patients
         WHERE branch_id = $1 AND ${DAY('created_at')} BETWEEN $2::date AND $3::date) AS new_patients,
       (SELECT COUNT(*)::int FROM visits
         WHERE branch_id = $1 AND ${DAY('opened_at')} BETWEEN $2::date AND $3::date) AS visits,
       (SELECT COUNT(*)::int FROM admissions
         WHERE branch_id = $1 AND ${DAY('admitted_at')} BETWEEN $2::date AND $3::date) AS admissions,
       (SELECT COUNT(*)::int FROM admissions
         WHERE branch_id = $1 AND discharged_at IS NOT NULL
           AND ${DAY('discharged_at')} BETWEEN $2::date AND $3::date) AS discharges`,
    [branchId, from, to]);
  return {
    fromDate: from,
    toDate: to,
    newPatients: rows[0].new_patients,
    visits: rows[0].visits,
    admissions: rows[0].admissions,
    discharges: rows[0].discharges
  };
}

async function occupancyReport(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status = 'occupied')::int AS occupied,
            COUNT(*) FILTER (WHERE status = 'available')::int AS available,
            COUNT(*) FILTER (WHERE status = 'maintenance')::int AS maintenance
       FROM beds WHERE branch_id = $1`, [branchOf(user)]);
  const row = rows[0];
  const rate = row.total ? ((row.occupied / row.total) * 100).toFixed(1) : '0.0';
  return { ...row, occupancyRate: `${rate}%` };
}

async function stockAlertsReport(user) {
  requireDb();
  const branchId = branchOf(user);
  const pool = getPool();
  try {
    const [low, exp] = await Promise.all([
      pool.query(
        `SELECT sku, name, quantity, min_stock AS "minStock"
           FROM inventory_items
          WHERE branch_id = $1 AND is_active = true AND quantity <= min_stock
          ORDER BY quantity ASC LIMIT 50`, [branchId]),
      pool.query(
        `SELECT i.sku, i.name, l.lot_number AS "lotNumber", l.expiry_date AS "expiryDate", l.quantity
           FROM inventory_lots l
           JOIN inventory_items i ON i.id = l.item_id
          WHERE i.branch_id = $1 AND l.quantity > 0
            AND l.expiry_date IS NOT NULL AND l.expiry_date <= CURRENT_DATE + INTERVAL '30 days'
          ORDER BY l.expiry_date ASC LIMIT 50`, [branchId])
    ]);
    return { lowStockItems: low.rows, expiringItems: exp.rows };
  } catch (e) {
    return { lowStockItems: [], expiringItems: [], note: e.message };
  }
}

async function kpis(user) {
  requireDb();
  const branchId = branchOf(user);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  const pool = getPool();
  const [
    newPatients,
    visitsToday,
    activeAdmissions,
    pendingOrders,
    todayRevenue,
    bedStats
  ] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS n FROM patients WHERE branch_id = $1 AND ${DAY('created_at')} = $2::date`, [branchId, today]),
    pool.query(`SELECT COUNT(*)::int AS n FROM visits WHERE branch_id = $1 AND ${DAY('opened_at')} = $2::date`, [branchId, today]),
    pool.query(`SELECT COUNT(*)::int AS n FROM admissions WHERE branch_id = $1 AND discharged_at IS NULL`, [branchId]),
    pool.query(`SELECT COUNT(*)::int AS n FROM clinical_orders WHERE branch_id = $1 AND status IN ('pending','paid','in_progress')`, [branchId]),
    pool.query(`SELECT COALESCE(SUM(${REVENUE_AMOUNT}),0) AS n FROM invoices i WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL} AND ${DAY('i.created_at')} = $2::date`, [branchId, today]),
    pool.query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'occupied')::int AS occupied, COUNT(*) FILTER (WHERE status = 'available')::int AS available FROM beds WHERE branch_id = $1`, [branchId])
  ]);
  const b = bedStats.rows[0];
  const occupancyRate = b.total ? ((b.occupied / b.total) * 100).toFixed(1) : '0.0';
  const [
    erOpen,
    surgeriesToday,
    unpaidInvoices,
    lowStock
  ] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS n FROM er_tickets WHERE branch_id = $1 AND status IN ('waiting','triaged','in_treatment')`, [branchId]).catch(() => ({ rows: [{ n: 0 }] })),
    pool.query(`SELECT COUNT(*)::int AS n FROM surgeries WHERE branch_id = $1 AND ${DAY('scheduled_at')} = $2::date AND status NOT IN ('cancelled')`, [branchId, today]).catch(() => ({ rows: [{ n: 0 }] })),
    // F-RPT-01: the same receivable the books carry in 1300 (issued invoices, patient and company shares,
    // less credit notes). The old query counted unissued 'sent' invoices, a 'pending' status that does not
    // exist, left out insured invoices marked paid, and hid its own errors as zero.
    pool.query(`SELECT COUNT(*) FILTER (WHERE due > 0)::int AS n, COALESCE(SUM(due), 0) AS amount
                  FROM (SELECT ${INVOICE_DUE_SQL} AS due FROM invoices i WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL}) x`, [branchId]),
    pool.query(`SELECT COUNT(*)::int AS n FROM inventory_items WHERE branch_id = $1 AND is_active = true AND quantity <= min_stock`, [branchId]).catch(() => ({ rows: [{ n: 0 }] }))
  ]);

  return {
    date: today,
    currency: 'EGP',
    newPatients: newPatients.rows[0].n,
    visitsToday: visitsToday.rows[0].n,
    activeAdmissions: activeAdmissions.rows[0].n,
    pendingOrders: pendingOrders.rows[0].n,
    todayRevenue: todayRevenue.rows[0].n,
    bedsTotal: b.total,
    bedsOccupied: b.occupied,
    bedsAvailable: b.available,
    occupancyRate,
    erOpen: erOpen.rows[0].n,
    surgeriesToday: surgeriesToday.rows[0].n,
    unpaidInvoices: unpaidInvoices.rows[0].n,
    unpaidAmount: unpaidInvoices.rows[0].amount,
    lowStockItems: lowStock.rows[0].n,
    ...(seesMoney(user) ? {} : { todayRevenue: undefined, unpaidAmount: undefined })
  };
}

const BLOOD_LOW_UNITS = 3;
const OPEN_ER = "('waiting', 'triaged', 'in_treatment')";

/**
 * Dashboard periods, all in Cairo local time. Each one is compared with the window `span` days
 * earlier, cut at the same time of day so a half-finished day is never set against a full one:
 * today against the same weekday last week, the last 7 days against the 7 before, the last 30
 * against the 30 before. `offset` is how many days before today the window starts.
 */
const PERIODS = {
  day: { unit: '1 hour', buckets: 24, offset: 0, span: 7 },
  week: { unit: '1 day', buckets: 7, offset: 6, span: 7 },
  month: { unit: '1 day', buckets: 30, offset: 29, span: 30 }
};
const LOCAL_TODAY = "(NOW() AT TIME ZONE 'Africa/Cairo')::date";

/** Period totals with their comparison, the revenue/visits series, clinic waiting, ER triage and ward beds. */
async function periodWidgets(pool, branchId, period) {
  const p = PERIODS[period];
  const start = `((${LOCAL_TODAY} - $2::int)::timestamp AT TIME ZONE 'Africa/Cairo')`;
  const prevStart = `((${LOCAL_TODAY} - $2::int - $3::int)::timestamp AT TIME ZONE 'Africa/Cairo')`;
  const prevEnd = `(NOW() - make_interval(days => $3::int))`;
  const win = [branchId, p.offset, p.span];

  // Buckets are generated in local time and converted, so days stay whole across a DST change.
  const series = (shift) => pool.query(
    `WITH b AS (
       SELECT (t.i - 1)::int AS i, (t.l AT TIME ZONE 'Africa/Cairo') AS s, ((t.l + $4::interval) AT TIME ZONE 'Africa/Cairo') AS e
         FROM generate_series((${LOCAL_TODAY} - $2::int - $3::int)::timestamp,
                              (${LOCAL_TODAY} - $2::int - $3::int)::timestamp + ($5::int - 1) * $4::interval, $4::interval) WITH ORDINALITY t(l, i)
     ), inv AS (
       SELECT i.created_at, ${REVENUE_AMOUNT} AS total FROM invoices i
        WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL} AND i.created_at >= (SELECT MIN(s) FROM b) AND i.created_at < (SELECT MAX(e) FROM b)
     ), vis AS (
       SELECT opened_at FROM visits
        WHERE branch_id = $1 AND opened_at >= (SELECT MIN(s) FROM b) AND opened_at < (SELECT MAX(e) FROM b)
     )
     SELECT b.i, b.s,
            (SELECT COALESCE(SUM(total), 0) FROM inv WHERE created_at >= b.s AND created_at < b.e) AS revenue,
            (SELECT COUNT(*) FROM vis WHERE opened_at >= b.s AND opened_at < b.e)::int AS visits
       FROM b ORDER BY b.i`, [branchId, p.offset, shift, p.unit, p.buckets]);

  const [now, prev, totals, waiting, er, wards] = await Promise.all([
    series(0),
    series(p.span),
    pool.query(
      `SELECT
         (SELECT COUNT(*) FROM patients WHERE branch_id = $1 AND created_at >= ${start})::int AS patients,
         (SELECT COUNT(*) FROM patients WHERE branch_id = $1 AND created_at >= ${prevStart} AND created_at < ${prevEnd})::int AS patients_prev,
         (SELECT COUNT(*) FROM visits WHERE branch_id = $1 AND opened_at >= ${start})::int AS visits,
         (SELECT COUNT(*) FROM visits WHERE branch_id = $1 AND opened_at >= ${prevStart} AND opened_at < ${prevEnd})::int AS visits_prev,
         (SELECT COALESCE(SUM(${REVENUE_AMOUNT}), 0) FROM invoices i WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL} AND i.created_at >= ${start}) AS revenue,
         (SELECT COALESCE(SUM(${REVENUE_AMOUNT}), 0) FROM invoices i WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL} AND i.created_at >= ${prevStart} AND i.created_at < ${prevEnd}) AS revenue_prev`, win),
    safe(pool.query(
      `SELECT
         (SELECT COUNT(*) FROM visits WHERE branch_id = $1 AND queue_status = 'waiting' AND status <> 'cancelled' AND ${DAY('opened_at')} = ${LOCAL_TODAY})::int AS waiting_now,
         (SELECT ROUND(EXTRACT(EPOCH FROM NOW() - MIN(opened_at)) / 60)::int FROM visits
           WHERE branch_id = $1 AND queue_status = 'waiting' AND status <> 'cancelled' AND ${DAY('opened_at')} = ${LOCAL_TODAY}) AS longest_now,
         (SELECT ROUND(AVG(EXTRACT(EPOCH FROM called_at - opened_at)) / 60)::int FROM visits
           WHERE branch_id = $1 AND called_at >= opened_at AND opened_at >= ${start}) AS avg_wait,
         (SELECT ROUND(AVG(EXTRACT(EPOCH FROM called_at - opened_at)) / 60)::int FROM visits
           WHERE branch_id = $1 AND called_at >= opened_at AND opened_at >= ${prevStart} AND opened_at < ${prevEnd}) AS avg_wait_prev,
         (SELECT COUNT(*) FROM visits WHERE branch_id = $1 AND called_at >= opened_at AND opened_at >= ${start})::int AS called`, win), 'waiting'),
    safe(pool.query(
      `SELECT triage_level AS level, COUNT(*)::int AS n,
              ROUND(EXTRACT(EPOCH FROM NOW() - MIN(created_at)) / 60)::int AS longest
         FROM er_tickets WHERE branch_id = $1 AND status IN ${OPEN_ER}
        GROUP BY triage_level ORDER BY triage_level NULLS LAST`, [branchId]), 'er'),
    safe(pool.query(
      `SELECT ward, COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'occupied')::int AS occupied,
              COUNT(*) FILTER (WHERE status = 'available')::int AS available
         FROM beds WHERE branch_id = $1 GROUP BY ward ORDER BY ward`, [branchId]), 'wards')
  ]);

  const t = totals.rows[0];
  const w = waiting.rows[0] || {};
  const pair = (a, b) => ({ now: a, prev: b, change: changePct(a, b) });
  return {
    period,
    unit: p.unit === '1 hour' ? 'hour' : 'day',
    summary: {
      newPatients: pair(t.patients, t.patients_prev),
      visits: pair(t.visits, t.visits_prev),
      revenue: pair(t.revenue, t.revenue_prev)
    },
    series: now.rows.map((r, i) => ({
      at: r.s,
      revenue: Number(r.revenue),
      visits: r.visits,
      prevRevenue: Number(prev.rows[i]?.revenue || 0),
      prevVisits: prev.rows[i]?.visits || 0
    })),
    waiting: {
      now: w.waiting_now ?? 0,
      longestMinutes: w.longest_now ?? null,
      avgMinutes: w.avg_wait ?? null,
      prevAvgMinutes: w.avg_wait_prev ?? null,
      seen: w.called ?? 0
    },
    er: er.rows.map((r) => ({ level: r.level, count: r.n, longestMinutes: r.longest })),
    wards: wards.rows
  };
}

function changePct(now, prev) {
  const n = Number(now), p = Number(prev);
  if (!p) return null;
  return Math.round(((n - p) / p) * 100);
}
const safe = (promise, name) => promise.catch((e) => {
  logger.warn({ message: 'dashboard widget failed', widget: name, error: e.message });
  return { rows: [] };
});

/**
 * Dashboard widgets: week-over-week trends, 7-day patient flow,
 * today's revenue by hour, live alerts and pending approvals.
 */
async function dashboard(user, period = 'day') {
  requireDb();
  const branchId = branchOf(user);
  const pool = getPool();

  const week = (col, from, to) => `${DAY(col)} >= CURRENT_DATE - ${from} AND ${DAY(col)} < CURRENT_DATE - ${to}`;

  const [extra, flow, hourly, trendRows, lowBlood, criticalLabs, lowStock, equipment, cancels, discounts] = await Promise.all([
    periodWidgets(pool, branchId, PERIODS[period] ? period : 'day'),
    pool.query(
      `SELECT to_char(d::date, 'YYYY-MM-DD') AS day, COALESCE(c.n, 0)::int AS visits
         FROM generate_series(CURRENT_DATE - 6, CURRENT_DATE, '1 day') d
         LEFT JOIN (SELECT ${DAY('opened_at')} AS day, COUNT(*) AS n FROM visits
                     WHERE branch_id = $1 GROUP BY 1) c ON c.day = d::date
        ORDER BY d`, [branchId]),
    pool.query(
      `SELECT EXTRACT(HOUR FROM i.created_at AT TIME ZONE 'Africa/Cairo')::int AS h, COALESCE(SUM(${REVENUE_AMOUNT}), 0) AS amount
         FROM invoices i WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL} AND ${DAY('i.created_at')} = CURRENT_DATE
        GROUP BY 1 ORDER BY 1`, [branchId]),
    pool.query(
      `SELECT
         (SELECT COUNT(*) FROM patients WHERE branch_id = $1 AND ${week('created_at', 7, 0)})::int AS patients_now,
         (SELECT COUNT(*) FROM patients WHERE branch_id = $1 AND ${week('created_at', 14, 7)})::int AS patients_prev,
         (SELECT COUNT(*) FROM visits WHERE branch_id = $1 AND ${week('opened_at', 7, 0)})::int AS visits_now,
         (SELECT COUNT(*) FROM visits WHERE branch_id = $1 AND ${week('opened_at', 14, 7)})::int AS visits_prev,
         (SELECT COALESCE(SUM(${REVENUE_AMOUNT}),0) FROM invoices i WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL} AND ${week('i.created_at', 7, 0)}) AS revenue_now,
         (SELECT COALESCE(SUM(${REVENUE_AMOUNT}),0) FROM invoices i WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL} AND ${week('i.created_at', 14, 7)}) AS revenue_prev`, [branchId]),
    safe(pool.query(
      `SELECT blood_type, COUNT(*)::int AS units FROM blood_units
        WHERE branch_id = $1 AND status = 'available' AND expiry_date >= CURRENT_DATE
        GROUP BY blood_type HAVING COUNT(*) <= ${BLOOD_LOW_UNITS}`, [branchId]), 'lowBlood'),
    safe(pool.query(
      `SELECT id, entered_at FROM lab_results
        WHERE branch_id = $1 AND critical = true AND status IN ('draft','final')
          AND entered_at > NOW() - INTERVAL '24 hours' ORDER BY entered_at DESC LIMIT 5`, [branchId]), 'criticalLabs'),
    safe(pool.query(
      `SELECT name FROM inventory_items WHERE branch_id = $1 AND is_active = true AND quantity <= min_stock
        ORDER BY quantity ASC LIMIT 3`, [branchId]), 'lowStock'),
    safe(pool.query(
      `SELECT name, status, next_maintenance_date FROM equipment_assets
        WHERE branch_id = $1 AND (status = 'maintenance' OR (status = 'active' AND next_maintenance_date < CURRENT_DATE))
        ORDER BY next_maintenance_date NULLS LAST LIMIT 3`, [branchId]), 'equipment'),
    safe(pool.query(
      `SELECT r.id, r.requested_at, i.id AS invoice_id FROM invoice_cancel_requests r
         JOIN invoices i ON i.id = r.invoice_id
        WHERE r.branch_id = $1 AND r.status = 'pending' ORDER BY r.requested_at DESC LIMIT 5`, [branchId]), 'cancels'),
    safe(pool.query(
      `SELECT id, created_at FROM invoices
        WHERE branch_id = $1 AND discount > 0 AND discount_requested_by IS NOT NULL
          AND discount_approved_by IS NULL AND status <> 'voided' ORDER BY created_at DESC LIMIT 5`, [branchId]))
  ]);

  const t = trendRows.rows[0];
  const pct = (now, prev) => {
    const n = Number(now), p = Number(prev);
    if (!p) return null;
    return Math.round(((n - p) / p) * 100);
  };
  const revenueByHour = Array(24).fill(0);
  for (const r of hourly.rows) revenueByHour[r.h] = Number(r.amount);

  const alerts = [];
  for (const b of lowBlood.rows) alerts.push({ level: 'critical', source: 'blood-bank', title: `نقص في مخزون الدم ${b.blood_type} (${b.units} وحدات)`, at: null });
  for (const l of criticalLabs.rows) alerts.push({ level: 'critical', source: 'lab', title: 'نتيجة معمل حرجة بانتظار المراجعة', at: l.entered_at });
  if (lowStock.rows.length) alerts.push({ level: 'warning', source: 'inventory', title: `مخزون منخفض: ${lowStock.rows.map((r) => r.name).join('، ')}`, at: null });
  for (const e of equipment.rows) alerts.push({ level: 'warning', source: 'equipment', title: e.status === 'maintenance' ? `${e.name} تحت الصيانة` : `صيانة متأخرة: ${e.name}`, at: null });

  const approvals = [
    ...cancels.rows.map((r) => ({ level: 'warning', source: 'cashier', title: `طلب إلغاء فاتورة #${r.invoice_id}`, note: 'بانتظار المدير المالي', at: r.requested_at })),
    ...discounts.rows.map((r) => ({ level: 'warning', source: 'cashier', title: `خصم استثنائي على فاتورة #${r.id}`, note: 'بانتظار الموافقة', at: r.created_at }))
  ];

  const out = {
    ...extra,
    trends: {
      newPatients: pct(t.patients_now, t.patients_prev),
      visits: pct(t.visits_now, t.visits_prev),
      revenue: pct(t.revenue_now, t.revenue_prev)
    },
    patientFlow: flow.rows.map((r) => ({ day: r.day, visits: r.visits })),
    revenueByHour,
    alerts,
    approvals
  };
  if (!seesMoney(user)) {
    delete out.trends.revenue;
    delete out.revenueByHour;
    if (out.summary) delete out.summary.revenue;
    if (Array.isArray(out.series)) out.series = out.series.map(({ revenue, prevRevenue, ...rest }) => rest);
  }
  return out;
}

module.exports = {
  dashboard,
  dailyRevenueReport,
  occupancyReport,
  patientFlowReport,
  stockAlertsReport,
  kpis
};
