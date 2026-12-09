/**
 * Cashier / Shift Service
 * - One open shift per cashier (partial unique index)
 * - Segregation of duties: nobody closes their own shift; a supervisor counts the drawer
 * - On close the system computes what the drawer should hold and records the variance
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const ledger = require('../ledger/ledger.service');
const { treasurySettings } = require('./treasury-settings');
const outbox = require('../../jobs/outbox-relay');

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الخزينة تحتاج قاعدة بيانات', 503);
}

const DRAWERS = ['treasury', 'pharmacy'];
const TREASURY_ROLES = ['cashier', 'cashier_supervisor'];

/**
 * Which drawer a user works: a pharmacist the pharmacy drawer, treasury staff the treasury drawer.
 * Someone holding both (or super_admin) may name one; it must be one their roles allow.
 */
function drawerFor(user, requested = null) {
  const roles = user?.roles || [];
  const admin = roles.includes('super_admin');
  const pharmacy = admin || roles.includes('pharmacist');
  const treasury = admin || roles.some((r) => TREASURY_ROLES.includes(r)) || !roles.includes('pharmacist');
  if (requested) {
    if (!DRAWERS.includes(requested)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'درج غير معروف', 400);
    if ((requested === 'pharmacy' && !pharmacy) || (requested === 'treasury' && !treasury)) {
      throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك العمل على هذا الدرج', 403);
    }
    return requested;
  }
  return treasury ? 'treasury' : 'pharmacy';
}

const rowToShift = (r) => r && ({
  id: r.id, userId: r.user_id, branchId: r.branch_id, status: r.status, drawer: r.drawer || 'treasury',
  openingBalance: r.opening_balance, closingBalance: r.closing_balance,
  expectedBalance: r.expected_balance, variance: r.variance,
  handoverExpectedBalance: r.handover_expected_balance,
  openingVariance: r.opening_variance,
  handoverFromShiftId: r.handover_from_shift_id,
  handoverFromUserId: r.handover_from_user_id,
  handoverFromUserName: r.handover_from_user_name || null,
  openedAt: r.opened_at, closedAt: r.closed_at, closedBy: r.closed_by
});

// Cash the drawer should hold: opening + cash payments - cash refunds
// + other revenue collected in cash - approved cash expenses paid in this shift
const DRAWER_SQL = (shiftRef) => `
  s.opening_balance
  + COALESCE((SELECT SUM(CASE WHEN p.kind = 'payment' THEN p.amount WHEN p.kind = 'refund' THEN -p.amount END)
               FROM payments p WHERE p.shift_id = ${shiftRef} AND p.method = 'cash'), 0)
  + COALESCE((SELECT SUM(r.amount) FROM other_receipts r WHERE r.shift_id = ${shiftRef} AND r.method = 'cash'), 0)
  - COALESCE((SELECT SUM(e.amount) FROM cash_expense_requests e
               WHERE e.paid_shift_id = ${shiftRef} AND e.status = 'approved'), 0)
  - COALESCE((SELECT SUM(d.amount) FROM cash_deposits d WHERE d.shift_id = ${shiftRef}), 0)
  + COALESCE((SELECT SUM(ps.total) FROM pharmacy_sales ps WHERE ps.shift_id = ${shiftRef} AND ps.payment_method = 'cash'), 0)
  - COALESCE((SELECT SUM(ps.total) FROM pharmacy_sales ps WHERE ps.void_shift_id = ${shiftRef} AND ps.payment_method = 'cash'), 0)`;
const EXPECTED_SQL = `SELECT ${DRAWER_SQL('s.id')} AS expected FROM shifts s WHERE s.id = $1`;
// Branch cash balance: first counted float plus every cash movement across all shifts.
// Opening balances of later shifts are handovers, not new money, so they are not added again.
// The first counted float of each drawer (treasury, pharmacy) is the only money brought in from outside.
const FIRST_FLOAT_SQL = `COALESCE((SELECT SUM(f.opening_balance) FROM (
    SELECT DISTINCT ON (s.drawer) s.opening_balance FROM shifts s
     WHERE s.branch_id = $1 ORDER BY s.drawer, s.opened_at, s.id) f), 0)`;
const BRANCH_CASH_SQL = `
  ${FIRST_FLOAT_SQL}
  + COALESCE((SELECT SUM(CASE WHEN p.kind = 'payment' THEN p.amount WHEN p.kind = 'refund' THEN -p.amount END)
               FROM payments p WHERE p.branch_id = $1 AND p.method = 'cash'), 0)
  + COALESCE((SELECT SUM(r.amount) FROM other_receipts r
               WHERE r.branch_id = $1 AND r.method = 'cash'), 0)
  - COALESCE((SELECT SUM(e.amount) FROM cash_expense_requests e
               WHERE e.branch_id = $1 AND e.status = 'approved'), 0)
  - COALESCE((SELECT SUM(d.amount) FROM cash_deposits d WHERE d.branch_id = $1), 0)
  + COALESCE((SELECT SUM(COALESCE(s.variance, 0) + s.opening_variance) FROM shifts s WHERE s.branch_id = $1), 0)
  + COALESCE((SELECT SUM(ps.total) FROM pharmacy_sales ps
               WHERE ps.branch_id = $1 AND ps.payment_method = 'cash' AND ps.shift_id IS NOT NULL), 0)
  - COALESCE((SELECT SUM(ps.total) FROM pharmacy_sales ps
               WHERE ps.branch_id = $1 AND ps.payment_method = 'cash' AND ps.void_shift_id IS NOT NULL), 0)`;

async function getBranchCashBalance(user) {
  requireDb();
  const { rows: [{ branch_cash: branchCash }] } = await getPool().query(
    `SELECT (${BRANCH_CASH_SQL}) AS branch_cash`, [user.branchId || 1]);
  return branchCash;
}

const DENOMINATIONS = ['200', '100', '50', '20', '10', '5', '1', '0.5', '0.25'];

function checkCounts(counts, total) {
  if (!counts) return null;
  let piasters = 0;
  for (const [note, n] of Object.entries(counts)) {
    if (!DENOMINATIONS.includes(note)) throw new AppError(ErrorCodes.VALIDATION_ERROR, `فئة غير معروفة: ${note}`, 400);
    piasters += Math.round(Number(note) * 100) * n;
  }
  if (piasters !== Math.round(Number(total) * 100)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'مجموع الفئات لا يساوي المبلغ المعدود', 400);
  }
  return counts;
}

async function postVariance(client, { shiftId, variance, label, branchId, userId }) {
  if (!Math.round(variance * 100)) return;
  const short = variance < 0;
  await ledger.postEntry(client, {
    referenceType: 'shift_variance', referenceId: shiftId,
    debitAccount: short ? '5450' : ledger.Accounts.CASH,
    creditAccount: short ? ledger.Accounts.CASH : '4390',
    amount: Math.abs(variance).toFixed(2),
    description: `${short ? 'عجز' : 'زيادة'} ${label} · وردية ${shiftId}`,
    branchId, createdBy: userId
  });
}

function requireReason(variance, reason) {
  if (Math.round(variance * 100) && !reason) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR,
      `يوجد ${variance < 0 ? 'عجز' : 'زيادة'} ${Math.abs(variance).toFixed(2)} ج.م، اكتب السبب`, 400);
  }
}

async function openShift(countedBalance, user, { counts, varianceReason, drawer: requested } = {}) {
  requireDb();
  const drawer = drawerFor(user, requested);
  try {
    const shift = await withTransaction(async (client) => {
      const branchId = user.branchId || 1;
      const { rows: waiting } = await client.query(
        "SELECT 1 FROM shifts WHERE branch_id = $1 AND drawer = $2 AND status = 'pending_handover' LIMIT 1", [branchId, drawer]);
      if (waiting[0]) throw new AppError(ErrorCodes.CONFLICT, 'توجد وردية في انتظار الاستلام، استلمها أو يقفلها المشرف', 409);
      const { rows: [previous] } = await client.query(
        `SELECT s.id, s.user_id, s.closing_balance, u.full_name AS user_name
           FROM shifts s JOIN users u ON u.id = s.user_id
          WHERE s.branch_id = $1 AND s.drawer = $2 AND s.status = 'closed' AND s.closing_balance IS NOT NULL
          ORDER BY s.closed_at DESC NULLS LAST, s.id DESC LIMIT 1 FOR UPDATE`, [branchId, drawer]);
      const actual = Number(countedBalance);
      const expected = previous ? Number(previous.closing_balance) : actual;
      const openingVariance = Math.round((actual - expected) * 100) / 100;
      checkCounts(counts, actual);
      requireReason(openingVariance, varianceReason);
      const { rows } = await client.query(
        `INSERT INTO shifts
           (user_id, branch_id, opening_balance, handover_expected_balance, opening_variance,
            handover_from_shift_id, handover_from_user_id, opening_counts, opening_variance_reason, drawer)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [user.id, branchId, actual, expected, openingVariance,
          previous?.id || null, previous?.user_id || null, counts || null, varianceReason || null, drawer]);
      await postVariance(client, { shiftId: rows[0].id, variance: openingVariance, label: 'تسليم', branchId, userId: user.id });
      const opened = rowToShift({ ...rows[0], handover_from_user_name: previous?.user_name });
      await audit.record(client, { user, action: 'shift.open', entity: 'shift', entityId: rows[0].id,
        after: { drawer, countedBalance: actual, handoverExpectedBalance: expected, openingVariance,
          handoverFromShiftId: previous?.id || null, handoverFromUserId: previous?.user_id || null } });
      await outbox.enqueue(client, DomainEvents.SHIFT_OPENED, {
        shiftId: rows[0].id, userId: user.id, openingVariance,
        handoverFromUserId: previous?.user_id || null });
      return opened;
    }, user);
    outbox.notify();
    return shift;
  } catch (err) {
    if (err.code === '23505') throw new AppError(ErrorCodes.CONFLICT, 'لديك وردية مفتوحة بالفعل', 409);
    throw err;
  }
}

async function getCurrentShift(user) {
  requireDb();
  const { rows } = await getPool().query("SELECT * FROM shifts WHERE user_id = $1 AND status = 'open'", [user.id]);
  if (!rows[0]) return null;
  const shiftId = rows[0].id;
  const { rows: [{ expected }] } = await getPool().query(EXPECTED_SQL, [shiftId]);
  const branchCash = await getBranchCashBalance({ branchId: rows[0].branch_id });
  let handover = null;
  try {
    const result = await getPool().query(
      `SELECT u.full_name AS user_name FROM shifts s LEFT JOIN users u ON u.id = s.handover_from_user_id WHERE s.id = $1`, [shiftId]);
    handover = result.rows[0] || null;
  } catch (err) {
    // The balance itself is still available on installations waiting for 0059.
    if (err.code !== '42703' && err.code !== '42P01') throw err;
  }
  const { rows: movements } = await getPool().query(
    `SELECT method, kind, COALESCE(SUM(amount),0) AS amount, COUNT(*)::int AS n
       FROM payments WHERE shift_id = $1
       GROUP BY method, kind`, [shiftId]);
  const collected = { cash: 0, card: 0, transfer: 0, total: 0, refunds: 0, paymentsCount: 0 };
  for (const m of movements) {
    const amt = Number(m.amount);
    if (m.kind === 'payment') {
      collected[m.method] = (collected[m.method] || 0) + amt;
      collected.total += amt;
      collected.paymentsCount += m.n;
    } else if (m.kind === 'refund') {
      collected.refunds += amt;
    }
  }
  const otherIncome = { cash: 0, card: 0, transfer: 0, total: 0, count: 0 };
  for (const m of (await getPool().query(
    `SELECT method, COALESCE(SUM(amount),0) AS amount, COUNT(*)::int AS n FROM other_receipts WHERE shift_id = $1 GROUP BY method`, [shiftId])).rows) {
    otherIncome[m.method] += Number(m.amount);
    otherIncome.total += Number(m.amount);
    otherIncome.count += m.n;
  }
  const { rows: [ex] } = await getPool().query(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE status = 'approved' AND paid_shift_id = $1), 0) AS approved,
            COUNT(*) FILTER (WHERE status = 'pending' AND requested_by = $2)::int AS pending_n,
            COALESCE(SUM(amount) FILTER (WHERE status = 'pending' AND requested_by = $2), 0) AS pending_total
       FROM cash_expense_requests WHERE branch_id = $3`, [shiftId, user.id, rows[0].branch_id]);
  const { rows: [ph] } = await getPool().query(
    `SELECT COALESCE(SUM(total) FILTER (WHERE shift_id = $1 AND payment_method = 'cash'), 0) AS cash,
            COUNT(*) FILTER (WHERE shift_id = $1)::int AS n,
            COALESCE(SUM(total) FILTER (WHERE void_shift_id = $1 AND payment_method = 'cash'), 0) AS voided
       FROM pharmacy_sales WHERE shift_id = $1 OR void_shift_id = $1`, [shiftId]);
  return {
    ...rowToShift({ ...rows[0], handover_from_user_name: handover?.user_name }),
    pharmacySales: { cash: Number(ph.cash).toFixed(2), count: ph.n, voidedCash: Number(ph.voided).toFixed(2) },
    expectedBalance: expected,
    drawerMax: (await treasurySettings()).drawerMax,
    branchCashBalance: branchCash,
    cashBalance: branchCash,
    otherIncome: {
      cash: otherIncome.cash.toFixed(2), card: otherIncome.card.toFixed(2),
      transfer: otherIncome.transfer.toFixed(2), total: otherIncome.total.toFixed(2), count: otherIncome.count
    },
    expenses: { approved: Number(ex.approved).toFixed(2), pendingCount: ex.pending_n, pendingTotal: Number(ex.pending_total).toFixed(2) },
    collected: {
      cash: collected.cash.toFixed(2),
      card: collected.card.toFixed(2),
      transfer: collected.transfer.toFixed(2),
      total: collected.total.toFixed(2),
      refunds: collected.refunds.toFixed(2),
      paymentsCount: collected.paymentsCount
    }
  };
}

// Supervisors need to see other cashiers' drawers to count and close them.
async function listOpenShifts(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT s.*, u.full_name AS user_name, hu.full_name AS handover_from_user_name,
       (${DRAWER_SQL('s.id')}) AS expected
     FROM shifts s JOIN users u ON u.id = s.user_id
     LEFT JOIN users hu ON hu.id = s.handover_from_user_id
     WHERE s.status IN ('open', 'pending_handover') AND s.branch_id = $1
     ORDER BY s.opened_at`, [user.branchId || 1]);
  return rows.map((r) => ({ ...rowToShift(r), userName: r.user_name, expectedBalance: r.expected }));
}

// Step 1: the cashier counts his own drawer and stops collecting.
async function submitHandover(countedBalance, user, { counts } = {}) {
  requireDb();
  checkCounts(counts, countedBalance);
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE shifts SET status = 'pending_handover', declared_balance = $2, declared_counts = $3, handover_at = NOW()
        WHERE user_id = $1 AND status = 'open' RETURNING *`, [user.id, countedBalance, counts || null]);
    if (!rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'لا توجد وردية مفتوحة لتسليمها', 409);
    await audit.record(client, { user, action: 'shift.handover_submit', entity: 'shift', entityId: rows[0].id,
      after: { declaredBalance: countedBalance } });
    return { id: rows[0].id, status: rows[0].status };
  }, user);
}

// No amounts here: the receiver counts blind.
async function listPendingHandovers(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT s.id, s.user_id, s.handover_at, u.full_name AS user_name
       FROM shifts s JOIN users u ON u.id = s.user_id
      WHERE s.status = 'pending_handover' AND s.branch_id = $1 AND s.drawer = $2 ORDER BY s.handover_at`,
    [user.branchId || 1, drawerFor(user)]);
  return rows.map((r) => ({ id: r.id, userName: r.user_name, submittedAt: r.handover_at, mine: r.user_id === user.id }));
}

// Step 2: the receiver's count closes the old shift (any variance is on it) and opens his own.
async function receiveHandover(shiftId, countedBalance, user, { counts, varianceReason } = {}) {
  requireDb();
  checkCounts(counts, countedBalance);
  try {
    const result = await withTransaction(async (client) => {
      const branchId = user.branchId || 1;
      const { rows: [row] } = await client.query('SELECT * FROM shifts WHERE id = $1 FOR UPDATE', [shiftId]);
      if (!row || row.branch_id !== branchId) throw new AppError(ErrorCodes.NOT_FOUND, 'الوردية غير موجودة', 404);
      if (row.status !== 'pending_handover') throw new AppError(ErrorCodes.CONFLICT, 'الوردية ليست في انتظار الاستلام', 409);
      if (row.user_id === user.id) throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك استلام ورديتك', 403);
      drawerFor(user, row.drawer || 'treasury'); // a pharmacist receives the pharmacy drawer only, and so on
      const { rows: [{ expected }] } = await client.query(EXPECTED_SQL, [shiftId]);
      const variance = Math.round((Number(countedBalance) - Number(expected)) * 100) / 100;
      requireReason(variance, varianceReason);
      await client.query(
        `UPDATE shifts SET status = 'closed', closing_balance = $2, expected_balance = $3,
           variance = $2::numeric - $3::numeric, closed_at = NOW(), closed_by = $4,
           closing_counts = $5, closing_variance_reason = $6 WHERE id = $1`,
        [shiftId, countedBalance, expected, user.id, counts || null, varianceReason || null]);
      await postVariance(client, { shiftId, variance, label: 'تسليم', branchId, userId: user.id });
      const { rows: [opened] } = await client.query(
        `INSERT INTO shifts (user_id, branch_id, opening_balance, handover_expected_balance, opening_variance,
           handover_from_shift_id, handover_from_user_id, opening_counts, drawer)
         VALUES ($1,$2,$3,$3,0,$4,$5,$6,$7) RETURNING *`,
        [user.id, branchId, countedBalance, shiftId, row.user_id, counts || null, row.drawer || 'treasury']);
      await audit.record(client, { user, action: 'shift.handover_receive', entity: 'shift', entityId: shiftId,
        after: { countedBalance, expectedBalance: expected, declaredBalance: row.declared_balance, variance, newShiftId: opened.id } });
      await outbox.enqueue(client, DomainEvents.SHIFT_CLOSED, { shiftId, userId: row.user_id, closedBy: user.id, variance });
      await outbox.enqueue(client, DomainEvents.SHIFT_OPENED, {
        shiftId: opened.id, userId: user.id, openingVariance: 0, handoverFromUserId: row.user_id });
      return { shift: rowToShift(opened), previousShiftId: row.id, variance };
    }, user);
    outbox.notify();
    return result;
  } catch (err) {
    if (err.code === '23505') throw new AppError(ErrorCodes.CONFLICT, 'لديك وردية مفتوحة أو في انتظار الاستلام', 409);
    throw err;
  }
}

async function closeShift(shiftId, closingBalance, user, { counts, varianceReason } = {}) {
  requireDb();
  const shift = await withTransaction(async (client) => {
    const cur = await client.query('SELECT * FROM shifts WHERE id = $1 FOR UPDATE', [shiftId]);
    const row = cur.rows[0];
    if (!row || row.branch_id !== (user.branchId || 1)) throw new AppError(ErrorCodes.NOT_FOUND, 'الوردية غير موجودة', 404);
    if (row.status === 'closed') throw new AppError(ErrorCodes.CONFLICT, 'الوردية مقفلة بالفعل', 409);
    if (row.user_id === user.id) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك قفل وردية استلمتها بنفسك، يقفلها المشرف', 403);
    }
    const { rows: [{ expected }] } = await client.query(EXPECTED_SQL, [shiftId]);
    const variance = Math.round((Number(closingBalance) - Number(expected)) * 100) / 100;
    checkCounts(counts, closingBalance);
    requireReason(variance, varianceReason);
    const { rows } = await client.query(
      `UPDATE shifts SET status = 'closed', closing_balance = $2, expected_balance = $3,
         variance = $2::numeric - $3::numeric, closed_at = NOW(), closed_by = $4,
         closing_counts = $5, closing_variance_reason = $6
       WHERE id = $1 RETURNING *`, [shiftId, closingBalance, expected, user.id, counts || null, varianceReason || null]);
    await postVariance(client, { shiftId, variance, label: 'إقفال', branchId: row.branch_id, userId: user.id });
    const closed = rowToShift(rows[0]);
    await audit.record(client, { user, action: 'shift.close', entity: 'shift', entityId: shiftId,
      after: { closingBalance, expectedBalance: closed.expectedBalance, variance: closed.variance } });
    await outbox.enqueue(client, DomainEvents.SHIFT_CLOSED, {
      shiftId, userId: row.user_id, closedBy: user.id, variance: closed.variance });
    return closed;
  }, user);
  outbox.notify();
  logger.info('Shift closed', { shiftId, variance: shift.variance });
  return shift;
}

module.exports = { drawerFor, FIRST_FLOAT_SQL, submitHandover, listPendingHandovers, receiveHandover, openShift, getCurrentShift, getBranchCashBalance, listOpenShifts, closeShift, EXPECTED_SQL, BRANCH_CASH_SQL };
