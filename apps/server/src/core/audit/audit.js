const { getPool } = require('../db/pool');

// Pass the transaction client so the entry commits with the change it describes
function record(client, { user, action, entity, entityId, before = null, after = null, requestId }) {
  return client.query(
    `INSERT INTO audit_log (actor_id, action, entity, entity_id, before_data, after_data, request_id, branch_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [user?.id ?? null, action, entity, entityId == null ? null : String(entityId),
      before && JSON.stringify(before), after && JSON.stringify(after),
      requestId || user?.requestId || null, user?.branchId ?? null]);
}

function recordAccess(user, patientIds, context) {
  if (!patientIds.length) return Promise.resolve();
  return getPool().query(
    `INSERT INTO access_log (user_id, patient_id, context, request_id)
     SELECT $1, unnest($2::int[]), $3, $4`,
    [user.id, patientIds, context, user.requestId || null]);
}

module.exports = { record, recordAccess };
