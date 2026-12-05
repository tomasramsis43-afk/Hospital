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
const outbox = require('../../jobs/outbox-relay');

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الخزينة تحتاج قاعدة بيانات', 503);
}

const rowToShift = (r) => r && ({
  id: r.id, userId: r.user_id, branchId: r.branch_id, status: r.status,
  openingBalance: r.opening_balance, closingBalance: r.closing_balance,
  expectedBalance: r.expected_balance, variance: r.variance,
  openedAt: r.opened_at, closedAt: r.closed_at, closedBy: r.closed_by
});

// Cash the drawer should hold: opening + cash payments - cash refunds taken in this shift
const EXPECTED_SQL = `
  SELECT s.opening_balance
       + COALESCE(SUM(CASE WHEN p.kind = 'payment' THEN p.amount WHEN p.kind = 'refund' THEN -p.amount END), 0) AS expected
  FROM shifts s LEFT JOIN payments p ON p.shift_id = s.id AND p.method = 'cash'
  WHERE s.id = $1 GROUP BY s.id`;

async function openShift(openingBalance, user) {
  requireDb();
  try {
    const shift = await withTransaction(async (client) => {
      const { rows } = await client.query(
        'INSERT INTO shifts (user_id, branch_id, opening_balance) VALUES ($1,$2,$3) RETURNING *',
        [user.id, user.branchId || 1, openingBalance]);
      await audit.record(client, { user, action: 'shift.open', entity: 'shift', entityId: rows[0].id, after: { openingBalance } });
      await outbox.enqueue(client, DomainEvents.SHIFT_OPENED, { shiftId: rows[0].id, userId: user.id });
      return rowToShift(rows[0]);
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
  return {
    ...rowToShift(rows[0]),
    expectedBalance: expected,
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
    `SELECT s.*, u.full_name AS user_name,
       s.opening_balance + COALESCE((
         SELECT SUM(CASE WHEN p.kind = 'payment' THEN p.amount WHEN p.kind = 'refund' THEN -p.amount END)
         FROM payments p WHERE p.shift_id = s.id AND p.method = 'cash'), 0) AS expected
     FROM shifts s JOIN users u ON u.id = s.user_id
     WHERE s.status = 'open' AND s.branch_id = $1
     ORDER BY s.opened_at`, [user.branchId || 1]);
  return rows.map((r) => ({ ...rowToShift(r), userName: r.user_name, expectedBalance: r.expected }));
}

async function closeShift(shiftId, closingBalance, user) {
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
    const { rows } = await client.query(
      `UPDATE shifts SET status = 'closed', closing_balance = $2, expected_balance = $3,
         variance = $2::numeric - $3::numeric, closed_at = NOW(), closed_by = $4
       WHERE id = $1 RETURNING *`, [shiftId, closingBalance, expected, user.id]);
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

module.exports = { openShift, getCurrentShift, listOpenShifts, closeShift };
