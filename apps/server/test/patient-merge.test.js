/**
 * Merging two patient files must carry every record of the duplicate file to the kept one, not only
 * visits and invoices: lab results, prescriptions, vitals, emergency tickets, advances, contract coverage
 * and the rest. The schema is read here so a table added later cannot be forgotten by the merge.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const patients = require('../src/modules/patients/patients.service');

const PW = 'Patient-merge-2026!';
const sfx = crypto.randomBytes(3).toString('hex');
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`;
const U = {};
let pool;

async function mkUser(key, roles) {
  const username = uniq(`pm_${key}_`);
  const u = await auth.createUser({ username, password: PW, fullName: `PM ${key}`, roles });
  U[key] = { id: u.id, roles, branchId: 1, fullName: `PM ${key}`, username };
}
async function mkPatient(extra = {}) {
  const p = await patients.registerPatient({ fullName: `مريض دمج ${uniq('')}`, phone: `012${String(Date.now()).slice(-8)}`, ...extra }, U.reception);
  return p.id || p.patient?.id;
}
async function rejects(fn, status) {
  await assert.rejects(fn, (e) => { assert.equal(e.statusCode, status, `${e.statusCode} ${e.message}`); return true; });
}

/** Every column in the schema that points at a patient file: foreign keys to patients.id and any patient_id. */
async function patientColumns() {
  const { rows } = await pool.query(`
    SELECT tc.table_name AS t, kcu.column_name AS c
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
      JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
     WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'
       AND ccu.table_name = 'patients' AND ccu.column_name = 'id'
    UNION
    SELECT c.table_name, c.column_name
      FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
     WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.column_name = 'patient_id'`);
  return rows.map((r) => `${r.t}.${r.c}`).sort();
}

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  await mkUser('reception', ['reception']);
  await mkUser('supervisor', ['reception_supervisor']);
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('the merge has a rule for every column in the schema that points at a patient', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const rules = patients.PATIENT_REFERENCES;
  assert.ok(rules && typeof rules === 'object', 'patients.service must export PATIENT_REFERENCES');
  const columns = await patientColumns();
  assert.ok(columns.length > 20, `schema scan found only ${columns.length} columns`);
  const missing = columns.filter((col) => !rules[col]);
  assert.deepEqual(missing, [], `merge does not handle: ${missing.join(', ')} — add each to PATIENT_REFERENCES`);
  // A rule for a column that no longer exists is a typo or a dropped table.
  const stale = Object.keys(rules).filter((col) => !columns.includes(col) && !rules[col].optional);
  assert.deepEqual(stale, []);
  for (const [col, rule] of Object.entries(rules)) {
    assert.ok(['move', 'one_per_patient', 'keep', 'self'].includes(rule.action), `${col}: ${rule.action}`);
    if (rule.action === 'keep') assert.ok(rule.reason, `${col} is kept on the old file without a reason`);
  }
});

test('merge moves lab, prescriptions, vitals, ER, advances, coverage and every other record', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const source = await mkPatient({ allergies: ['بنسلين'] });
  const target = await mkPatient({ allergies: ['أسبرين'] });
  await pool.query(`UPDATE patients SET chronic_conditions = '{سكري}', current_medications = '{ميتفورمين}', blood_type = 'A+' WHERE id = $1`, [source]);
  await pool.query(`UPDATE patients SET chronic_conditions = '{ضغط}' WHERE id = $1`, [target]);

  const { rows: [visit] } = await pool.query(
    `INSERT INTO visits (patient_id, visit_number, specialty, status, branch_id) VALUES ($1, $2, 'باطنة', 'open', 1) RETURNING id`,
    [source, uniq('V')]);
  const { rows: [order] } = await pool.query(
    `INSERT INTO clinical_orders (visit_id, patient_id, order_type, items, status) VALUES ($1, $2, 'lab', '[]', 'pending') RETURNING id`,
    [visit.id, source]);
  await pool.query('INSERT INTO lab_results (order_id, visit_id, patient_id, branch_id) VALUES ($1,$2,$3,1)', [order.id, visit.id, source]);
  await pool.query(`INSERT INTO lab_samples (order_id, visit_id, patient_id, barcode, branch_id) VALUES ($1,$2,$3,$4,1)`, [order.id, visit.id, source, uniq('BC')]);
  await pool.query(`INSERT INTO radiology_reports (order_id, visit_id, patient_id, modality, branch_id) VALUES ($1,$2,$3,'xray',1)`, [order.id, visit.id, source]);
  await pool.query('INSERT INTO prescriptions (patient_id, visit_id, branch_id) VALUES ($1,$2,1)', [source, visit.id]);
  await pool.query(`INSERT INTO patient_vitals (patient_id, vitals, source, branch_id) VALUES ($1, '{"pulse":80}', 'clinic', 1)`, [source]);
  await pool.query(`INSERT INTO er_tickets (ticket_number, patient_id, complaint, status, branch_id) VALUES ($1,$2,'ألم','waiting',1)`, [uniq('ER'), source]);
  await pool.query(`INSERT INTO patient_deposits (receipt_number, patient_id, kind, method, amount, branch_id) VALUES ($1,$2,'deposit','card',250,1)`, [uniq('DP'), source]);
  await pool.query(`INSERT INTO referrals (patient_id, reason, to_specialty, branch_id) VALUES ($1,'متابعة','قلب',1)`, [source]);
  await pool.query(`INSERT INTO consents (patient_id, procedure_name, risks_explained, signer_name, decision, branch_id) VALUES ($1,'منظار','نعم','المريض','consented',1)`, [source]);
  await pool.query(`INSERT INTO patient_messages (patient_id, channel, to_phone, kind, body, branch_id, status) VALUES ($1,'sms','01000000000','manual','موعد',1,'cancelled')`, [source]);
  await pool.query(`INSERT INTO quality_incidents (patient_id, title, branch_id) VALUES ($1,'سقوط',1)`, [source]);
  await pool.query(`INSERT INTO blood_units (blood_type, expiry_date, issued_to, status, branch_id) VALUES ('A+', CURRENT_DATE + 30, $1, 'issued', 1)`, [source]);
  const { rows: [contract] } = await pool.query(
    `INSERT INTO contracts (contract_number, company_name, start_date, end_date, branch_id) VALUES ($1,'شركة دمج',CURRENT_DATE,CURRENT_DATE + 365,1) RETURNING id`,
    [uniq('C')]);
  await pool.query('INSERT INTO patient_contracts (patient_id, contract_id, membership_number) VALUES ($1,$2,$3)', [source, contract.id, 'M-1']);
  await pool.query('INSERT INTO break_glass_events (user_id, patient_id, branch_id, reason) VALUES ($1,$2,1,$3)', [U.supervisor.id, source, 'طوارئ']);

  const merged = await patients.mergePatients({ sourceId: source, targetId: target, reason: 'ملف مكرر' }, U.supervisor);
  assert.equal(merged.moved.lab_results, 1);
  assert.equal(merged.moved.prescriptions, 1);
  assert.equal(merged.moved.patient_deposits, 1);
  assert.equal(merged.moved.patient_contracts, 1);
  assert.equal(merged.moved.blood_units, 1);

  // Nothing that belongs to the patient stays on the old file, except what the rules keep on purpose.
  const rules = patients.PATIENT_REFERENCES;
  for (const col of await patientColumns()) {
    if (rules[col].action !== 'move' && rules[col].action !== 'one_per_patient') continue;
    const [table, column] = col.split('.');
    const { rows: [{ count }] } = await pool.query(`SELECT COUNT(*)::int AS count FROM ${table} WHERE ${column} = $1`, [source]);
    assert.equal(count, 0, `${col} still has ${count} row(s) on the merged file`);
  }
  const { rows: [{ count: lab }] } = await pool.query('SELECT COUNT(*)::int AS count FROM lab_results WHERE patient_id = $1', [target]);
  assert.equal(lab, 1);
  const { rows: [pc] } = await pool.query('SELECT contract_id, membership_number FROM patient_contracts WHERE patient_id = $1', [target]);
  assert.equal(Number(pc.contract_id), Number(contract.id));
  // Break-glass is a record of who opened which file; it stays with the file that was opened.
  const { rows: [{ count: bg }] } = await pool.query('SELECT COUNT(*)::int AS count FROM break_glass_events WHERE patient_id = $1', [source]);
  assert.equal(bg, 1);

  // Safety lists are joined; blanks on the kept file are filled from the duplicate.
  const { rows: [kept] } = await pool.query('SELECT allergies, chronic_conditions, current_medications, blood_type FROM patients WHERE id = $1', [target]);
  assert.deepEqual([...kept.allergies].sort(), ['أسبرين', 'بنسلين'].sort());
  assert.deepEqual([...kept.chronic_conditions].sort(), ['سكري', 'ضغط'].sort());
  assert.deepEqual(kept.current_medications, ['ميتفورمين']);
  assert.equal(kept.blood_type, 'A+');

  // The merge record and the audit entry still carry what moved.
  const { rows: [rec] } = await pool.query('SELECT moved FROM patient_merges WHERE source_id = $1', [source]);
  assert.equal(rec.moved.lab_results, 1);
  const { rows: [aud] } = await pool.query(
    `SELECT after_data FROM audit_log WHERE action = 'patient.merge' AND entity_id = $1::text ORDER BY id DESC LIMIT 1`, [String(target)]);
  assert.ok(aud, 'merge is audited');
});

test('coverage: the kept file keeps its own contract; the duplicate one stays with the old file', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const source = await mkPatient();
  const target = await mkPatient();
  const mk = async () => (await pool.query(
    `INSERT INTO contracts (contract_number, company_name, start_date, end_date, branch_id) VALUES ($1,'شركة',CURRENT_DATE,CURRENT_DATE + 365,1) RETURNING id`,
    [uniq('C')])).rows[0].id;
  const cs = await mk();
  const ct = await mk();
  await pool.query('INSERT INTO patient_contracts (patient_id, contract_id) VALUES ($1,$2),($3,$4)', [source, cs, target, ct]);
  const merged = await patients.mergePatients({ sourceId: source, targetId: target, reason: 'ملف مكرر' }, U.supervisor);
  assert.equal(merged.moved.patient_contracts, 0);
  assert.equal(merged.kept.patient_contracts, 1);
  const { rows } = await pool.query('SELECT patient_id, contract_id FROM patient_contracts WHERE patient_id = ANY($1::int[]) ORDER BY patient_id', [[source, target]]);
  assert.deepEqual(rows.map((r) => [r.patient_id, Number(r.contract_id)]), [[source, Number(cs)], [target, Number(ct)]]);
});

test('two files that are both admitted now cannot be merged until one is discharged', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const source = await mkPatient();
  const target = await mkPatient();
  await pool.query(`INSERT INTO admissions (patient_id, status, branch_id) VALUES ($1,'active',1),($2,'active',1)`, [source, target]);
  await rejects(() => patients.mergePatients({ sourceId: source, targetId: target, reason: 'ملف مكرر' }, U.supervisor), 409);
  // Nothing moved and the old file is still active.
  const { rows: [s] } = await pool.query('SELECT is_active, merged_into FROM patients WHERE id = $1', [source]);
  assert.equal(s.is_active, true);
  assert.equal(s.merged_into, null);
});
