/**
 * Doctor account statement (كشف حساب الطبيب)
 * - Every invoice item of a visit that belongs to a doctor creates a share line (pending).
 *   Share per item: line override -> doctor+service -> doctor default percent -> the service's own share
 *   -> department / general percent from settings (lab, radiology and pharmacy excluded from defaults).
 *   No configured share anywhere = no line.
 * - The share becomes DUE only as the patient pays: released = share x min(1, paid / patient due).
 *   A refund lowers `paid`, so the released part is reversed automatically. A voided or returned
 *   invoice has nothing paid, so its lines stay pending and never reach the balance.
 * - Payouts go through the treasury expense cycle (request -> accountant approval) and are
 *   recorded here when approved. A payout can never exceed the doctor's balance.
 * - Journal: release  Dr 4100 service revenue / Cr 2440 doctors payable (reversed on refund)
 *            payout   Dr 2440 / Cr cash (posted by the cashbox on approval)
 *            bonus    Dr 5200 / Cr 2440      deduction Dr 2440 / Cr 4300
 * - The account entries are append-only: corrections are new entries. Where an entry is SHOWN is not:
 *   - a reversal (refund, void, doctor change) and the share it takes back leave the statement together
 *     for the "removed operations" box (statement_box = 'removed'), where they show as a pair (+/-);
 *     a release bigger than what is taken back is split in two so exactly that part moves;
 *   - the finance director can cancel the share of a service the patient paid for but never received:
 *     the share and its cancellation go to the "services not provided" box and the money goes back to
 *     the hospital's revenue (Dr 2440 / Cr 4100); undo there brings it back ('restored' pair, hidden).
 *   Each box adds up to zero, so the balance is the same with or without them.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const ledger = require('../ledger/ledger.service');

const PAYABLE = '2440';
const PROVIDERS_PAYABLE = '2450';
const branchOf = (user) => user?.branchId || 1;
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'كشف حساب الطبيب يحتاج قاعدة بيانات', 503);
}
const isoDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

// ---------- accrual: share lines created with the invoice items ----------

// The share that applies to a line: override on this line -> doctor+service -> doctor default -> the service's own
// -> the hospital's percentage for the department. The two automatic percentages (doctor default, hospital)
// never apply to lab, radiology or pharmacy; a share set on purpose for one of their services still does.
const SHARE_RULE = (employee, service, override) => `
  SELECT t, v FROM (
    ${override}
    SELECT 1 AS pri, d.share_type::text AS t, d.share_value AS v
      FROM doctor_service_shares d WHERE d.employee_id = ${employee} AND d.service_id = ${service}
    UNION ALL
    SELECT 2, 'percent', e.doctor_default_share_percent FROM employees e
     JOIN services sd ON sd.id = ${service} AND NOT doctor_share_excluded(sd.category)
     WHERE e.id = ${employee} AND e.doctor_default_share_percent IS NOT NULL
    UNION ALL
    SELECT 3, s.doctor_share_type::text, s.doctor_share_value FROM services s
     WHERE s.id = ${service} AND s.doctor_share_type IS NOT NULL
    UNION ALL
    SELECT 4, 'percent', doctor_share_percent(sh.category) FROM services sh
     WHERE sh.id = ${service} AND doctor_share_percent(sh.category) > 0
  ) c ORDER BY pri LIMIT 1`;

// The doctor of a visit: the one chosen at reception, else the ER ticket's doctor (an ER stay opens
// its own visit without one), else the attending doctor of the admission.
const visitDoctor = async (client, visitId) => {
  const { rows: [r] } = await client.query(
    `SELECT COALESCE(v.doctor_employee_id,
              (SELECT e.id FROM employees e WHERE e.user_id = v.doctor_id AND e.is_doctor LIMIT 1),
              (SELECT COALESCE(t.doctor_employee_id,
                        (SELECT e.id FROM employees e WHERE e.user_id = t.doctor_id AND e.is_doctor LIMIT 1))
                 FROM er_tickets t WHERE t.visit_id = v.id AND (t.doctor_employee_id IS NOT NULL OR t.doctor_id IS NOT NULL)
                ORDER BY t.id DESC LIMIT 1),
              (SELECT COALESCE(a.doctor_employee_id,
                        (SELECT e.id FROM employees e WHERE e.user_id = a.attending_doctor_id AND e.is_doctor LIMIT 1))
                 FROM admissions a WHERE a.visit_id = v.id AND (a.doctor_employee_id IS NOT NULL OR a.attending_doctor_id IS NOT NULL)
                ORDER BY a.id DESC LIMIT 1)) AS employee_id
       FROM visits v WHERE v.id = $1`, [visitId]);
  return r?.employee_id || null;
};

/** What the doctor gives up when he waives his share of a line (cost of an external provider comes off first). */
async function waivedShare(client, { employeeId, serviceId, amount, quantity, cost }) {
  const { rows: [r] } = await client.query(
    `SELECT LEAST(b.base, CASE WHEN p.t = 'percent' THEN round(b.base * p.v / 100, 2) ELSE round(p.v * $4::int, 2) END) AS share
       FROM (SELECT GREATEST(0, $3::numeric * $4::int - $5::numeric) AS base) b
      CROSS JOIN LATERAL (${SHARE_RULE('$1::int', '$2::int', '')}) p`,
    [employeeId, serviceId, amount, quantity, cost]);
  return Number(r?.share || 0);
}

/**
 * Make the share lines of an invoice match its items. Runs when items are written and again when the
 * accounts desk sets a provider, cost or share on a line. A line still waiting for its provider earns
 * nothing yet; a waived line never does. Money already released above the new share is reversed.
 */
async function syncInvoiceLines(client, invoiceId, user = null) {
  const { rows: [inv] } = await client.query('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
  const fallback = inv.visit_id ? await visitDoctor(client, inv.visit_id) : null;
  const { rows: wanted } = await client.query(
    `SELECT ii.id AS item_id, d.employee_id, ii.service_id, ii.description, b.base, p.t, p.v,
            LEAST(b.base, CASE WHEN p.t = 'percent' THEN round(b.base * p.v / 100, 2) ELSE round(p.v * ii.quantity, 2) END) AS share
       FROM invoice_items ii
       JOIN invoices inv ON inv.id = ii.invoice_id
      CROSS JOIN LATERAL (SELECT CASE
        WHEN ii.doctor_user_id IS NOT NULL
          THEN (SELECT e.id FROM employees e WHERE e.user_id = ii.doctor_user_id AND e.is_doctor LIMIT 1)
        ELSE COALESCE(ii.doctor_employee_id, $2::int) END AS employee_id) d
       JOIN employees doc ON doc.id = d.employee_id AND doc.is_doctor
      CROSS JOIN LATERAL (SELECT GREATEST(0, round(ii.amount * ii.quantity * (100 - COALESCE(inv.discount_percent, 0)) / 100, 2)
                            - COALESCE(ii.external_cost, 0)) AS base) b
      CROSS JOIN LATERAL (${SHARE_RULE('d.employee_id', 'ii.service_id',
        `SELECT 0 AS pri, ii.share_override_type::text AS t, ii.share_override_value AS v WHERE ii.share_override_type IS NOT NULL
    UNION ALL`)}) p
      WHERE ii.invoice_id = $1 AND ii.service_id IS NOT NULL AND NOT ii.needs_provider AND NOT ii.doctor_waived
        AND ii.revenue_to <> 'hospital'`,
    [invoiceId, fallback]);
  const keep = wanted.map((w) => w.item_id);
  await client.query(
    'DELETE FROM doctor_share_lines WHERE invoice_id = $1 AND released_amount = 0 AND NOT (invoice_item_id = ANY($2::int[])) AND NOT EXISTS (SELECT 1 FROM doctor_account_entries a WHERE a.line_id = doctor_share_lines.id)',
    [invoiceId, keep]);
  const { rows: existing } = await client.query('SELECT * FROM doctor_share_lines WHERE invoice_id = $1 FOR UPDATE', [invoiceId]);
  for (const line of existing) {
    const next = wanted.find((w) => w.item_id === line.invoice_item_id);
    const share = next ? Number(next.share) : 0;
    // Another doctor now: what the old one was released goes back from his account; the new one earns it
    // again below, as the patient's payments allow.
    const target = line.cancelled_at || (next && next.employee_id !== line.employee_id) ? 0 : share;
    if (Number(line.released_amount) > target) await moveReleased(client, inv, line, target.toFixed(2), user);
    if (!next) await client.query('UPDATE doctor_share_lines SET share_amount = $2 WHERE id = $1', [line.id, 0]);
  }
  for (const w of wanted) {
    await client.query(
      `INSERT INTO doctor_share_lines (employee_id, invoice_id, invoice_item_id, service_id, patient_id, description,
                                       base_amount, share_type, share_value, share_amount, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (invoice_item_id) DO UPDATE SET employee_id = EXCLUDED.employee_id, base_amount = EXCLUDED.base_amount, share_type = EXCLUDED.share_type,
         share_value = EXCLUDED.share_value,
         share_amount = CASE WHEN doctor_share_lines.cancelled_at IS NULL THEN EXCLUDED.share_amount ELSE 0 END`,
      [w.employee_id, invoiceId, w.item_id, w.service_id, inv.patient_id, w.description, w.base, w.t, w.v, w.share, inv.branch_id]);
  }
  return wanted.length;
}

async function postShare(client, inv, { debitAccount, creditAccount, amount, description, referenceType, referenceId }, user) {
  await ledger.postEntry(client, {
    referenceType, referenceId, debitAccount, creditAccount, amount, description,
    branchId: inv.branch_id, createdBy: Number.isInteger(user?.id) ? user.id : null
  });
}

const cents = (v) => Math.round(Number(v) * 100);
const fromCents = (c) => (c / 100).toFixed(2);

/** A copy of an entry for `amount` cents in `box`, split off the visible entry (which keeps the rest). */
async function splitInto(client, entryId, side, amountCents, box) {
  await client.query(`UPDATE doctor_account_entries SET ${side} = ${side} - $2::numeric WHERE id = $1`, [entryId, fromCents(amountCents)]);
  await client.query(
    `INSERT INTO doctor_account_entries (employee_id, kind, credit, debit, line_id, invoice_id, patient_id, description,
                                         created_by, branch_id, created_at, statement_box, split_from)
     SELECT employee_id, kind, ${side === 'credit' ? '$2::numeric' : '0'}, ${side === 'debit' ? '$2::numeric' : '0'},
            line_id, invoice_id, patient_id, description, created_by, branch_id, created_at, $3, id
       FROM doctor_account_entries WHERE id = $1`, [entryId, fromCents(amountCents), box]);
}

/**
 * Take a reversal off the statement together with the share it undoes: both go to the "removed" box.
 * The line's latest visible releases are paired first; one bigger than what is left is split.
 */
async function removeWithReversal(client, reversalId, lineId) {
  const { rows: [rev] } = await client.query('SELECT debit FROM doctor_account_entries WHERE id = $1', [reversalId]);
  const total = cents(rev.debit);
  let left = total;
  const { rows: releases } = await client.query(
    `SELECT id, credit FROM doctor_account_entries
      WHERE line_id = $1 AND kind = 'share_release' AND statement_box IS NULL ORDER BY id DESC FOR UPDATE`, [lineId]);
  for (const r of releases) {
    if (left <= 0) break;
    const c = cents(r.credit);
    if (c <= left) {
      await client.query("UPDATE doctor_account_entries SET statement_box = 'removed' WHERE id = $1", [r.id]);
      left -= c;
    } else {
      await splitInto(client, r.id, 'credit', left, 'removed');
      left = 0;
    }
  }
  if (left === 0) await client.query("UPDATE doctor_account_entries SET statement_box = 'removed' WHERE id = $1", [reversalId]);
  else if (left < total) await splitInto(client, reversalId, 'debit', total - left, 'removed');
}

/** Move a share line's released amount to `target`, writing the doctor's account entry and the journal. */
async function moveReleased(client, inv, line, target, user) {
  const delta = Math.round((Number(target) - Number(line.released_amount)) * 100) / 100;
  if (!delta) return;
  const up = delta > 0;
  const amount = Math.abs(delta).toFixed(2);
  await client.query('UPDATE doctor_share_lines SET released_amount = $2 WHERE id = $1', [line.id, target]);
  const description = `${up ? 'حصة طبيب' : 'عكس حصة طبيب'} · ${line.description} · ${inv.invoice_number}`;
  const { rows: [entry] } = await client.query(
    `INSERT INTO doctor_account_entries (employee_id, kind, credit, debit, line_id, invoice_id, patient_id, description, created_by, branch_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [line.employee_id, up ? 'share_release' : 'share_reversal', up ? amount : 0, up ? 0 : amount,
     line.id, inv.id, inv.patient_id, description, Number.isInteger(user?.id) ? user.id : null, inv.branch_id]);
  await postShare(client, inv, {
    referenceType: 'doctor_share', referenceId: entry.id, amount, description,
    debitAccount: up ? ledger.Accounts.REVENUE : PAYABLE, creditAccount: up ? PAYABLE : ledger.Accounts.REVENUE
  }, user);
  if (!up) await removeWithReversal(client, entry.id, line.id);
}

/**
 * Bring the released part of every line of the invoice in line with what is paid now: the doctor's
 * share and the external provider's cost. `inv` is the invoice row AFTER the payment / refund.
 */
async function releaseForInvoice(client, inv, user) {
  // A service refunded on its own leaves what the patient owes; its share and cost go back in full.
  const due = (Number(inv.patient_share != null && inv.patient_share !== '' ? inv.patient_share : inv.total) || 0)
    - (Number(inv.item_refunded_amount) || 0);
  // Share earned = what the patient paid of what the patient owes. Nothing due from the patient
  // (contract covers it all): the whole share is earned once the invoice is settled, the doctor does
  // not wait for the company's claim. A voided invoice earns nothing, so anything released is reversed.
  let paidPart; let duePart;
  if (inv.status === 'voided') { paidPart = '0'; duePart = '1'; }
  else if (due > 0) { paidPart = String(inv.paid_amount ?? 0); duePart = String(due); }
  else { paidPart = inv.status === 'paid' ? '1' : '0'; duePart = '1'; }
  const { rows: lines } = await client.query(
    `SELECT l.id, l.employee_id, l.description, l.released_amount,
            CASE WHEN ii.refunded_at IS NOT NULL THEN 0
                 ELSE round(l.share_amount * LEAST(1, GREATEST(0, $2::numeric) / $3::numeric), 2) END AS target
       FROM doctor_share_lines l JOIN invoice_items ii ON ii.id = l.invoice_item_id
      WHERE l.invoice_id = $1 ORDER BY l.id FOR UPDATE OF l`,
    [inv.id, paidPart, duePart]);
  for (const line of lines) await moveReleased(client, inv, line, line.target, user);
  const { rows: costs } = await client.query(
    `SELECT id, description, cost_released,
            CASE WHEN refunded_at IS NOT NULL THEN 0
                 ELSE round(COALESCE(external_cost, 0) * LEAST(1, GREATEST(0, $2::numeric) / $3::numeric), 2) END AS target
       FROM invoice_items WHERE invoice_id = $1 AND (external_cost > 0 OR cost_released <> 0) ORDER BY id FOR UPDATE`,
    [inv.id, paidPart, duePart]);
  for (const item of costs) {
    const delta = Math.round((Number(item.target) - Number(item.cost_released)) * 100) / 100;
    if (!delta) continue;
    const up = delta > 0;
    await client.query('UPDATE invoice_items SET cost_released = $2 WHERE id = $1', [item.id, item.target]);
    await postShare(client, inv, {
      referenceType: 'provider_cost', referenceId: item.id, amount: Math.abs(delta).toFixed(2),
      description: `${up ? 'تكلفة مورد' : 'عكس تكلفة مورد'} · ${item.description} · ${inv.invoice_number}`,
      debitAccount: up ? ledger.Accounts.REVENUE : PROVIDERS_PAYABLE, creditAccount: up ? PROVIDERS_PAYABLE : ledger.Accounts.REVENUE
    }, user);
  }
}

/** Re-apply the share rules to one invoice and release what its payments earn. */
async function resyncInvoice(client, invoiceId, user) {
  await syncInvoiceLines(client, invoiceId, user);
  const { rows: [inv] } = await client.query('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
  await releaseForInvoice(client, inv, user);
}

/** The visit's doctor changed (ER ticket): its invoices follow. */
async function resyncVisit(client, visitId, user) {
  if (!visitId) return;
  const { rows } = await client.query("SELECT id FROM invoices WHERE visit_id = $1 AND status <> 'voided' ORDER BY id", [visitId]);
  for (const r of rows) await resyncInvoice(client, r.id, user);
}

class Preview extends Error { constructor(result) { super('preview'); this.result = result; } }
const MAX_RECALC_DAYS = 366;

/**
 * Apply today's share rules to the invoices issued between `from` and `to` (old invoices, or after a
 * percentage changed). Lines grow or shrink to the new share and what the patient already paid is
 * released (or reversed) through the doctor's account and the journal. `apply` false = preview only:
 * the same work runs and is rolled back, so the preview is exactly what applying would do.
 */
async function recalculate({ from, to, apply = false }, user) {
  requireDb();
  const f = isoDate(from); const t = isoDate(to);
  if (!f || !t || f > t) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حدد فترة صحيحة (من - إلى)', 400, { fields: ['from', 'to'] });
  if ((Date.parse(t) - Date.parse(f)) / 86400000 > MAX_RECALC_DAYS) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الفترة أطول من سنة، قسّمها على أكثر من مرة', 400, { fields: ['from', 'to'] });
  }
  const run = async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [881000 + branchOf(user)]);
    const { rows: invoices } = await client.query(
      `SELECT id FROM invoices WHERE branch_id = $1 AND status <> 'voided'
          AND created_at >= $2::date AND created_at < $3::date + 1 ORDER BY id`, [branchOf(user), f, t]);
    const ids = invoices.map((r) => r.id);
    const snapshot = async () => (await client.query(
      `SELECT l.employee_id, COALESCE(SUM(l.share_amount), 0) AS share, COALESCE(SUM(l.released_amount), 0) AS released
         FROM doctor_share_lines l WHERE l.invoice_id = ANY($1::int[]) GROUP BY l.employee_id`, [ids])).rows;
    const before = await snapshot();
    for (const id of ids) await resyncInvoice(client, id, user);
    const after = await snapshot();
    const byDoctor = new Map();
    for (const [rows, side] of [[before, 'before'], [after, 'after']]) {
      for (const r of rows) {
        const d = byDoctor.get(r.employee_id) || { employeeId: r.employee_id, shareBefore: 0, shareAfter: 0, releasedBefore: 0, releasedAfter: 0 };
        d[side === 'before' ? 'shareBefore' : 'shareAfter'] = Number(r.share);
        d[side === 'before' ? 'releasedBefore' : 'releasedAfter'] = Number(r.released);
        byDoctor.set(r.employee_id, d);
      }
    }
    const { rows: names } = await client.query(
      'SELECT id, full_name FROM employees WHERE id = ANY($1::int[])', [[...byDoctor.keys()]]);
    const nameOf = new Map(names.map((n) => [n.id, n.full_name]));
    const doctors = [...byDoctor.values()]
      .filter((d) => d.shareBefore !== d.shareAfter || d.releasedBefore !== d.releasedAfter)
      .map((d) => ({ ...d, name: nameOf.get(d.employeeId) || '',
        shareBefore: d.shareBefore.toFixed(2), shareAfter: d.shareAfter.toFixed(2),
        releasedBefore: d.releasedBefore.toFixed(2), releasedAfter: d.releasedAfter.toFixed(2),
        releasedChange: (d.releasedAfter - d.releasedBefore).toFixed(2) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    const result = { from: f, to: t, invoices: ids.length, doctors, applied: Boolean(apply) };
    if (!apply) throw new Preview(result);
    await audit.record(client, { user, action: 'doctor_share.recalculate', entity: 'doctor_share', entityId: null,
      after: { from: f, to: t, invoices: ids.length, doctors: doctors.map((d) => ({ employeeId: d.employeeId, releasedChange: d.releasedChange })) } });
    return result;
  };
  try {
    return await withTransaction(run, user);
  } catch (err) {
    if (err instanceof Preview) return err.result;
    throw err;
  }
}

async function balanceOf(client, employeeId) {
  const { rows: [r] } = await client.query(
    'SELECT COALESCE(SUM(credit - debit), 0) AS balance FROM doctor_account_entries WHERE employee_id = $1', [employeeId]);
  return r.balance;
}

async function lockDoctor(client, employeeId, user) {
  const { rows: [doc] } = await client.query(
    'SELECT id, full_name FROM employees WHERE id = $1 AND branch_id = $2 AND is_doctor AND is_active FOR UPDATE',
    [employeeId, branchOf(user)]);
  if (!doc) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود أو غير مفعّل', 404);
  return doc;
}

/** Called when the treasury asks to pay a doctor: balance minus payouts already waiting for approval. */
async function assertCanRequestPayout(client, employeeId, amount, user) {
  const doc = await lockDoctor(client, employeeId, user);
  const { rows: [r] } = await client.query(
    `SELECT (SELECT COALESCE(SUM(credit - debit), 0) FROM doctor_account_entries WHERE employee_id = $1)
          - (SELECT COALESCE(SUM(amount), 0) FROM cash_expense_requests WHERE doctor_employee_id = $1 AND status = 'pending')
            AS available,
            $2::numeric > (SELECT COALESCE(SUM(credit - debit), 0) FROM doctor_account_entries WHERE employee_id = $1)
          - (SELECT COALESCE(SUM(amount), 0) FROM cash_expense_requests WHERE doctor_employee_id = $1 AND status = 'pending')
            AS over`, [employeeId, amount]);
  if (r.over) {
    throw new AppError(ErrorCodes.CONFLICT,
      `المتاح للصرف للطبيب ${Number(r.available).toFixed(2)} فقط (الرصيد بعد الطلبات المعلقة)`, 409, { available: r.available });
  }
  return doc;
}

/** Called by the cashbox inside the approval transaction. Locks the doctor, checks the balance, writes the debit. */
async function recordPayout(client, { employeeId, amount, expenseRequestId, requestNumber, user }) {
  const doc = await lockDoctor(client, employeeId, user);
  const balance = await balanceOf(client, employeeId);
  if (Number(balance) < Number(amount)) {
    throw new AppError(ErrorCodes.CONFLICT, `رصيد الطبيب (${Number(balance).toFixed(2)}) لا يكفي لهذا المبلغ`, 409, { balance });
  }
  await client.query(
    `INSERT INTO doctor_account_entries (employee_id, kind, debit, expense_request_id, description, created_by, branch_id)
     VALUES ($1,'payout',$2,$3,$4,$5,$6)`,
    [employeeId, amount, expenseRequestId, `صرف للطبيب · ${requestNumber}`, user.id, branchOf(user)]);
  return doc;
}

// ---------- statement ----------
async function getStatement({ employeeId, from, to }, user) {
  requireDb();
  const f = isoDate(from);
  const t = isoDate(to);
  const pool = getPool();
  const { rows: [doc] } = await pool.query(
    `SELECT e.id, e.full_name, e.employee_code, e.job_title, e.doctor_default_share_percent
       FROM employees e WHERE e.id = $1 AND e.branch_id = $2 AND e.is_doctor`, [employeeId, branchOf(user)]);
  if (!doc) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود', 404);

  const { rows: [open] } = await pool.query(
    `SELECT COALESCE(SUM(credit - debit), 0) AS opening FROM doctor_account_entries
      WHERE employee_id = $1 AND statement_box IS NULL
        AND ($2::date IS NOT NULL AND (created_at AT TIME ZONE 'Africa/Cairo')::date < $2::date)`,
    [employeeId, f]);
  const entriesIn = (box) => pool.query(
    `SELECT a.id, a.kind, a.credit, a.debit, a.description, a.created_at, a.invoice_id, a.line_id,
            i.invoice_number, p.full_name AS patient_name, p.mrn AS patient_mrn,
            l.base_amount, l.share_type, l.share_value, l.cancelled_at, ub.full_name AS created_by_name
       FROM doctor_account_entries a
       LEFT JOIN invoices i ON i.id = a.invoice_id
       LEFT JOIN patients p ON p.id = a.patient_id
       LEFT JOIN doctor_share_lines l ON l.id = a.line_id
       LEFT JOIN users ub ON ub.id = a.created_by
      WHERE a.employee_id = $1 AND a.statement_box IS NOT DISTINCT FROM $4
        AND ($2::date IS NULL OR (a.created_at AT TIME ZONE 'Africa/Cairo')::date >= $2::date)
        AND ($3::date IS NULL OR (a.created_at AT TIME ZONE 'Africa/Cairo')::date <= $3::date)
      ORDER BY ${box ? 'a.line_id, a.created_at, a.id' : 'a.created_at, a.id'}`, [employeeId, f, t, box]);
  const toEntry = (r) => ({
    id: r.id, kind: r.kind, date: r.created_at, description: r.description, lineId: r.line_id,
    invoiceId: r.invoice_id, invoiceNumber: r.invoice_number || null,
    patientName: r.patient_name || null, patientMrn: r.patient_mrn || null,
    baseAmount: r.base_amount ?? null, shareType: r.share_type || null, shareValue: r.share_value ?? null,
    credit: r.credit, debit: r.debit, createdByName: r.created_by_name || null
  });
  const [{ rows }, { rows: removedRows }, { rows: notProvidedRows }] = await Promise.all([
    entriesIn(null), entriesIn('removed'), entriesIn('not_provided')]);
  let running = Number(open.opening);
  const movements = rows.map((r) => {
    running = Math.round((running + Number(r.credit) - Number(r.debit)) * 100) / 100;
    // A share the doctor earned can be cancelled as "not provided" (finance director)
    return { ...toEntry(r), balance: running.toFixed(2), canCancel: r.kind === 'share_release' && r.line_id != null && !r.cancelled_at };
  });
  // The cancellation row of a line still cancelled carries the undo
  const notProvided = notProvidedRows.map((r) => ({ ...toEntry(r), canRestore: r.kind === 'share_cancel' && Boolean(r.cancelled_at) }));

  // The pending part: share lines (of live invoices) that the patient has not paid for yet
  const { rows: pending } = await pool.query(
    `SELECT l.id, l.description, l.base_amount, l.share_type, l.share_value, l.share_amount, l.released_amount,
            l.share_amount - l.released_amount AS pending_amount, l.created_at,
            i.invoice_number, i.status AS invoice_status, p.full_name AS patient_name, p.mrn AS patient_mrn
       FROM doctor_share_lines l
       JOIN invoices i ON i.id = l.invoice_id
       JOIN patients p ON p.id = l.patient_id
       JOIN invoice_items ii ON ii.id = l.invoice_item_id AND ii.refunded_at IS NULL
      WHERE l.employee_id = $1 AND l.share_amount > l.released_amount
        AND i.status IN ('approved', 'partial', 'paid')
        AND ($2::date IS NULL OR (l.created_at AT TIME ZONE 'Africa/Cairo')::date >= $2::date)
        AND ($3::date IS NULL OR (l.created_at AT TIME ZONE 'Africa/Cairo')::date <= $3::date)
      ORDER BY l.created_at, l.id`, [employeeId, f, t]);

  const { rows: [tot] } = await pool.query(
    `SELECT COALESCE(SUM(credit) FILTER (WHERE kind <> 'opening'), 0) AS credit,
            COALESCE(SUM(debit) FILTER (WHERE kind <> 'opening'), 0) AS debit,
            COALESCE(SUM(credit - debit) FILTER (WHERE kind = 'opening'), 0) AS opening,
            COALESCE(SUM(debit) FILTER (WHERE kind = 'payout'), 0) AS paid
       FROM doctor_account_entries
      WHERE employee_id = $1 AND statement_box IS NULL
        AND ($2::date IS NULL OR (created_at AT TIME ZONE 'Africa/Cairo')::date >= $2::date)
        AND ($3::date IS NULL OR (created_at AT TIME ZONE 'Africa/Cairo')::date <= $3::date)`, [employeeId, f, t]);
  const pendingTotal = pending.reduce((s, r) => s + Number(r.pending_amount), 0);
  await audit.recordAccess(user, [], 'doctor_statement.read');
  return {
    doctor: { id: doc.id, name: doc.full_name, code: doc.employee_code, jobTitle: doc.job_title,
      defaultSharePercent: doc.doctor_default_share_percent },
    from: f, to: t,
    summary: {
      opening: (Number(open.opening) + Number(tot.opening)).toFixed(2),
      due: Number(tot.credit).toFixed(2),          // total owed to the doctor in the period (net of reversals shown in debit)
      paid: Number(tot.paid).toFixed(2),           // payouts only
      otherDebits: (Number(tot.debit) - Number(tot.paid)).toFixed(2), // reversals and deductions
      closing: running.toFixed(2),
      pending: pendingTotal.toFixed(2)
    },
    movements,
    removed: removedRows.map(toEntry),
    notProvided,
    pending: pending.map((r) => ({
      id: r.id, date: r.created_at, description: r.description, invoiceNumber: r.invoice_number,
      invoiceStatus: r.invoice_status, patientName: r.patient_name, patientMrn: r.patient_mrn,
      baseAmount: r.base_amount, shareType: r.share_type, shareValue: r.share_value,
      shareAmount: r.share_amount, releasedAmount: r.released_amount, pendingAmount: r.pending_amount
    }))
  };
}

/** All doctors with balance and pending amount, for the pending-dues overview. */
async function listDoctors(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT e.id, e.full_name, e.employee_code, e.job_title, e.doctor_default_share_percent,
            COALESCE((SELECT SUM(credit - debit) FROM doctor_account_entries a WHERE a.employee_id = e.id), 0) AS balance,
            COALESCE((SELECT SUM(l.share_amount - l.released_amount) FROM doctor_share_lines l
                       JOIN invoices i ON i.id = l.invoice_id
                       JOIN invoice_items ii ON ii.id = l.invoice_item_id AND ii.refunded_at IS NULL
                      WHERE l.employee_id = e.id AND i.status IN ('approved', 'partial', 'paid')), 0) AS pending
       FROM employees e WHERE e.branch_id = $1 AND e.is_doctor AND e.is_active ORDER BY e.full_name`, [branchOf(user)]);
  return rows.map((r) => ({
    id: r.id, name: r.full_name, code: r.employee_code, jobTitle: r.job_title,
    defaultSharePercent: r.doctor_default_share_percent, balance: r.balance, pending: r.pending
  }));
}

// ---------- services not provided ----------
async function lockLine(client, lineId, user) {
  const { rows: [line] } = await client.query(
    `SELECT l.*, i.invoice_number FROM doctor_share_lines l JOIN invoices i ON i.id = l.invoice_id
      WHERE l.id = $1 AND l.branch_id = $2 FOR UPDATE OF l`, [lineId, branchOf(user)]);
  if (!line) throw new AppError(ErrorCodes.NOT_FOUND, 'العملية غير موجودة في كشف الحساب', 404);
  return line;
}

/**
 * The patient paid for a service and never received it: the doctor's share of it leaves his statement
 * for the "services not provided" box and the whole amount stays with the hospital as revenue. The
 * doctor's balance may go below zero (his share was already paid out). Takes a share_release entry.
 */
async function cancelShare(entryId, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: [entry] } = await client.query(
      "SELECT line_id FROM doctor_account_entries WHERE id = $1 AND kind = 'share_release' AND branch_id = $2",
      [entryId, branchOf(user)]);
    if (!entry?.line_id) throw new AppError(ErrorCodes.NOT_FOUND, 'العملية غير موجودة في كشف الحساب', 404);
    const line = await lockLine(client, entry.line_id, user);
    if (line.cancelled_at) throw new AppError(ErrorCodes.CONFLICT, 'نسبة هذه الخدمة ملغاة بالفعل', 409);
    await lockDoctor(client, line.employee_id, user);
    const { rows: shown } = await client.query(
      `SELECT id, credit, debit FROM doctor_account_entries
        WHERE line_id = $1 AND statement_box IS NULL AND kind IN ('share_release', 'share_reversal') FOR UPDATE`, [line.id]);
    const net = shown.reduce((s, r) => s + cents(r.credit) - cents(r.debit), 0);
    if (net <= 0) throw new AppError(ErrorCodes.CONFLICT, 'لا توجد نسبة مستحقة على هذه العملية', 409);
    const amount = fromCents(net);
    await client.query("UPDATE doctor_account_entries SET statement_box = 'not_provided' WHERE id = ANY($1::bigint[])", [shown.map((r) => r.id)]);
    const description = `خدمة لم تُقدَّم للمريض · ${line.description} · ${line.invoice_number}`;
    const { rows: [cancel] } = await client.query(
      `INSERT INTO doctor_account_entries (employee_id, kind, debit, line_id, invoice_id, patient_id, description, created_by, branch_id, statement_box)
       VALUES ($1,'share_cancel',$2,$3,$4,$5,$6,$7,$8,'not_provided') RETURNING id`,
      [line.employee_id, amount, line.id, line.invoice_id, line.patient_id, description, user.id, line.branch_id]);
    await client.query(
      'UPDATE doctor_share_lines SET cancelled_at = NOW(), cancelled_by = $2, share_amount = 0, released_amount = 0 WHERE id = $1',
      [line.id, user.id]);
    // The share returns to the hospital's revenue
    await ledger.postEntry(client, {
      referenceType: 'doctor_share_cancel', referenceId: cancel.id, debitAccount: PAYABLE, creditAccount: ledger.Accounts.REVENUE,
      amount, description, branchId: line.branch_id, createdBy: user.id
    });
    await audit.record(client, { user, action: 'doctor_statement.share_cancel', entity: 'employee', entityId: line.employee_id,
      after: { lineId: line.id, invoiceId: line.invoice_id, amount } });
    return { lineId: line.id, amount, balance: await balanceOf(client, line.employee_id) };
  }, user);
}

/** Undo a "not provided" cancellation: the share comes back to the statement as it was. */
async function restoreShare(lineId, user) {
  requireDb();
  return withTransaction(async (client) => {
    const line = await lockLine(client, lineId, user);
    if (!line.cancelled_at) throw new AppError(ErrorCodes.CONFLICT, 'نسبة هذه الخدمة غير ملغاة', 409);
    await lockDoctor(client, line.employee_id, user);
    const { rows: [cancel] } = await client.query(
      `SELECT id, debit FROM doctor_account_entries
        WHERE line_id = $1 AND kind = 'share_cancel' AND statement_box = 'not_provided' ORDER BY id DESC LIMIT 1 FOR UPDATE`, [line.id]);
    if (!cancel) throw new AppError(ErrorCodes.CONFLICT, 'لا يوجد إلغاء لهذه الخدمة', 409);
    const amount = cancel.debit;
    await client.query(
      `UPDATE doctor_account_entries SET statement_box = NULL
        WHERE line_id = $1 AND statement_box = 'not_provided' AND kind IN ('share_release', 'share_reversal')`, [line.id]);
    await client.query("UPDATE doctor_account_entries SET statement_box = 'restored' WHERE id = $1", [cancel.id]);
    const description = `تراجع عن إلغاء النسبة · ${line.description} · ${line.invoice_number}`;
    const { rows: [back] } = await client.query(
      `INSERT INTO doctor_account_entries (employee_id, kind, credit, line_id, invoice_id, patient_id, description, created_by, branch_id, statement_box)
       VALUES ($1,'share_restore',$2,$3,$4,$5,$6,$7,$8,'restored') RETURNING id`,
      [line.employee_id, amount, line.id, line.invoice_id, line.patient_id, description, user.id, line.branch_id]);
    await ledger.postEntry(client, {
      referenceType: 'doctor_share_restore', referenceId: back.id, debitAccount: ledger.Accounts.REVENUE, creditAccount: PAYABLE,
      amount, description, branchId: line.branch_id, createdBy: user.id
    });
    await client.query('UPDATE doctor_share_lines SET cancelled_at = NULL, cancelled_by = NULL, share_amount = $2, released_amount = $2 WHERE id = $1',
      [line.id, amount]);
    // The share rules and the invoice's payments today decide what it earns now (a refund meanwhile takes its part back)
    await resyncInvoice(client, line.invoice_id, user);
    await audit.record(client, { user, action: 'doctor_statement.share_restore', entity: 'employee', entityId: line.employee_id,
      after: { lineId: line.id, invoiceId: line.invoice_id, amount } });
    return { lineId: line.id, amount, balance: await balanceOf(client, line.employee_id) };
  }, user);
}

// ---------- per-doctor share setup ----------
async function getShares(employeeId, user) {
  requireDb();
  const pool = getPool();
  const { rows: [doc] } = await pool.query(
    'SELECT id, full_name, doctor_default_share_percent FROM employees WHERE id = $1 AND branch_id = $2 AND is_doctor',
    [employeeId, branchOf(user)]);
  if (!doc) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود', 404);
  const { rows } = await pool.query(
    `SELECT s.id AS service_id, s.code, s.name_ar, s.category, s.price, s.doctor_share_type, s.doctor_share_value,
            d.share_type, d.share_value
       FROM services s
       LEFT JOIN doctor_service_shares d ON d.service_id = s.id AND d.employee_id = $1
      WHERE s.branch_id = $2 AND s.is_active ORDER BY s.category, s.name_ar`, [employeeId, branchOf(user)]);
  return {
    doctor: { id: doc.id, name: doc.full_name, defaultSharePercent: doc.doctor_default_share_percent },
    services: rows.map((r) => ({
      serviceId: r.service_id, code: r.code, nameAr: r.name_ar, category: r.category, price: r.price,
      serviceShareType: r.doctor_share_type || null, serviceShareValue: r.doctor_share_value ?? null,
      shareType: r.share_type || null, shareValue: r.share_value ?? null
    }))
  };
}

/** Replace the doctor's setup: default percent + the per-service rows (a service left out loses its row). */
async function saveShares(employeeId, { defaultPercent = null, services = [] }, user) {
  requireDb();
  return withTransaction(async (client) => {
    const doc = await lockDoctor(client, employeeId, user);
    const ids = services.map((s) => s.serviceId);
    if (new Set(ids).size !== ids.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'خدمة مكررة في الإعداد', 400);
    if (ids.length) {
      const { rows } = await client.query(
        'SELECT id, price FROM services WHERE id = ANY($1::int[]) AND branch_id = $2 AND is_active', [ids, branchOf(user)]);
      const price = new Map(rows.map((r) => [r.id, Number(r.price)]));
      for (const s of services) {
        if (!price.has(s.serviceId)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'إحدى الخدمات غير متاحة', 400, { fields: ['services'] });
        if (s.type === 'fixed' && Number(s.value) > price.get(s.serviceId)) {
          throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نصيب الطبيب الثابت أكبر من سعر الخدمة', 400, { fields: ['services'] });
        }
      }
    }
    const before = await client.query(
      'SELECT service_id, share_type, share_value FROM doctor_service_shares WHERE employee_id = $1', [employeeId]);
    await client.query('UPDATE employees SET doctor_default_share_percent = $2 WHERE id = $1', [employeeId, defaultPercent]);
    await client.query('DELETE FROM doctor_service_shares WHERE employee_id = $1 AND NOT (service_id = ANY($2::int[]))', [employeeId, ids]);
    for (const s of services) {
      await client.query(
        `INSERT INTO doctor_service_shares (employee_id, service_id, share_type, share_value, branch_id, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,NOW())
         ON CONFLICT (employee_id, service_id) DO UPDATE
           SET share_type = EXCLUDED.share_type, share_value = EXCLUDED.share_value,
               updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [employeeId, s.serviceId, s.type, s.value, branchOf(user), user.id]);
    }
    await audit.record(client, { user, action: 'doctor_statement.shares_saved', entity: 'employee', entityId: employeeId,
      before: { services: before.rows }, after: { defaultPercent, services } });
    return { doctorId: doc.id, saved: services.length, defaultPercent };
  }, user);
}

// ---------- manual bonus / deduction ----------
async function addAdjustment(employeeId, { kind, amount, note }, user) {
  requireDb();
  return withTransaction(async (client) => {
    await lockDoctor(client, employeeId, user);
    if (kind === 'deduction') {
      const balance = await balanceOf(client, employeeId);
      if (Number(balance) < Number(amount)) {
        throw new AppError(ErrorCodes.CONFLICT, `الخصم أكبر من رصيد الطبيب (${Number(balance).toFixed(2)})`, 409, { balance });
      }
    }
    const bonus = kind === 'bonus';
    const description = `${bonus ? 'مكافأة' : 'خصم'} · ${note}`;
    const { rows: [entry] } = await client.query(
      `INSERT INTO doctor_account_entries (employee_id, kind, credit, debit, description, created_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [employeeId, kind, bonus ? amount : 0, bonus ? 0 : amount, description, user.id, branchOf(user)]);
    await ledger.postEntry(client, {
      referenceType: 'doctor_adjustment', referenceId: entry.id,
      debitAccount: bonus ? '5200' : PAYABLE, creditAccount: bonus ? PAYABLE : '4300',
      amount, description, branchId: branchOf(user), createdBy: user.id
    });
    await audit.record(client, { user, action: `doctor_statement.${kind}`, entity: 'employee', entityId: employeeId,
      after: { amount, note } });
    return { id: entry.id, kind, amount, description };
  }, user);
}

// ---------- opening balance ----------
/** Set the opening balance to `amount`; only the difference from what is recorded gets posted. */
async function setOpeningBalance(employeeId, { amount, side, date = null, note }, user) {
  requireDb();
  return withTransaction(async (client) => {
    await lockDoctor(client, employeeId, user);
    const target = side === 'due_from_doctor' ? `-${amount}` : String(amount);
    const { rows: [d] } = await client.query(
      `SELECT $2::numeric - COALESCE(SUM(credit - debit), 0) AS delta,
              $3::date > (NOW() AT TIME ZONE 'Africa/Cairo')::date AS future
         FROM doctor_account_entries WHERE employee_id = $1 AND kind = 'opening'`, [employeeId, target, date]);
    if (d.future) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تاريخ الرصيد لا يكون في المستقبل', 400, { fields: ['date'] });
    const delta = Number(d.delta);
    if (!delta) throw new AppError(ErrorCodes.CONFLICT, 'الرصيد الافتتاحي مسجل بنفس القيمة', 409);
    const up = delta > 0;
    const value = Math.abs(delta).toFixed(2);
    const description = `رصيد افتتاحي · ${note}`;
    const { rows: [entry] } = await client.query(
      `INSERT INTO doctor_account_entries (employee_id, kind, credit, debit, description, created_by, branch_id, created_at)
       VALUES ($1,'opening',$2,$3,$4,$5,$6, COALESCE(($7::date + TIME '00:00') AT TIME ZONE 'Africa/Cairo', NOW())) RETURNING id`,
      [employeeId, up ? value : 0, up ? 0 : value, description, user.id, branchOf(user), date]);
    await ledger.postEntry(client, {
      referenceType: 'doctor_opening', referenceId: entry.id,
      debitAccount: up ? '3300' : PAYABLE, creditAccount: up ? PAYABLE : '3300',
      amount: value, description, branchId: branchOf(user), createdBy: user.id
    });
    await audit.record(client, { user, action: 'doctor_statement.opening', entity: 'employee', entityId: employeeId,
      after: { amount, side, date, note } });
    return { id: entry.id, opening: Number(target).toFixed(2) };
  }, user);
}

module.exports = {
  setOpeningBalance,
  PAYABLE, PROVIDERS_PAYABLE, visitDoctor, waivedShare, syncInvoiceLines, releaseForInvoice, balanceOf,
  resyncInvoice, resyncVisit, recalculate,
  assertCanRequestPayout, recordPayout,
  getStatement, listDoctors, getShares, saveShares, addAdjustment, cancelShare, restoreShare
};
