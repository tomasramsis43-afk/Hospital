/**
 * Audit / access log (plan: "سجل وصول لكل فتح ملف").
 * Pass a transaction client to write in the same transaction.
 */
const { getPool } = require('../db/pool');

async function record({ userId = null, action, resourceType = null, resourceId = null,
  requestId = null, branchId = null }, db = null) {
  await (db || getPool()).query(
    `INSERT INTO audit_log(user_id, action, resource_type, resource_id, request_id, branch_id)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [userId, action, resourceType, resourceId == null ? null : String(resourceId), requestId, branchId]
  );
}
module.exports = { record };
