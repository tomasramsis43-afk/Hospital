/**
 * "My workspace": the first screen after login. Each section is the work waiting for this person,
 * shown only when they hold the permission that lets them act on it. Figures are live counts from
 * the database, never estimates.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withUserContext } = require('../../core/db/pool');
const { hasPermission } = require('../../../../../packages/shared/roles');

const can = (user, perm) => hasPermission(user?.roles || [], perm) || (user?.tempPermissions || []).includes(perm);
const TODAY = (col) => `(${col} AT TIME ZONE 'Africa/Cairo')::date = (NOW() AT TIME ZONE 'Africa/Cairo')::date`;
const n = (v) => Number(v || 0);

async function clinic(client, user, branch) {
  const queue = await client.query(
    `SELECT v.id, v.queue_number, v.specialty, v.opened_at, v.queue_status, p.id AS patient_id, p.full_name, p.allergies
       FROM visits v JOIN patients p ON p.id = v.patient_id
      WHERE v.branch_id = $1 AND v.status = 'open' AND v.queue_status IN ('waiting', 'called')
        AND v.doctor_id = $2 AND ${TODAY('COALESCE(v.queued_at, v.opened_at)')}
      ORDER BY (v.queue_status = 'called') DESC, v.queue_number NULLS LAST, v.opened_at LIMIT 12`, [branch, user.id]);
  const seen = await client.query(
    `SELECT COUNT(*)::int AS n FROM visits WHERE branch_id = $1 AND doctor_id = $2 AND queue_status = 'done' AND ${TODAY('opened_at')}`,
    [branch, user.id]);
  const critical = await client.query(
    `SELECT l.id, l.tests, l.verified_at, p.id AS patient_id, p.full_name
       FROM lab_results l JOIN patients p ON p.id = l.patient_id
      WHERE l.branch_id = $1 AND l.critical = true AND l.verified_at > NOW() - INTERVAL '48 hours'
        AND EXISTS (SELECT 1 FROM visits v WHERE v.patient_id = l.patient_id AND v.doctor_id = $2 AND v.opened_at > NOW() - INTERVAL '30 days')
      ORDER BY l.verified_at DESC LIMIT 8`, [branch, user.id]);
  return {
    waiting: queue.rows.map((r) => ({
      visitId: r.id, patientId: r.patient_id, name: r.full_name, queueNumber: r.queue_number, specialty: r.specialty,
      since: r.opened_at, called: r.queue_status === 'called', allergies: r.allergies || []
    })),
    seenToday: seen.rows[0].n,
    critical: critical.rows.map((r) => ({
      id: r.id, patientId: r.patient_id, name: r.full_name, at: r.verified_at,
      tests: (Array.isArray(r.tests) ? r.tests : []).filter((t) => /H|L/i.test(String(t?.flag || ''))).map((t) => `${t.name} ${t.value ?? ''}`.trim()).slice(0, 3)
    }))
  };
}

async function cashier(client, user, branch) {
  const inbox = await client.query(
    `SELECT COUNT(*)::int AS n, MIN(sent_at) AS oldest,
            COALESCE(SUM(GREATEST(COALESCE(patient_share, total) - credited_amount - paid_amount, 0)), 0) AS amount
       FROM invoices WHERE branch_id = $1 AND status = 'sent'`, [branch]);
  const shift = await client.query(
    `SELECT id, opened_at, opening_balance, drawer FROM shifts WHERE user_id = $1 AND status = 'open' ORDER BY id DESC LIMIT 1`, [user.id]);
  const collected = shift.rows[0] ? await client.query(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE kind = 'payment'), 0) AS paid, COALESCE(SUM(amount) FILTER (WHERE kind = 'refund'), 0) AS refunded
       FROM payments WHERE shift_id = $1`, [shift.rows[0].id]).catch(() => ({ rows: [{ paid: 0, refunded: 0 }] })) : null;
  return {
    pending: inbox.rows[0].n, oldestSince: inbox.rows[0].oldest, pendingAmount: n(inbox.rows[0].amount),
    shift: shift.rows[0] ? {
      id: shift.rows[0].id, since: shift.rows[0].opened_at, drawer: shift.rows[0].drawer,
      opening: n(shift.rows[0].opening_balance), collected: n(collected.rows[0].paid), refunded: n(collected.rows[0].refunded)
    } : null
  };
}

async function lab(client, user, branch) {
  const r = await client.query(
    `SELECT (SELECT COUNT(*) FROM clinical_orders WHERE branch_id = $1 AND order_type = 'lab' AND status = 'paid')::int AS awaiting_sample,
            (SELECT COUNT(*) FROM clinical_orders WHERE branch_id = $1 AND order_type = 'lab' AND status = 'in_progress')::int AS in_progress,
            (SELECT COUNT(*) FROM lab_results WHERE branch_id = $1 AND status = 'final' AND verified_at IS NULL)::int AS to_verify,
            (SELECT MIN(ordered_at) FROM clinical_orders WHERE branch_id = $1 AND order_type = 'lab' AND status IN ('paid', 'in_progress')) AS oldest`, [branch]);
  const x = r.rows[0];
  return { awaitingSample: x.awaiting_sample, inProgress: x.in_progress, toVerify: x.to_verify, oldestSince: x.oldest };
}

async function stock(client, user, branch) {
  const low = await client.query(
    `SELECT id, name, quantity, min_stock, unit FROM inventory_items
      WHERE branch_id = $1 AND is_active = true AND quantity <= GREATEST(min_stock, COALESCE(reorder_level, 0))
      ORDER BY (quantity::numeric / NULLIF(GREATEST(min_stock, 1), 0)) NULLS FIRST, name LIMIT 8`, [branch]);
  const expiring = await client.query(
    `SELECT i.name, l.lot_number, l.expiry_date, l.quantity FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id
      WHERE i.branch_id = $1 AND l.quantity > 0 AND l.expiry_date IS NOT NULL AND l.expiry_date <= CURRENT_DATE + 60
      ORDER BY l.expiry_date LIMIT 8`, [branch]);
  return {
    low: low.rows.map((r) => ({ id: r.id, name: r.name, quantity: n(r.quantity), min: n(r.min_stock), unit: r.unit })),
    expiring: expiring.rows.map((r) => ({ name: r.name, lot: r.lot_number, expiry: r.expiry_date, quantity: n(r.quantity) }))
  };
}

async function hr(client, user, branch) {
  const r = await client.query(
    `SELECT (SELECT COUNT(*) FROM leave_requests WHERE branch_id = $1 AND status = 'pending')::int AS leaves,
            (SELECT COUNT(*) FROM employee_loans WHERE branch_id = $1 AND status = 'pending')::int AS loans,
            (SELECT COUNT(*) FROM employee_loans WHERE branch_id = $1 AND status = 'approved')::int AS loans_to_pay,
            (SELECT COUNT(*) FROM payroll_runs WHERE branch_id = $1 AND status = 'draft')::int AS payroll_drafts`, [branch]);
  const x = r.rows[0];
  return { leaves: x.leaves, loans: x.loans, loansToPay: x.loans_to_pay, payrollDrafts: x.payroll_drafts };
}

async function management(client, user, branch) {
  const r = await client.query(
    `SELECT
       (SELECT COUNT(*) FROM visits WHERE branch_id = $1 AND ${TODAY('opened_at')})::int AS visits,
       (SELECT COUNT(*) FROM visits WHERE branch_id = $1 AND status = 'open' AND queue_status = 'waiting' AND ${TODAY('opened_at')})::int AS waiting,
       (SELECT ROUND(AVG(EXTRACT(EPOCH FROM (called_at - opened_at)) / 60))::int FROM visits
         WHERE branch_id = $1 AND called_at IS NOT NULL AND ${TODAY('opened_at')}) AS avg_wait,
       (SELECT COALESCE(SUM(total), 0) FROM invoices WHERE branch_id = $1 AND status IN ('approved', 'partial', 'paid') AND ${TODAY('created_at')}) AS billed,
       (SELECT COALESCE(SUM(amount) FILTER (WHERE kind = 'payment'), 0) - COALESCE(SUM(amount) FILTER (WHERE kind = 'refund'), 0)
          FROM payments WHERE branch_id = $1 AND ${TODAY('created_at')}) AS collected,
       (SELECT COUNT(*) FROM beds WHERE branch_id = $1)::int AS beds,
       (SELECT COUNT(*) FROM beds WHERE branch_id = $1 AND status = 'occupied')::int AS occupied,
       (SELECT COUNT(*) FROM er_tickets WHERE branch_id = $1 AND closed_at IS NULL)::int AS er_active,
       (SELECT COALESCE(SUM(GREATEST(COALESCE(patient_share, total) - credited_amount - paid_amount, 0)), 0) FROM invoices
         WHERE branch_id = $1 AND status IN ('approved', 'partial'))::numeric AS receivable`, [branch]);
  const bySpecialty = await client.query(
    `SELECT COALESCE(v.specialty, 'أخرى') AS name, COUNT(DISTINCT v.id)::int AS visits,
            COALESCE(SUM(i.total) FILTER (WHERE i.status IN ('approved', 'partial', 'paid')), 0) AS revenue
       FROM visits v LEFT JOIN invoices i ON i.visit_id = v.id
      WHERE v.branch_id = $1 AND ${TODAY('v.opened_at')}
      GROUP BY 1 ORDER BY revenue DESC, visits DESC LIMIT 8`, [branch]);
  const queues = await client.query(
    `SELECT COALESCE(specialty, '—') AS name, COUNT(*)::int AS waiting, MIN(opened_at) AS oldest
       FROM visits WHERE branch_id = $1 AND status = 'open' AND queue_status = 'waiting' AND ${TODAY('opened_at')}
      GROUP BY 1 ORDER BY waiting DESC LIMIT 8`, [branch]);
  const x = r.rows[0];
  return {
    visits: x.visits, waiting: x.waiting, avgWaitMinutes: x.avg_wait, billed: n(x.billed), collected: n(x.collected),
    beds: x.beds, occupied: x.occupied, erActive: x.er_active, receivable: n(x.receivable),
    bySpecialty: bySpecialty.rows.map((s) => ({ name: s.name, visits: s.visits, revenue: n(s.revenue) })),
    queues: queues.rows.map((q) => ({ name: q.name, waiting: q.waiting, oldest: q.oldest }))
  };
}

async function approvals(client, user, branch) {
  const r = await client.query(
    `SELECT COUNT(*)::int AS n FROM approval_requests WHERE branch_id = $1 AND status = 'pending'`, [branch]);
  return { pending: r.rows[0].n };
}

const SECTIONS = [
  ['management', ['report:financial', 'report:operational'], management],
  ['clinic', 'emr:write', clinic],
  ['cashier', 'invoice:pay', cashier],
  ['lab', 'lab:result', lab],
  ['stock', 'inventory:read', stock],
  ['hr', 'hr:manage', hr],
  ['approvals', 'approval:act', approvals]
];

async function workspace(user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'مساحة العمل تحتاج قاعدة بيانات', 503);
  const branch = user?.branchId || 1;
  const allowed = SECTIONS.filter(([, perm]) => [].concat(perm).some((p) => can(user, p)));
  return withUserContext(user, async (client) => {
    const out = { user: { name: user.fullName || user.username, roles: user.roles || [] }, at: new Date().toISOString(), sections: [] };
    for (const [key, , load] of allowed) {
      // One failing section must not blank the whole page.
      try { out[key] = await load(client, user, branch); out.sections.push(key); }
      catch (err) { out[key] = { error: true }; out.sections.push(key); }
    }
    return out;
  });
}

module.exports = { workspace };
