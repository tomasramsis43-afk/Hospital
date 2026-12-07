const { getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

async function treasurySettings(db = getPool()) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'treasury'");
  return { drawerMax: 0, directorApprovalAbove: 0, ...rows[0]?.value };
}

async function saveTreasurySettings(value, user) {
  return withTransaction(async (client) => {
    const before = await treasurySettings(client);
    await client.query(
      `UPDATE settings SET value = $1, version = version + 1, updated_by = $2, updated_at = NOW() WHERE key = 'treasury'`,
      [value, user.id]);
    await audit.record(client, { user, action: 'treasury.settings', entity: 'setting', entityId: 'treasury', before, after: value });
    return value;
  }, user);
}

module.exports = { treasurySettings, saveTreasurySettings };
