/**
 * Management dashboard (لوحة متابعة الإدارة).
 * One read-only snapshot for a period: revenue, collection, departments, doctors, beds,
 * waiting time, insurance receivables and alerts. Days are Cairo calendar days; the
 * previous period has the same length so the deltas compare like with like.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../../core/db/pool');
// F-RPT-01: management figures count only invoices the books have issued (no sent or returned drafts),
// net of credit notes, so billed revenue moves with the ledger.
const { ISSUED_INVOICE_SQL } = require('../ledger/finance.service');

const PERIOD_DAYS = { day: 1, week: 7, month: 30 };
const CLINIC_WAIT_TARGET_MIN = Number(process.env.CLINIC_WAIT_TARGET_MIN) || 20;
const TODAY = `(NOW() AT TIME ZONE 'Africa/Cairo')::date`;
const DAY = (col) => `(${col} AT TIME ZONE 'Africa/Cairo')::date`;
// $2 is the period length in days. cur = last N days incl. today, prev = the N days before.
const CUR = (col) => `${DAY(col)} BETWEEN (${TODAY} - ($2::int - 1)) AND ${TODAY}`;
const PREV = (col) => `${DAY(col)} BETWEEN (${TODAY} - (2 * $2::int - 1)) AND (${TODAY} - $2::int)`;

const num = (v) => Math.round(Number(v || 0) * 100) / 100;
const delta = (cur, prev) => (Number(prev) > 0 ? Math.round(((Number(cur) - Number(prev)) / Number(prev)) * 1000) / 10 : null);

async function managementDashboard(period, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'لوحة الإدارة تحتاج قاعدة بيانات', 503);
  const key = Object.prototype.hasOwnProperty.call(PERIOD_DAYS, period) ? period : 'day';
  const days = PERIOD_DAYS[key];
  const branchId = user?.branchId || 1;
  const pool = getPool();
  const p = [branchId, days];

  const [money, pay, patients, depts, docs, visitCounts, beds, waits, aging, shifts, stock] = await Promise.all([
    pool.query(
      `SELECT COALESCE(SUM(total - credited_amount) FILTER (WHERE ${CUR('created_at')}), 0) AS rev,
              COALESCE(SUM(total - credited_amount) FILTER (WHERE ${PREV('created_at')}), 0) AS rev_prev,
              COALESCE(SUM(company_share) FILTER (WHERE ${CUR('created_at')} AND contract_id IS NOT NULL), 0) AS credit,
              COALESCE(SUM(company_share) FILTER (WHERE ${PREV('created_at')} AND contract_id IS NOT NULL), 0) AS credit_prev,
              COUNT(*) FILTER (WHERE ${CUR('created_at')})::int AS invoices
         FROM invoices i
        WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL}
          AND ${DAY('created_at')} >= ${TODAY} - (2 * $2::int - 1)`, p),
    pool.query(
      `SELECT COALESCE(SUM(CASE WHEN kind = 'payment' THEN amount ELSE -amount END) FILTER (WHERE ${CUR('created_at')}), 0) AS cash,
              COALESCE(SUM(CASE WHEN kind = 'payment' THEN amount ELSE -amount END) FILTER (WHERE ${PREV('created_at')}), 0) AS cash_prev
         FROM payments
        WHERE branch_id = $1 AND ${DAY('created_at')} >= ${TODAY} - (2 * $2::int - 1)`, p),
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE ${CUR('created_at')})::int AS n,
              COUNT(*) FILTER (WHERE ${PREV('created_at')})::int AS n_prev
         FROM patients
        WHERE branch_id = $1 AND ${DAY('created_at')} >= ${TODAY} - (2 * $2::int - 1)`, p),
    pool.query(
      `SELECT COALESCE(s.category, 'other') AS category, SUM(ii.amount * ii.quantity) AS amount
         FROM invoice_items ii
         JOIN invoices i ON i.id = ii.invoice_id
         LEFT JOIN services s ON s.id = ii.service_id
        WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL} AND ${CUR('i.created_at')}
        GROUP BY 1 ORDER BY 2 DESC`, p),
    pool.query(
      `SELECT e.id, e.full_name, e.department, COALESCE(s.category, 'other') AS category,
              SUM(l.base_amount) AS revenue, SUM(l.share_amount) AS share
         FROM doctor_share_lines l
         JOIN invoices i ON i.id = l.invoice_id
         JOIN employees e ON e.id = l.employee_id
         LEFT JOIN services s ON s.id = l.service_id
        WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL} AND ${CUR('i.created_at')}
        GROUP BY e.id, e.full_name, e.department, 4`, p),
    pool.query(
      `SELECT doctor_employee_id AS id, COUNT(*)::int AS visits
         FROM visits
        WHERE branch_id = $1 AND doctor_employee_id IS NOT NULL AND ${CUR('opened_at')}
        GROUP BY 1`, p),
    pool.query(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'occupied')::int AS occupied
         FROM beds WHERE branch_id = $1`, [branchId]),
    pool.query(
      `SELECT COALESCE(specialty, 'عام') AS specialty, COUNT(*)::int AS n,
              AVG(EXTRACT(EPOCH FROM (called_at - opened_at)) / 60) AS avg_min
         FROM visits
        WHERE branch_id = $1 AND called_at IS NOT NULL AND called_at >= opened_at AND ${CUR('opened_at')}
        GROUP BY 1 ORDER BY n DESC LIMIT 5`, p),
    // Company share of contract invoices whose month has no PAID claim yet, by invoice age
    pool.query(
      `SELECT CASE WHEN age <= 30 THEN 'd30' WHEN age <= 60 THEN 'd60' WHEN age <= 90 THEN 'd90' ELSE 'over90' END AS bucket,
              COALESCE(SUM(company_share), 0) AS amount
         FROM (SELECT i.company_share, (${TODAY} - ${DAY('i.created_at')}) AS age
                 FROM invoices i
                 LEFT JOIN insurance_claims c
                   ON c.contract_id = i.contract_id AND c.branch_id = i.branch_id
                  AND c.period_year = EXTRACT(YEAR FROM i.created_at AT TIME ZONE 'Africa/Cairo')::int
                  AND c.period_month = EXTRACT(MONTH FROM i.created_at AT TIME ZONE 'Africa/Cairo')::int
                WHERE i.branch_id = $1 AND i.status IN ('approved', 'partial', 'paid') AND i.contract_id IS NOT NULL
                  AND i.company_share > 0 AND c.status IS DISTINCT FROM 'paid') t
        GROUP BY 1`, [branchId]),
    pool.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(-variance), 0) AS short
         FROM shifts
        WHERE branch_id = $1 AND status = 'closed' AND variance < 0 AND closed_at >= NOW() - INTERVAL '48 hours'`, [branchId]),
    pool.query(
      `SELECT COUNT(*)::int AS n FROM inventory_items
        WHERE branch_id = $1 AND is_active = true AND quantity <= min_stock`, [branchId])
  ]);

  const m = money.rows[0];
  const cash = pay.rows[0];
  const visitsBy = new Map(visitCounts.rows.map((r) => [r.id, r.visits]));
  const doctorMap = new Map();
  for (const r of docs.rows) {
    if (!doctorMap.has(r.id)) {
      doctorMap.set(r.id, { id: r.id, name: r.full_name, department: r.department, visits: visitsBy.get(r.id) || 0, revenue: 0, share: 0, categories: {} });
    }
    const d = doctorMap.get(r.id);
    d.revenue = num(d.revenue + Number(r.revenue));
    d.share = num(d.share + Number(r.share));
    d.categories[r.category] = { revenue: num(r.revenue), share: num(r.share) };
  }
  const doctors = [...doctorMap.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 50);

  const agingMap = Object.fromEntries(aging.rows.map((r) => [r.bucket, num(r.amount)]));
  const receivables = {
    d30: agingMap.d30 || 0, d60: agingMap.d60 || 0, d90: agingMap.d90 || 0, over90: agingMap.over90 || 0
  };
  receivables.total = num(receivables.d30 + receivables.d60 + receivables.d90 + receivables.over90);

  const clinicWait = waits.rows.reduce((s, r) => s + Number(r.avg_min) * r.n, 0) / (waits.rows.reduce((s, r) => s + r.n, 0) || 1);
  const alerts = [];
  if (receivables.over90 > 0) alerts.push({ level: 'critical', code: 'claims_over_90', amount: receivables.over90 });
  if (waits.rows.length && clinicWait > CLINIC_WAIT_TARGET_MIN) {
    alerts.push({ level: 'warning', code: 'clinic_wait', minutes: Math.round(clinicWait), target: CLINIC_WAIT_TARGET_MIN });
  }
  if (shifts.rows[0].n > 0) alerts.push({ level: 'warning', code: 'cash_shortage', count: shifts.rows[0].n, amount: num(shifts.rows[0].short) });
  if (stock.rows[0].n > 0) alerts.push({ level: 'warning', code: 'low_stock', count: stock.rows[0].n });

  const bedTotal = beds.rows[0].total;
  return {
    period: key,
    days,
    currency: 'EGP',
    kpis: {
      revenue: { value: num(m.rev), delta: delta(m.rev, m.rev_prev) },
      cash: { value: num(cash.cash), delta: delta(cash.cash, cash.cash_prev) },
      credit: { value: num(m.credit), delta: delta(m.credit, m.credit_prev) },
      newPatients: { value: patients.rows[0].n, delta: delta(patients.rows[0].n, patients.rows[0].n_prev) },
      invoices: m.invoices
    },
    departments: depts.rows.map((r) => ({ category: r.category, amount: num(r.amount) })),
    doctors,
    beds: { total: bedTotal, occupied: beds.rows[0].occupied, percent: bedTotal ? Math.round((beds.rows[0].occupied / bedTotal) * 100) : 0 },
    waiting: { targetMinutes: CLINIC_WAIT_TARGET_MIN, bySpecialty: waits.rows.map((r) => ({ specialty: r.specialty, visits: r.n, avgMinutes: Math.round(Number(r.avg_min)) })) },
    receivables,
    alerts
  };
}

/**
 * Group dashboard (لوحة المجموعة): the same period figures for every active branch side by side,
 * plus group totals. Only a super admin sees across branches; everyone else is refused, because
 * each branch's figures are otherwise private to that branch.
 */
async function groupDashboard(period, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'لوحة المجموعة تحتاج قاعدة بيانات', 503);
  if (!(user?.roles || []).includes('super_admin')) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'لوحة كل الفروع لمدير النظام فقط', 403);
  }
  const key = Object.prototype.hasOwnProperty.call(PERIOD_DAYS, period) ? period : 'day';
  const days = PERIOD_DAYS[key];
  const pool = getPool();
  // Here the period length is $1 (no branch filter): reuse CUR/PREV with the placeholder moved.
  const p = [days];
  const cur = (col) => CUR(col).replace(/\$2/g, '$1');
  const prev = (col) => PREV(col).replace(/\$2/g, '$1');
  const since = (col) => `${DAY(col)} >= ${TODAY} - (2 * $1::int - 1)`;
  const byBranch = (rows) => new Map(rows.map((r) => [Number(r.branch_id), r]));

  const [branches, money, pay, patients, visits, beds, er, stock, shifts] = await Promise.all([
    pool.query('SELECT id, code, name FROM branches WHERE is_active = true ORDER BY id'),
    pool.query(
      `SELECT branch_id,
              COALESCE(SUM(total - credited_amount) FILTER (WHERE ${cur('created_at')}), 0) AS rev,
              COALESCE(SUM(total - credited_amount) FILTER (WHERE ${prev('created_at')}), 0) AS rev_prev,
              COUNT(*) FILTER (WHERE ${cur('created_at')})::int AS invoices
         FROM invoices i WHERE ${ISSUED_INVOICE_SQL} AND ${since('created_at')}
        GROUP BY branch_id`, p),
    pool.query(
      `SELECT branch_id,
              COALESCE(SUM(CASE WHEN kind = 'payment' THEN amount ELSE -amount END) FILTER (WHERE ${cur('created_at')}), 0) AS cash,
              COALESCE(SUM(CASE WHEN kind = 'payment' THEN amount ELSE -amount END) FILTER (WHERE ${prev('created_at')}), 0) AS cash_prev
         FROM payments WHERE ${since('created_at')}
        GROUP BY branch_id`, p),
    pool.query(
      `SELECT branch_id, COUNT(*) FILTER (WHERE ${cur('created_at')})::int AS n,
              COUNT(*) FILTER (WHERE ${prev('created_at')})::int AS n_prev
         FROM patients WHERE ${since('created_at')}
        GROUP BY branch_id`, p),
    pool.query(
      `SELECT branch_id, COUNT(*)::int AS n,
              AVG(EXTRACT(EPOCH FROM (called_at - opened_at)) / 60)
                FILTER (WHERE called_at IS NOT NULL AND called_at >= opened_at) AS wait_min
         FROM visits WHERE ${cur('opened_at')}
        GROUP BY branch_id`, p),
    pool.query(
      `SELECT branch_id, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'occupied')::int AS occupied
         FROM beds GROUP BY branch_id`),
    pool.query(
      `SELECT branch_id, COUNT(*)::int AS n FROM er_tickets
        WHERE status IN ('waiting', 'triaged', 'in_treatment', 'active') GROUP BY branch_id`),
    pool.query(
      `SELECT branch_id, COUNT(*)::int AS n FROM inventory_items
        WHERE is_active = true AND quantity <= min_stock GROUP BY branch_id`),
    pool.query(
      `SELECT branch_id, COUNT(*)::int AS n, COALESCE(SUM(-variance), 0) AS short FROM shifts
        WHERE status = 'closed' AND variance < 0 AND closed_at >= NOW() - INTERVAL '48 hours' GROUP BY branch_id`)
  ]);

  const maps = {
    money: byBranch(money.rows), pay: byBranch(pay.rows), patients: byBranch(patients.rows), visits: byBranch(visits.rows),
    beds: byBranch(beds.rows), er: byBranch(er.rows), stock: byBranch(stock.rows), shifts: byBranch(shifts.rows)
  };
  const rows = branches.rows.map((b) => {
    const id = Number(b.id);
    const m = maps.money.get(id) || {};
    const c = maps.pay.get(id) || {};
    const pt = maps.patients.get(id) || {};
    const v = maps.visits.get(id) || {};
    const bd = maps.beds.get(id) || { total: 0, occupied: 0 };
    const sh = maps.shifts.get(id) || { n: 0, short: 0 };
    return {
      id, code: b.code, name: b.name,
      revenue: { value: num(m.rev), delta: delta(m.rev, m.rev_prev) },
      cash: { value: num(c.cash), delta: delta(c.cash, c.cash_prev) },
      invoices: m.invoices || 0,
      newPatients: { value: pt.n || 0, delta: delta(pt.n, pt.n_prev) },
      visits: v.n || 0,
      avgWaitMin: v.wait_min == null ? null : Math.round(Number(v.wait_min)),
      beds: { total: bd.total, occupied: bd.occupied, rate: bd.total ? Math.round((bd.occupied / bd.total) * 100) : null },
      erOpen: (maps.er.get(id) || {}).n || 0,
      lowStock: (maps.stock.get(id) || {}).n || 0,
      cashShortage: { count: sh.n, amount: num(sh.short) }
    };
  });
  const sum = (f) => num(rows.reduce((s, r) => s + Number(f(r) || 0), 0));
  const bedTotal = sum((r) => r.beds.total);
  const bedOcc = sum((r) => r.beds.occupied);
  const totals = {
    revenue: sum((r) => r.revenue.value),
    cash: sum((r) => r.cash.value),
    invoices: sum((r) => r.invoices),
    newPatients: sum((r) => r.newPatients.value),
    visits: sum((r) => r.visits),
    beds: { total: bedTotal, occupied: bedOcc, rate: bedTotal ? Math.round((bedOcc / bedTotal) * 100) : null },
    erOpen: sum((r) => r.erOpen),
    lowStock: sum((r) => r.lowStock),
    cashShortage: { count: sum((r) => r.cashShortage.count), amount: sum((r) => r.cashShortage.amount) }
  };
  return { period: key, days, currency: 'EGP', branches: rows, totals };
}

module.exports = { managementDashboard, groupDashboard, PERIOD_DAYS };
