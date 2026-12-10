const { getPool } = require('../../src/core/db/pool');

/**
 * Test setup: the treasury holds one shift at a time, and earlier tests leave theirs open.
 * Close them as a supervisor would, at their expected balance, so no variance is posted.
 */
async function freeTreasury(branchId = 1) {
  const { EXPECTED_SQL } = require('../../src/modules/cashier/cashier.service');
  const { rows } = await getPool().query(
    "SELECT id FROM shifts WHERE branch_id = $1 AND drawer = 'treasury' AND status IN ('open', 'pending_handover')", [branchId]);
  for (const { id } of rows) {
    const { rows: [{ expected }] } = await getPool().query(EXPECTED_SQL, [id]);
    await getPool().query(
      `UPDATE shifts SET status = 'closed', closing_balance = $2, expected_balance = $2, variance = 0, closed_at = NOW()
        WHERE id = $1`, [id, expected]);
  }
}

module.exports = { freeTreasury };
