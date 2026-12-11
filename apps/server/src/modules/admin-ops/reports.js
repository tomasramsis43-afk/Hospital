/**
 * Indicators for each administrative area over a period of Cairo calendar days (default: the last 30).
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { getPool } = require('../../core/db/pool');
const { guard, branchOf, requireDb, validDate, bad } = require('./engine');

const TODAY = "(now() AT TIME ZONE 'Africa/Cairo')::date";
const day = (col) => `(${col} AT TIME ZONE 'Africa/Cairo')::date`;
const num = (v) => (v == null ? null : Number(v));
const cairo = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + offset * 86400000));

function period(query) {
  const to = query.to || cairo();
  const from = query.from || cairo(-29);
  if (!validDate(from) || !validDate(to)) throw bad('الفترة غير صحيحة');
  if (from > to) throw bad('بداية الفترة بعد نهايتها');
  return { from, to };
}

const one = async (sql, params) => (await getPool().query(sql, params)).rows[0];
const many = async (sql, params) => (await getPool().query(sql, params)).rows;
const numify = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v]));

const AREAS = {
  async maintenance(b, p) {
    const args = [b, p.from, p.to];
    const [wo, byCat, pm, dueSoon, open] = await Promise.all([
      one(`SELECT count(*) FILTER (WHERE ${day('reported_at')} BETWEEN $2 AND $3)::int AS reported,
                  count(*) FILTER (WHERE ${day('completed_at')} BETWEEN $2 AND $3)::int AS completed,
                  count(*) FILTER (WHERE status IN ('open','assigned','in_progress','on_hold'))::int AS open_now,
                  count(*) FILTER (WHERE status IN ('open','assigned','in_progress','on_hold') AND priority = 'urgent')::int AS urgent_open,
                  ROUND(AVG(EXTRACT(EPOCH FROM (COALESCE(started_at, assigned_at) - reported_at)) / 60) FILTER (WHERE ${day('reported_at')} BETWEEN $2 AND $3)) AS avg_response_min,
                  ROUND(AVG(EXTRACT(EPOCH FROM (completed_at - COALESCE(started_at, reported_at))) / 60) FILTER (WHERE ${day('completed_at')} BETWEEN $2 AND $3)) AS avg_repair_min,
                  COALESCE(SUM(cost) FILTER (WHERE ${day('completed_at')} BETWEEN $2 AND $3), 0) AS cost
             FROM work_orders WHERE branch_id = $1`, args),
      many(`SELECT category, count(*)::int AS count,
                   ROUND(AVG(EXTRACT(EPOCH FROM (completed_at - COALESCE(started_at, reported_at))) / 60)) AS avg_repair_min
              FROM work_orders WHERE branch_id = $1 AND ${day('reported_at')} BETWEEN $2 AND $3 GROUP BY category ORDER BY 2 DESC`, args),
      // Due in the period: done (on time or late) plus still not done and already past due.
      one(`SELECT (SELECT count(*) FROM pm_executions e WHERE e.branch_id = $1 AND e.due_date BETWEEN $2 AND $3)::int AS done,
                  (SELECT count(*) FROM pm_executions e WHERE e.branch_id = $1 AND e.due_date BETWEEN $2 AND $3 AND e.on_time)::int AS on_time,
                  (SELECT count(*) FROM pm_plans pl WHERE pl.branch_id = $1 AND pl.is_active AND pl.next_due BETWEEN $2 AND LEAST($3::date, ${TODAY} - 1))::int AS missed,
                  (SELECT count(*) FROM pm_plans pl WHERE pl.branch_id = $1 AND pl.is_active AND pl.next_due < ${TODAY})::int AS overdue_now`, args),
      one(`SELECT count(*)::int AS n FROM pm_plans WHERE branch_id = $1 AND is_active AND next_due BETWEEN ${TODAY} AND ${TODAY} + 7`, [b]),
      many(`SELECT number, title, priority, status, location, reported_at FROM work_orders
             WHERE branch_id = $1 AND status IN ('open','assigned','in_progress','on_hold')
             ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, reported_at LIMIT 50`, [b])
    ]);
    const due = pm.done + pm.missed;
    return {
      workOrders: numify(wo), byCategory: byCat.map(numify), open,
      pm: { due, done: pm.done, onTime: pm.on_time, missed: pm.missed, overdueNow: pm.overdue_now, dueNext7: dueSoon.n,
        compliancePct: due ? Math.round((pm.on_time / due) * 1000) / 10 : null }
    };
  },

  async complaints(b, p) {
    const args = [b, p.from, p.to];
    const inP = `branch_id = $1 AND ${day('received_at')} BETWEEN $2 AND $3`;
    const [k, byCat, byDept, open] = await Promise.all([
      one(`SELECT count(*) FILTER (WHERE kind = 'complaint')::int AS complaints,
                  count(*) FILTER (WHERE kind = 'suggestion')::int AS suggestions,
                  count(*) FILTER (WHERE kind = 'praise')::int AS praise,
                  count(*) FILTER (WHERE kind = 'complaint' AND resolved_at IS NOT NULL)::int AS resolved,
                  count(*) FILTER (WHERE kind = 'complaint' AND resolved_at IS NOT NULL AND resolved_at - received_at <= interval '72 hours')::int AS resolved_in_sla,
                  ROUND((AVG(EXTRACT(EPOCH FROM (resolved_at - received_at)) / 3600) FILTER (WHERE kind = 'complaint'))::numeric, 1) AS avg_resolution_hours,
                  ROUND(AVG(satisfaction)::numeric, 1) AS avg_satisfaction
             FROM complaints WHERE ${inP}`, args),
      many(`SELECT category, count(*)::int AS count FROM complaints WHERE ${inP} AND kind = 'complaint' GROUP BY 1 ORDER BY 2 DESC`, args),
      many(`SELECT COALESCE(d.name_ar, 'غير محدد') AS department, count(*)::int AS count
              FROM complaints c LEFT JOIN departments d ON d.id = c.department_id
             WHERE c.branch_id = $1 AND ${day('c.received_at')} BETWEEN $2 AND $3 AND c.kind = 'complaint' GROUP BY 1 ORDER BY 2 DESC LIMIT 15`, args),
      one(`SELECT count(*)::int AS open, count(*) FILTER (WHERE now() - received_at > interval '72 hours')::int AS overdue
             FROM complaints WHERE branch_id = $1 AND status IN ('new','assigned') AND kind = 'complaint'`, [b])
    ]);
    return { ...numify(k), slaPct: k.resolved ? Math.round((k.resolved_in_sla / k.resolved) * 1000) / 10 : null,
      byCategory: byCat, byDepartment: byDept, openNow: open.open, overdueNow: open.overdue };
  },

  async security(b, p) {
    const args = [b, p.from, p.to];
    const [v, byPurpose, inc, byType] = await Promise.all([
      one(`SELECT count(*) FILTER (WHERE ${day('check_in_at')} BETWEEN $2 AND $3)::int AS visitors,
                  count(*) FILTER (WHERE status = 'in')::int AS inside_now,
                  count(*) FILTER (WHERE status = 'in' AND now() - check_in_at > interval '12 hours')::int AS inside_over_12h
             FROM visitor_log WHERE branch_id = $1`, args),
      many(`SELECT purpose, count(*)::int AS count FROM visitor_log WHERE branch_id = $1 AND ${day('check_in_at')} BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, args),
      one(`SELECT count(*) FILTER (WHERE ${day('occurred_at')} BETWEEN $2 AND $3)::int AS incidents,
                  count(*) FILTER (WHERE ${day('occurred_at')} BETWEEN $2 AND $3 AND severity = 'major')::int AS major,
                  count(*) FILTER (WHERE status <> 'closed')::int AS open_now
             FROM security_incidents WHERE branch_id = $1`, args),
      many(`SELECT type, count(*)::int AS count FROM security_incidents WHERE branch_id = $1 AND ${day('occurred_at')} BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, args)
    ]);
    return { visitors: v, byPurpose, incidents: inc, byType };
  },

  async compliance(b) {
    const [lic, con, ev, fin] = await Promise.all([
      many(`SELECT id, name, authority, to_char(expiry_date, 'YYYY-MM-DD') AS expiry_date, expiry_date - ${TODAY} AS days_left, renewal_status
              FROM facility_licenses WHERE branch_id = $1 AND expiry_date - ${TODAY} <= renewal_lead_days ORDER BY expiry_date`, [b]),
      many(`SELECT id, vendor, service, to_char(end_date, 'YYYY-MM-DD') AS end_date, end_date - ${TODAY} AS days_left, auto_renew
              FROM service_contracts WHERE branch_id = $1 AND status = 'active' AND end_date - ${TODAY} <= renewal_notice_days ORDER BY end_date`, [b]),
      many(`SELECT c.vendor, c.service, ROUND(AVG(e.score)) AS avg_score, COALESCE(SUM(e.sla_breaches), 0)::int AS breaches, COALESCE(SUM(e.penalty), 0) AS penalties
              FROM service_contracts c JOIN contract_evaluations e ON e.contract_id = c.id
             WHERE c.branch_id = $1 AND e.period_month >= date_trunc('month', ${TODAY}) - interval '6 months'
             GROUP BY c.id ORDER BY 3`, [b]),
      one(`SELECT count(*) FILTER (WHERE status <> 'closed')::int AS open,
                  count(*) FILTER (WHERE status <> 'closed' AND due_date < ${TODAY})::int AS overdue,
                  count(*) FILTER (WHERE status <> 'closed' AND severity = 'major')::int AS major_open
             FROM inspection_findings WHERE branch_id = $1`, [b])
    ]);
    return {
      licenses: lic.map(numify), expiredLicenses: lic.filter((l) => Number(l.days_left) < 0).length,
      contracts: con.map(numify), evaluations: ev.map(numify), findings: fin
    };
  },

  async hotel(b, p) {
    const args = [b, p.from, p.to];
    const [meals, byMeal, byDiet, laundry, linen, cleaning, waste, pest] = await Promise.all([
      one(`SELECT COALESCE(SUM(meals_count), 0)::int AS meals, COALESCE(SUM(wasted_count), 0)::int AS wasted,
                  COALESCE(SUM(meals_count * unit_cost), 0) AS cost,
                  COALESCE(SUM(meals_count) FILTER (WHERE recipient = 'patients'), 0)::int AS patient_meals
             FROM kitchen_meals WHERE branch_id = $1 AND served_on BETWEEN $2 AND $3`, args),
      many(`SELECT meal, SUM(meals_count)::int AS count, SUM(meals_count * unit_cost) AS cost FROM kitchen_meals
             WHERE branch_id = $1 AND served_on BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, args),
      many(`SELECT diet, SUM(meals_count)::int AS count FROM kitchen_meals WHERE branch_id = $1 AND served_on BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, args),
      one(`SELECT COALESCE(SUM(sent_qty), 0)::int AS sent, COALESCE(SUM(returned_qty), 0)::int AS returned,
                  COALESCE(SUM(damaged_qty), 0)::int AS damaged, COALESCE(SUM(lost_qty), 0)::int AS lost,
                  (SELECT count(*) FROM laundry_batches x WHERE x.branch_id = $1 AND x.status = 'sent')::int AS pending_batches
             FROM laundry_batches WHERE branch_id = $1 AND sent_on BETWEEN $2 AND $3`, args),
      many(`SELECT DISTINCT ON (item, department_id) item, (SELECT name_ar FROM departments d WHERE d.id = s.department_id) AS department,
                   quantity, par_level, to_char(counted_on, 'YYYY-MM-DD') AS counted_on
              FROM linen_stock s WHERE branch_id = $1 ORDER BY item, department_id, counted_on DESC, id DESC`, [b]),
      one(`SELECT count(*)::int AS scheduled, count(*) FILTER (WHERE status = 'done')::int AS done,
                  count(*) FILTER (WHERE status = 'missed' OR (status = 'scheduled' AND scheduled_at < now() - interval '2 hours'))::int AS missed,
                  ROUND(AVG(score)::numeric, 1) AS avg_score
             FROM cleaning_rounds WHERE branch_id = $1 AND ${day('scheduled_at')} BETWEEN $2 AND $3`, args),
      many(`SELECT waste_type, SUM(weight_kg) AS kg, COALESCE(SUM(cost), 0) AS cost FROM waste_records
             WHERE branch_id = $1 AND recorded_on BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, args),
      one(`SELECT to_char(max(visit_on), 'YYYY-MM-DD') AS last_visit,
                  (SELECT to_char(min(next_visit), 'YYYY-MM-DD') FROM pest_control_visits x WHERE x.branch_id = $1 AND x.next_visit >= ${TODAY}) AS next_visit
             FROM pest_control_visits WHERE branch_id = $1`, [b])
    ]);
    const m = numify(meals);
    const l = numify(laundry);
    const c = numify(cleaning);
    return {
      meals: { ...m, wastePct: m.meals ? Math.round((m.wasted / m.meals) * 1000) / 10 : null, byMeal: byMeal.map(numify), byDiet },
      laundry: { ...l, lossPct: l.sent ? Math.round((l.lost / l.sent) * 1000) / 10 : null, linen: linen.map(numify) },
      cleaning: { ...c, compliancePct: c.scheduled ? Math.round((c.done / c.scheduled) * 1000) / 10 : null },
      waste: waste.map(numify), pest
    };
  },

  async fleet(b, p) {
    const args = [b, p.from, p.to];
    const [trips, byPurpose, fuel, maint, viol, docs, byVehicle] = await Promise.all([
      one(`SELECT count(*)::int AS trips, COALESCE(SUM(end_km - start_km), 0)::int AS km,
                  count(*) FILTER (WHERE purpose IN ('patient_transfer','emergency'))::int AS patient_trips,
                  (SELECT count(*) FROM vehicle_trips x WHERE x.branch_id = $1 AND x.status = 'open')::int AS on_road
             FROM vehicle_trips WHERE branch_id = $1 AND ${day('departed_at')} BETWEEN $2 AND $3`, args),
      many(`SELECT purpose, count(*)::int AS count FROM vehicle_trips WHERE branch_id = $1 AND ${day('departed_at')} BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, args),
      one(`SELECT COALESCE(SUM(liters), 0) AS liters, COALESCE(SUM(amount), 0) AS amount FROM fuel_logs WHERE branch_id = $1 AND filled_on BETWEEN $2 AND $3`, args),
      one(`SELECT count(*)::int AS jobs, COALESCE(SUM(cost), 0) AS cost FROM vehicle_maintenance WHERE branch_id = $1 AND done_on BETWEEN $2 AND $3`, args),
      one(`SELECT count(*) FILTER (WHERE NOT paid)::int AS unpaid, COALESCE(SUM(amount) FILTER (WHERE NOT paid), 0) AS unpaid_amount,
                  count(*) FILTER (WHERE violated_on BETWEEN $2 AND $3)::int AS in_period
             FROM traffic_violations WHERE branch_id = $1`, args),
      many(`SELECT plate, type, to_char(license_expiry, 'YYYY-MM-DD') AS license_expiry, to_char(insurance_expiry, 'YYYY-MM-DD') AS insurance_expiry,
                   LEAST(license_expiry, insurance_expiry) - ${TODAY} AS days_left
              FROM vehicles WHERE branch_id = $1 AND status <> 'out_of_service'
               AND (license_expiry <= ${TODAY} + 30 OR insurance_expiry <= ${TODAY} + 30) ORDER BY 5`, [b]),
      many(`SELECT v.plate, v.type, v.status,
                   (SELECT count(*) FROM vehicle_trips t WHERE t.vehicle_id = v.id AND ${day('t.departed_at')} BETWEEN $2 AND $3)::int AS trips,
                   (SELECT COALESCE(SUM(t.end_km - t.start_km), 0) FROM vehicle_trips t WHERE t.vehicle_id = v.id AND ${day('t.departed_at')} BETWEEN $2 AND $3)::int AS km,
                   (SELECT COALESCE(SUM(f.liters), 0) FROM fuel_logs f WHERE f.vehicle_id = v.id AND f.filled_on BETWEEN $2 AND $3) AS liters,
                   (SELECT COALESCE(SUM(f.amount), 0) FROM fuel_logs f WHERE f.vehicle_id = v.id AND f.filled_on BETWEEN $2 AND $3)
                   + (SELECT COALESCE(SUM(m.cost), 0) FROM vehicle_maintenance m WHERE m.vehicle_id = v.id AND m.done_on BETWEEN $2 AND $3) AS running_cost
              FROM vehicles v WHERE v.branch_id = $1 ORDER BY v.plate`, args)
    ]);
    return { trips: numify(trips), byPurpose, fuel: numify(fuel), maintenance: numify(maint), violations: numify(viol), documents: docs.map(numify),
      byVehicle: byVehicle.map((r) => ({ ...numify(r), kmPerLiter: Number(r.liters) > 0 ? Math.round((r.km / Number(r.liters)) * 10) / 10 : null })) };
  },

  async utilities(b) {
    const rows = await many(
      `SELECT utility, to_char(period_month, 'YYYY-MM') AS month, SUM(consumption) AS consumption, SUM(amount) AS amount,
              count(*) FILTER (WHERE NOT paid)::int AS unpaid
         FROM utility_bills WHERE branch_id = $1 AND period_month >= date_trunc('month', ${TODAY}) - interval '24 months'
        GROUP BY 1, 2 ORDER BY 1, 2`, [b]);
    const unpaid = await many(
      `SELECT utility, meter, to_char(period_month, 'YYYY-MM') AS month, amount, to_char(due_date, 'YYYY-MM-DD') AS due_date, due_date - ${TODAY} AS days_left
         FROM utility_bills WHERE branch_id = $1 AND NOT paid ORDER BY due_date NULLS LAST LIMIT 50`, [b]);
    const by = {};
    for (const r of rows) (by[r.utility] = by[r.utility] || []).push({ month: r.month, consumption: num(r.consumption), amount: num(r.amount) });
    const summary = Object.entries(by).map(([utility, series]) => {
      const last = series[series.length - 1];
      const prev = series.find((s) => s.month === shiftMonth(last.month, -1));
      const lastYear = series.find((s) => s.month === shiftMonth(last.month, -12));
      const pct = (a, z) => (z && z.consumption ? Math.round(((a.consumption - z.consumption) / z.consumption) * 1000) / 10 : null);
      return { utility, month: last.month, consumption: last.consumption, amount: last.amount,
        vsPrevPct: pct(last, prev), vsLastYearPct: pct(last, lastYear), series: series.slice(-12) };
    });
    return { summary, unpaid: unpaid.map(numify) };
  },

  async assets(b) {
    const [byCat, totals, lastDep, unposted, custody] = await Promise.all([
      many(`SELECT category, count(*)::int AS count, SUM(cost) AS cost,
                   SUM((SELECT COALESCE(SUM(d.amount), 0) FROM asset_depreciation d WHERE d.asset_id = a.id)) AS accumulated
              FROM fixed_assets a WHERE branch_id = $1 AND status = 'in_service' GROUP BY 1 ORDER BY 3 DESC`, [b]),
      one(`SELECT count(*) FILTER (WHERE status = 'disposed')::int AS disposed,
                  count(*) FILTER (WHERE status = 'in_service' AND custodian_id IS NULL)::int AS without_custodian
             FROM fixed_assets WHERE branch_id = $1`, [b]),
      one(`SELECT to_char(max(period_month), 'YYYY-MM') AS month FROM asset_depreciation WHERE branch_id = $1`, [b]),
      one(`SELECT count(*)::int AS n, COALESCE(SUM(cost), 0) AS cost FROM fixed_assets WHERE branch_id = $1 AND status = 'in_service' AND acquisition_journal_id IS NULL`, [b]),
      many(`SELECT e.full_name AS custodian, count(*)::int AS assets, SUM(a.cost) AS cost
              FROM fixed_assets a JOIN employees e ON e.id = a.custodian_id
             WHERE a.branch_id = $1 AND a.status = 'in_service' GROUP BY 1 ORDER BY 3 DESC LIMIT 30`, [b])
    ]);
    const cats = byCat.map((r) => ({ ...numify(r), bookValue: Number(r.cost) - Number(r.accumulated) }));
    const sum = (k) => cats.reduce((s, r) => s + Number(r[k]), 0);
    return { byCategory: cats, count: sum('count'), cost: sum('cost'), accumulated: sum('accumulated'), bookValue: sum('bookValue'),
      ...totals, lastDepreciation: lastDep.month, unposted: numify(unposted), custody: custody.map(numify) };
  },

  async purchasing(b, p) {
    const args = [b, p.from, p.to];
    const [turn, byDept, aging, consumption, consByCat, petty] = await Promise.all([
      // Request → first purchase order → first goods receipt, in days.
      one(`WITH r AS (
             SELECT pr.id, pr.created_at,
                    (SELECT min(po.created_at) FROM purchase_orders po WHERE po.request_id = pr.id) AS po_at,
                    (SELECT min(COALESCE(g.received_at, g.created_at)) FROM purchase_orders po JOIN goods_receipts g ON g.order_id = po.id WHERE po.request_id = pr.id) AS grn_at
               FROM purchase_requests pr WHERE pr.branch_id = $1 AND ${day('pr.created_at')} BETWEEN $2 AND $3)
           SELECT count(*)::int AS requests, count(po_at)::int AS ordered, count(grn_at)::int AS received,
                  ROUND((AVG(EXTRACT(EPOCH FROM (po_at - created_at)) / 86400))::numeric, 1) AS avg_days_to_order,
                  ROUND((AVG(EXTRACT(EPOCH FROM (grn_at - po_at)) / 86400))::numeric, 1) AS avg_days_to_receive,
                  ROUND((AVG(EXTRACT(EPOCH FROM (grn_at - created_at)) / 86400))::numeric, 1) AS avg_days_total
             FROM r`, args),
      many(`SELECT COALESCE(d.name_ar, 'غير محدد') AS department, count(*)::int AS requests,
                   ROUND((AVG(EXTRACT(EPOCH FROM ((SELECT min(po.created_at) FROM purchase_orders po WHERE po.request_id = pr.id) - pr.created_at)) / 86400))::numeric, 1) AS avg_days_to_order
              FROM purchase_requests pr LEFT JOIN departments d ON d.id = pr.department_id
             WHERE pr.branch_id = $1 AND ${day('pr.created_at')} BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, args),
      one(`SELECT count(*) FILTER (WHERE now() - created_at <= interval '3 days')::int AS d0_3,
                  count(*) FILTER (WHERE now() - created_at > interval '3 days' AND now() - created_at <= interval '7 days')::int AS d4_7,
                  count(*) FILTER (WHERE now() - created_at > interval '7 days' AND now() - created_at <= interval '14 days')::int AS d8_14,
                  count(*) FILTER (WHERE now() - created_at > interval '14 days')::int AS d15_plus
             FROM purchase_requests pr WHERE branch_id = $1
              AND status IN ('draft','submitted','pending_approval','approved')
              AND NOT EXISTS (SELECT 1 FROM purchase_orders po WHERE po.request_id = pr.id)`, [b]),
      many(`SELECT d.name_ar AS department, count(*)::int AS issues, SUM(s.value) AS value
              FROM department_supply_issues s JOIN departments d ON d.id = s.department_id
             WHERE s.branch_id = $1 AND s.issued_on BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 3 DESC`, args),
      many(`SELECT i.category, SUM(s.value) AS value FROM department_supply_issues s JOIN inventory_items i ON i.id = s.item_id
             WHERE s.branch_id = $1 AND s.issued_on BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, args),
      many(`SELECT f.id, f.name, f.limit_amount, (SELECT full_name FROM employees e WHERE e.id = f.custodian_id) AS custodian,
                   COALESCE(SUM(CASE x.kind WHEN 'issue' THEN x.amount ELSE -x.amount END), 0) AS cash_on_hand,
                   COALESCE(SUM(x.amount) FILTER (WHERE x.kind = 'expense' AND NOT x.settled), 0) AS pending,
                   min(x.entry_on) FILTER (WHERE x.kind = 'expense' AND NOT x.settled) AS oldest_pending
              FROM petty_cash_funds f LEFT JOIN petty_cash_entries x ON x.fund_id = f.id
             WHERE f.branch_id = $1 AND f.status = 'active' GROUP BY f.id ORDER BY f.name`, [b])
    ]);
    return { turnaround: numify(turn), byDepartment: byDept.map(numify), openAging: aging, consumption: consumption.map(numify),
      consumptionByCategory: consByCat.map(numify), pettyCash: petty.map((r) => ({ ...numify(r), oldest_pending: r.oldest_pending ? new Date(r.oldest_pending).toISOString().slice(0, 10) : null })) };
  },

  async transactions(b, p) {
    const args = [b, p.from, p.to];
    const [t, holding, byType] = await Promise.all([
      one(`SELECT count(*) FILTER (WHERE ${day('opened_at')} BETWEEN $2 AND $3)::int AS opened,
                  count(*) FILTER (WHERE ${day('completed_at')} BETWEEN $2 AND $3)::int AS completed,
                  ROUND((AVG(EXTRACT(EPOCH FROM (completed_at - opened_at)) / 3600) FILTER (WHERE ${day('completed_at')} BETWEEN $2 AND $3))::numeric, 1) AS avg_hours,
                  count(*) FILTER (WHERE status = 'open')::int AS open_now,
                  count(*) FILTER (WHERE status = 'open' AND due_date < ${TODAY})::int AS overdue_now
             FROM dept_transactions WHERE branch_id = $1`, args),
      // Where open transactions wait now, and for how long since they arrived there.
      many(`SELECT d.name_ar AS department, count(*)::int AS open,
                   ROUND((AVG(EXTRACT(EPOCH FROM (now() - (SELECT max(m.moved_at) FROM dept_transaction_moves m WHERE m.transaction_id = t.id))) / 3600))::numeric, 1) AS avg_wait_hours
              FROM dept_transactions t JOIN departments d ON d.id = t.current_department_id
             WHERE t.branch_id = $1 AND t.status = 'open' GROUP BY 1 ORDER BY 3 DESC NULLS LAST`, [b]),
      many(`SELECT type, count(*)::int AS count,
                   ROUND((AVG(EXTRACT(EPOCH FROM (completed_at - opened_at)) / 3600))::numeric, 1) AS avg_hours
              FROM dept_transactions WHERE branch_id = $1 AND ${day('opened_at')} BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, args)
    ]);
    return { ...numify(t), holding: holding.map(numify), byType: byType.map(numify) };
  },

  /** Speed of admission from the emergency room, and of discharge once the final bill is asked for. */
  async admissions(b, p) {
    const args = [b, p.from, p.to];
    const [adm, disch, byWard] = await Promise.all([
      one(`SELECT count(*)::int AS admissions,
                  count(*) FILTER (WHERE er.created_at IS NOT NULL)::int AS from_er,
                  ROUND((AVG(EXTRACT(EPOCH FROM (a.admitted_at - er.created_at)) / 60))::numeric) AS avg_er_to_bed_min
             FROM admissions a
             LEFT JOIN LATERAL (SELECT t.created_at FROM er_tickets t
                                 WHERE t.patient_id = a.patient_id AND t.branch_id = a.branch_id
                                   AND t.created_at <= a.admitted_at AND t.created_at > a.admitted_at - interval '24 hours'
                                 ORDER BY t.created_at DESC LIMIT 1) er ON true
            WHERE a.branch_id = $1 AND ${day('a.admitted_at')} BETWEEN $2 AND $3`, args),
      one(`SELECT count(*)::int AS discharges,
                  ROUND((AVG(EXTRACT(EPOCH FROM (discharged_at - admitted_at)) / 86400))::numeric, 1) AS avg_stay_days,
                  ROUND((AVG(EXTRACT(EPOCH FROM (discharged_at - final_invoice_requested_at)) / 60) FILTER (WHERE final_invoice_requested_at IS NOT NULL))::numeric) AS avg_bill_to_exit_min,
                  count(*) FILTER (WHERE (discharged_at AT TIME ZONE 'Africa/Cairo')::time < '12:00')::int AS before_noon
             FROM admissions WHERE branch_id = $1 AND status = 'discharged' AND ${day('discharged_at')} BETWEEN $2 AND $3`, args),
      many(`SELECT ward, count(*)::int AS discharges, ROUND((AVG(EXTRACT(EPOCH FROM (discharged_at - admitted_at)) / 86400))::numeric, 1) AS avg_stay_days
              FROM admissions WHERE branch_id = $1 AND status = 'discharged' AND ${day('discharged_at')} BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, args)
    ]);
    const d = numify(disch);
    return { admissions: numify(adm), discharges: { ...d, beforeNoonPct: d.discharges ? Math.round((d.before_noon / d.discharges) * 1000) / 10 : null }, byWard: byWard.map(numify) };
  }
};

function shiftMonth(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

const AREA_PERMS = {
  maintenance: ['workorder:manage', 'admin_ops:read'], complaints: ['complaint:manage', 'admin_ops:read'],
  security: ['security:manage', 'admin_ops:read'], compliance: ['compliance:manage', 'admin_ops:read'],
  hotel: ['hotel:manage', 'admin_ops:read'], fleet: ['fleet:manage', 'admin_ops:read'], utilities: ['utility:manage', 'admin_ops:read'],
  assets: ['asset:manage', 'asset:dispose', 'accounting:manage', 'admin_ops:read'],
  purchasing: ['admin_ops:read', 'pettycash:manage', 'supply:issue'], transactions: ['transaction:create', 'admin_ops:read'],
  admissions: ['admin_ops:read', 'report:operational']
};

async function report(area, query, user) {
  requireDb();
  if (!Object.prototype.hasOwnProperty.call(AREAS, area)) throw new AppError(ErrorCodes.NOT_FOUND, 'التقرير غير موجود', 404);
  guard(user, AREA_PERMS[area]);
  const p = period(query || {});
  return { area, ...p, generatedAt: new Date().toISOString(), ...(await AREAS[area](branchOf(user), p)) };
}

module.exports = { report, AREAS, AREA_PERMS, period };
