/**
 * One-time repair: records left on patient files that were merged before every patient table was
 * moved by the merge (lab results, prescriptions, vitals, ER tickets, advances, coverage …).
 *
 * For each merged file (patients.merged_into set, with a patient_merges record) the rows still pointing
 * at it are moved to the file it was finally merged into, using the same rules as the merge itself
 * (PATIENT_REFERENCES in patients.service.js). Each merged file is repaired in its own transaction and
 * gets an audit entry (patient.merge_repair). Nothing is deleted.
 *
 * NOT run automatically. Dry run by default (prints what would move); pass --apply to write.
 *
 * Usage: node scripts/repair/patient-merge-orphans.js [--apply]
 */
require('dotenv').config();
const { Client } = require('pg');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'repair-script-unused';
const { PATIENT_REFERENCES } = require('../../apps/server/src/modules/patients/patients.service');
const audit = require('../../apps/server/src/core/audit/audit');

const APPLY = process.argv.includes('--apply');

/** Follow merged_into to the active file at the end of the chain. */
async function finalTarget(client, id) {
  const seen = new Set();
  let cur = id;
  for (;;) {
    if (seen.has(cur)) return null;
    seen.add(cur);
    const { rows: [p] } = await client.query('SELECT id, is_active, merged_into, branch_id FROM patients WHERE id = $1', [cur]);
    if (!p) return null;
    if (!p.merged_into) return p.is_active ? p : null;
    cur = p.merged_into;
  }
}

async function repairOne(client, source) {
  const target = await finalTarget(client, source.merged_into);
  if (!target) return { skipped: 'no active file at the end of the merge chain' };
  const moved = {};
  const kept = {};
  await client.query('BEGIN');
  try {
    // Same order as the merge: lock both files.
    await client.query('SELECT id FROM patients WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [[source.id, target.id]]);
    for (const [ref, rule] of Object.entries(PATIENT_REFERENCES)) {
      if (rule.action !== 'move' && rule.action !== 'one_per_patient') continue;
      const [table, column] = ref.split('.');
      const { rows: [{ ok }] } = await client.query('SELECT to_regclass($1) IS NOT NULL AS ok', [table]);
      if (!ok) continue;
      const { rows: [{ n }] } = await client.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${column} = $1`, [source.id]);
      if (!n) continue;
      if (rule.action === 'one_per_patient') {
        const r = await client.query(
          `UPDATE ${table} SET ${column} = $1 WHERE ${column} = $2
              AND NOT EXISTS (SELECT 1 FROM ${table} WHERE ${column} = $1)`, [target.id, source.id]);
        if (r.rowCount) moved[table] = r.rowCount;
        if (n - r.rowCount) kept[table] = n - r.rowCount;
        continue;
      }
      if (table === 'admissions') {
        const { rows: live } = await client.query(
          `SELECT patient_id FROM admissions WHERE patient_id = ANY($1::int[]) AND status = 'active'`, [[source.id, target.id]]);
        if (new Set(live.map((r) => r.patient_id)).size > 1) {
          kept[table] = n;
          continue;
        }
      }
      const r = await client.query(`UPDATE ${table} SET ${column} = $1 WHERE ${column} = $2`, [target.id, source.id]);
      moved[table] = r.rowCount;
    }
    if (APPLY && Object.keys(moved).length) {
      await audit.record(client, {
        user: { id: null, fullName: 'repair: patient-merge-orphans', branchId: target.branch_id },
        action: 'patient.merge_repair', entity: 'patient', entityId: target.id,
        before: { sourceId: source.id, sourceMrn: source.mrn }, after: { targetId: target.id, moved, kept } });
    }
    await client.query(APPLY ? 'COMMIT' : 'ROLLBACK');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return { error: err.message };
  }
  return { targetId: target.id, moved, kept };
}

async function run() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const sslDisabled = /[?&]sslmode=disable/.test(process.env.DATABASE_URL) || process.env.DATABASE_SSL === 'false';
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: sslDisabled ? false : { rejectUnauthorized: true }
  });
  await client.connect();
  let files = 0;
  let rows = 0;
  try {
    const { rows: merged } = await client.query(
      `SELECT p.id, p.mrn, p.merged_into FROM patients p
        WHERE p.merged_into IS NOT NULL
          AND EXISTS (SELECT 1 FROM patient_merges m WHERE m.source_id = p.id)
        ORDER BY p.id`);
    for (const source of merged) {
      const res = await repairOne(client, source);
      const count = Object.values(res.moved || {}).reduce((a, b) => a + b, 0);
      if (res.error || res.skipped || count || Object.keys(res.kept || {}).length) {
        console.log(JSON.stringify({ sourceId: source.id, sourceMrn: source.mrn, ...res }));
      }
      if (count) { files += 1; rows += count; }
    }
    console.log(`${APPLY ? 'moved' : 'would move'} ${rows} row(s) from ${files} merged file(s)${APPLY ? '' : ' — dry run, pass --apply to write'}`);
  } finally {
    await client.end();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
