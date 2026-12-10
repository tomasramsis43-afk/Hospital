/**
 * Administrative daily report (التقرير الإداري اليومي): one read-only snapshot for the administrative director.
 * Staff attendance and shift shortage, device faults, beds, incidents and urgent pending requests, for the
 * user's branch on a Cairo calendar day. Beds and faults have no daily history, so they are always "now";
 * for a past day the response says so in `liveOnly`.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../../core/db/pool');

const CAIRO_NOW = `(NOW() AT TIME ZONE 'Africa/Cairo')`;
const CAIRO_TODAY = `${CAIRO_NOW}::date`;
const SEVERITY_RANK = `CASE severity WHEN 'sentinel' THEN 0 WHEN 'major' THEN 1 WHEN 'moderate' THEN 2 ELSE 3 END`;
const LIST_LIMIT = 50;

const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

/** Validates `YYYY-MM-DD` (default: today in Cairo) and refuses future days. */
async function resolveDay(pool, dateStr) {
  const { rows: [t] } = await pool.query(`SELECT ${CAIRO_TODAY}::text AS today`);
  if (dateStr === undefined || dateStr === null || dateStr === '') return { day: t.today, isToday: true };
  const s = String(dateStr);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`)) || new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تاريخ غير صحيح', 400);
  }
  if (s > t.today) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يمكن عرض تقرير ليوم لم يأتِ بعد', 400);
  return { day: s, isToday: s === t.today };
}

async function adminDaily(dateStr, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التقرير الإداري يحتاج قاعدة بيانات', 503);
  const pool = getPool();
  const branchId = user?.branchId || 1;
  const { day, isToday } = await resolveDay(pool, dateStr);
  const p = [branchId, day];

  const [active, roster, faults, beds, incidents, purchase, expenses, supplierPayments, approvals,
    workOrders, woDay, complaints, complaintsOverdue, licenses, ops] = await Promise.all([
    pool.query('SELECT COUNT(*)::int AS n FROM employees WHERE branch_id = $1 AND is_active', [branchId]),
    // One row per active employee assigned to a shift that day, with what happened.
    pool.query(
      `SELECT s.id AS shift_id, s.name AS shift_name, s.start_time::text AS start_time, s.end_time::text AS end_time,
              (NOT $3::boolean OR s.start_time <= ${CAIRO_NOW}::time) AS started,
              e.full_name, e.department, a.status AS att,
              EXISTS (SELECT 1 FROM leave_requests l WHERE l.employee_id = e.id AND l.status = 'approved'
                        AND $2::date BETWEEN l.start_date AND l.end_date) AS on_leave
         FROM shift_assignments sa
         JOIN work_shifts s ON s.id = sa.shift_id
         JOIN employees e ON e.id = sa.employee_id AND e.is_active
         LEFT JOIN attendance_records a ON a.employee_id = e.id AND a.work_date = sa.work_date
        WHERE sa.branch_id = $1 AND sa.work_date = $2::date
        ORDER BY s.start_time, s.name, e.full_name`, [branchId, day, isToday]),
    // Devices in maintenance, or active and past their maintenance date. One row per device.
    pool.query(
      `SELECT code, name, location, status, next_maintenance_date::text AS due,
              (SELECT MAX(m.performed_at) FROM equipment_maintenance m WHERE m.asset_id = ea.id) AS last_maintenance
         FROM equipment_assets ea
        WHERE branch_id = $1 AND (status = 'maintenance' OR (status = 'active' AND next_maintenance_date < ${CAIRO_TODAY}))
        ORDER BY (status = 'maintenance') DESC, next_maintenance_date NULLS LAST, code`, [branchId]),
    pool.query(
      `SELECT ward, COALESCE(status, 'available') AS status, COUNT(*)::int AS n
         FROM beds WHERE branch_id = $1 GROUP BY 1, 2`, [branchId]),
    // That day's incidents (the last 24 hours when the day is today) plus every serious one still open.
    pool.query(
      `SELECT id, title, category, severity, status, created_at
         FROM quality_incidents
        WHERE branch_id = $1
          AND ((CASE WHEN $3::boolean THEN created_at >= NOW() - INTERVAL '24 hours'
                     ELSE (created_at AT TIME ZONE 'Africa/Cairo')::date = $2::date END)
               OR (status IN ('open', 'investigating') AND severity IN ('major', 'sentinel')
                   AND (created_at AT TIME ZONE 'Africa/Cairo')::date <= $2::date))
        ORDER BY ${SEVERITY_RANK}, created_at DESC
        LIMIT 100`, [branchId, day, isToday]),
    pool.query(
      `SELECT pr.request_number, pr.priority, pr.status, pr.created_at, pr.required_by::text AS required_by,
              COALESCE(d.name_ar, '') AS department
         FROM purchase_requests pr LEFT JOIN departments d ON d.id = pr.department_id
        WHERE pr.branch_id = $1 AND pr.status IN ('submitted', 'pending_approval') AND pr.priority IN ('urgent', 'high')
          AND (pr.created_at AT TIME ZONE 'Africa/Cairo')::date <= $2::date
        ORDER BY (pr.priority = 'urgent') DESC, pr.created_at
        LIMIT ${LIST_LIMIT}`, p),
    pool.query(
      `SELECT request_number, amount, beneficiary, requested_at
         FROM cash_expense_requests
        WHERE branch_id = $1 AND status = 'pending' AND (requested_at AT TIME ZONE 'Africa/Cairo')::date <= $2::date
        ORDER BY requested_at LIMIT ${LIST_LIMIT}`, p),
    pool.query(
      `SELECT spr.id, spr.amount, spr.created_at, s.trade_name AS supplier
         FROM supplier_payment_requests spr JOIN suppliers s ON s.id = spr.supplier_id
        WHERE spr.branch_id = $1 AND spr.status = 'requested' AND (spr.created_at AT TIME ZONE 'Africa/Cairo')::date <= $2::date
        ORDER BY spr.created_at LIMIT ${LIST_LIMIT}`, p),
    pool.query(
      `SELECT ar.id, ar.entity_type, ar.amount, ar.created_at, w.name_ar AS workflow
         FROM approval_requests ar JOIN approval_workflows w ON w.id = ar.workflow_id
        WHERE ar.branch_id = $1 AND ar.status = 'pending' AND (ar.created_at AT TIME ZONE 'Africa/Cairo')::date <= $2::date
        ORDER BY ar.created_at LIMIT ${LIST_LIMIT}`, p),
    // Facility faults: every work order still open now.
    pool.query(
      `SELECT w.number, w.title, w.category, w.priority, w.status, w.location, w.assignee, w.reported_at,
              COALESCE(d.name_ar, '') AS department
         FROM work_orders w LEFT JOIN departments d ON d.id = w.department_id
        WHERE w.branch_id = $1 AND w.status IN ('open', 'assigned', 'in_progress', 'on_hold')
        ORDER BY CASE w.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, w.reported_at
        LIMIT ${LIST_LIMIT}`, [branchId]),
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE (reported_at AT TIME ZONE 'Africa/Cairo')::date = $2::date)::int AS reported,
              COUNT(*) FILTER (WHERE (completed_at AT TIME ZONE 'Africa/Cairo')::date = $2::date)::int AS completed,
              COUNT(*) FILTER (WHERE status IN ('open', 'assigned', 'in_progress', 'on_hold'))::int AS open
         FROM work_orders WHERE branch_id = $1`, p),
    // Complaints and suggestions received that day (the last 24 hours when the day is today).
    pool.query(
      `SELECT c.number, c.kind, c.category, c.priority, c.status, c.received_at, COALESCE(d.name_ar, '') AS department
         FROM complaints c LEFT JOIN departments d ON d.id = c.department_id
        WHERE c.branch_id = $1
          AND (CASE WHEN $3::boolean THEN c.received_at >= NOW() - INTERVAL '24 hours'
                    ELSE (c.received_at AT TIME ZONE 'Africa/Cairo')::date = $2::date END)
        ORDER BY c.received_at DESC LIMIT 100`, [branchId, day, isToday]),
    pool.query(
      `SELECT COUNT(*)::int AS n FROM complaints
        WHERE branch_id = $1 AND kind = 'complaint' AND status IN ('new', 'assigned') AND received_at < NOW() - INTERVAL '72 hours'`, [branchId]),
    // Licenses expired or inside their renewal window.
    pool.query(
      `SELECT name, authority, expiry_date::text AS expiry, (expiry_date - ${CAIRO_TODAY})::int AS days_left, renewal_status
         FROM facility_licenses
        WHERE branch_id = $1 AND expiry_date <= ${CAIRO_TODAY} + renewal_lead_days
        ORDER BY expiry_date LIMIT ${LIST_LIMIT}`, [branchId]),
    pool.query(
      `SELECT (SELECT COUNT(*)::int FROM visitor_log WHERE branch_id = $1 AND status = 'in') AS visitors_inside,
              (SELECT COUNT(*)::int FROM pm_plans WHERE branch_id = $1 AND is_active AND next_due < ${CAIRO_TODAY}) AS pm_overdue,
              (SELECT COUNT(*)::int FROM vehicles WHERE branch_id = $1 AND status = 'on_trip') AS vehicles_out,
              (SELECT COUNT(*)::int FROM inspection_findings
                WHERE branch_id = $1 AND status <> 'closed' AND due_date < ${CAIRO_TODAY}) AS findings_overdue`, [branchId])
  ]);

  // Staff: per shift, present / on leave / absent; a shift that has not started yet has no shortage.
  const shifts = new Map();
  const absentees = [];
  for (const r of roster.rows) {
    let s = shifts.get(r.shift_id);
    if (!s) {
      s = { id: r.shift_id, name: r.shift_name, start: r.start_time.slice(0, 5), end: r.end_time.slice(0, 5), started: r.started,
        assigned: 0, present: 0, absent: 0, onLeave: 0, shortage: 0 };
      shifts.set(r.shift_id, s);
    }
    s.assigned += 1;
    if (r.att === 'present') s.present += 1;
    else if (r.on_leave || r.att === 'leave' || r.att === 'holiday') s.onLeave += 1;
    else if (r.att === 'absent' || r.started) {
      s.absent += 1;
      absentees.push({ name: r.full_name, department: r.department, shift: r.shift_name, recorded: r.att === 'absent' });
    }
  }
  for (const s of shifts.values()) s.shortage = s.started ? Math.max(0, s.assigned - s.present - s.onLeave) : 0;
  const shiftList = [...shifts.values()];
  const startedShifts = shiftList.filter((s) => s.started);
  const expected = startedShifts.reduce((n, s) => n + s.assigned - s.onLeave, 0);
  const presentNow = startedShifts.reduce((n, s) => n + s.present, 0);

  // Beds.
  const byStatus = { available: 0, occupied: 0, reserved: 0, cleaning: 0, maintenance: 0 };
  const wards = new Map();
  let bedTotal = 0;
  for (const r of beds.rows) {
    byStatus[r.status] = (byStatus[r.status] || 0) + r.n;
    bedTotal += r.n;
    const w = wards.get(r.ward) || { ward: r.ward, available: 0, total: 0 };
    w.total += r.n;
    if (r.status === 'available') w.available += r.n;
    wards.set(r.ward, w);
  }

  // Incidents.
  const items = incidents.rows.map((r) => ({ id: Number(r.id), title: r.title, category: r.category, severity: r.severity, status: r.status, createdAt: r.created_at }));
  const byCategory = {};
  for (const i of items) byCategory[i.category] = (byCategory[i.category] || 0) + 1;

  const faultList = faults.rows.map((r) => ({
    code: r.code, name: r.name, location: r.location || '',
    reason: r.status === 'maintenance' ? 'maintenance' : 'overdue',
    since: r.status === 'maintenance' ? (r.last_maintenance || null) : r.due
  }));

  const pending = {
    purchase: purchase.rows.map((r) => ({ number: r.request_number, priority: r.priority, status: r.status, department: r.department, requiredBy: r.required_by, since: r.created_at })),
    expenses: expenses.rows.map((r) => ({ number: r.request_number, amount: Number(r.amount), beneficiary: r.beneficiary, since: r.requested_at })),
    supplierPayments: supplierPayments.rows.map((r) => ({ id: Number(r.id), supplier: r.supplier, amount: Number(r.amount), since: r.created_at })),
    approvals: approvals.rows.map((r) => ({ id: Number(r.id), workflow: r.workflow, entityType: r.entity_type, amount: r.amount == null ? null : Number(r.amount), since: r.created_at }))
  };

  const complaintItems = complaints.rows.map((r) => ({
    number: r.number, kind: r.kind, category: r.category, priority: r.priority, status: r.status, department: r.department, receivedAt: r.received_at
  }));
  const o = ops.rows[0];

  return {
    date: day,
    isToday,
    liveOnly: isToday ? [] : ['beds', 'faults', 'workOrders', 'alerts'],
    generatedAt: new Date().toISOString(),
    summary: {
      activeStaff: active.rows[0].n,
      attendancePct: pct(presentNow, expected),
      shortage: shiftList.reduce((n, s) => n + s.shortage, 0),
      bedsAvailable: byStatus.available,
      faults: faultList.length,
      incidents: items.length,
      workOrders: woDay.rows[0].open,
      complaints: complaintItems.filter((c) => c.kind === 'complaint').length,
      urgentPending: pending.purchase.length + pending.expenses.length + pending.supplierPayments.length + pending.approvals.length
    },
    staff: { active: active.rows[0].n, shifts: shiftList, absentees },
    faults: faultList,
    workOrders: {
      open: workOrders.rows.map((r) => ({
        number: r.number, title: r.title, category: r.category, priority: r.priority, status: r.status,
        location: r.location || '', department: r.department, assignee: r.assignee || '', reportedAt: r.reported_at
      })),
      openTotal: woDay.rows[0].open,
      reported: woDay.rows[0].reported,
      completed: woDay.rows[0].completed
    },
    complaints: { items: complaintItems, overdue: complaintsOverdue.rows[0].n },
    alerts: {
      licenses: licenses.rows.map((r) => ({ name: r.name, authority: r.authority, expiry: r.expiry, daysLeft: r.days_left, renewing: r.renewal_status === 'in_progress' })),
      visitorsInside: o.visitors_inside,
      pmOverdue: o.pm_overdue,
      vehiclesOut: o.vehicles_out,
      findingsOverdue: o.findings_overdue
    },
    beds: { total: bedTotal, byStatus, byWard: [...wards.values()].sort((a, b) => a.ward.localeCompare(b.ward, 'ar')) },
    incidents: { items, byCategory, complaints: byCategory.complaint || 0 },
    pending
  };
}

module.exports = { adminDaily };
