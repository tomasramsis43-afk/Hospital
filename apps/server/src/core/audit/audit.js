const { getPool } = require('../db/pool');

// Pass the transaction client so the entry commits with the change it describes.
// cash_after is the branch cash balance as this transaction sees it; cash_before is the balance the
// previous audit row of the branch left, so a movement shows both sides.
async function record(client, { user, action, entity, entityId, before = null, after = null, requestId }) {
  const branchId = user?.branchId ?? null;
  let cashAfter = null;
  let cashBefore = null;
  if (branchId != null) {
    const { BRANCH_CASH_SQL } = require('../../modules/cashier/cashier.service');
    const { rows: [now] } = await client.query(`SELECT (${BRANCH_CASH_SQL}) AS balance`, [branchId]);
    const { rows: [prev] } = await client.query(
      'SELECT cash_after FROM audit_log WHERE branch_id = $1 AND cash_after IS NOT NULL ORDER BY id DESC LIMIT 1', [branchId]);
    cashAfter = now.balance;
    cashBefore = prev ? prev.cash_after : now.balance;
  }
  return client.query(
    `INSERT INTO audit_log (actor_id, actor_name, action, entity, entity_id, before_data, after_data, request_id, branch_id, cash_before, cash_after)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [user?.id ?? null, user?.fullName || user?.username || null, action, entity, entityId == null ? null : String(entityId),
      before && JSON.stringify(before), after && JSON.stringify(after),
      requestId || user?.requestId || null, branchId, cashBefore, cashAfter]);
}

function recordAccess(user, patientIds, context) {
  if (!patientIds.length) return Promise.resolve();
  return getPool().query(
    `INSERT INTO access_log (user_id, patient_id, context, request_id)
     SELECT $1, unnest($2::int[]), $3, $4`,
    [user.id, patientIds, context, user.requestId || null]);
}

module.exports = { record, recordAccess };
