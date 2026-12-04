/**
 * Reports Service — Phase 2/3 financial and Phase 10 operational reports.
 * All money aggregation happens in PostgreSQL NUMERIC; results are strings.
 * Days are Cairo calendar days, storage stays UTC.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../../core/db/pool');

const DAY = (col) => `(${col} AT TIME ZONE 'Africa/Cairo')::date`;

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التقارير تحتاج قاعدة بيانات', 503);
}

const branchOf = (user) => user?.branchId || 1;
const isoDate = (value, fallback) => {
  const s = String(value || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return fallback || new Date().toLocaleDateString('en-CA');
};

async function dailyRevenueReport(date, user) {
  requireDb();
  const day = isoDate(date);
  const branchId = branchOf(user);
  const pool = getPool();
  const [invoices, payments, shifts] = await Promise.all([
    pool.query(
      `SELECT COALESCE(SUM(subtotal), 0) AS gross,
              COALESCE(SUM(discount), 0) AS discounts,
              COALESCE(SUM(total), 0) AS net,
              COUNT(*)::int AS invoices,
              COUNT(*) FILTER (WHERE discount > 0)::int AS discounted
         FROM invoices
        WHERE branch_id = $1 AND status <> 'voided' AND ${DAY('created_at')} = $2::date`,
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
  const today = new Date().toLocaleDateString('en-CA');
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
    pool.query(`SELECT COUNT(*)::int AS n FROM orders WHERE branch_id = $1 AND status IN ('pending','paid','in_progress')`, [branchId]),
    pool.query(`SELECT COALESCE(SUM(total),0) AS n FROM invoices WHERE branch_id = $1 AND status <> 'voided' AND ${DAY('created_at')} = $2::date`, [branchId, today]),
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
    pool.query(`SELECT COUNT(*)::int AS n FROM er_tickets WHERE branch_id = $1 AND status IN ('open','in_treatment','triaged')`, [branchId]).catch(() => ({ rows: [{ n: 0 }] })),
    pool.query(`SELECT COUNT(*)::int AS n FROM surgeries WHERE branch_id = $1 AND ${DAY('scheduled_at')} = $2::date AND status NOT IN ('cancelled')`, [branchId, today]).catch(() => ({ rows: [{ n: 0 }] })),
    pool.query(`SELECT COUNT(*)::int AS n, COALESCE(SUM(total - paid_amount),0) AS amount FROM invoices WHERE branch_id = $1 AND status IN ('sent','approved','partial','pending')`, [branchId]).catch(() => ({ rows: [{ n: 0, amount: 0 }] })),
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
    lowStockItems: lowStock.rows[0].n
  };
}

module.exports = {
  dailyRevenueReport,
  occupancyReport,
  patientFlowReport,
  stockAlertsReport,
  kpis
};
