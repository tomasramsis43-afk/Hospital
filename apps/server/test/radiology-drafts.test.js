/** Saving a radiology draft again updates the one draft of the order; finalising turns that draft into the report. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const radiology = require('../src/modules/radiology/radiology.service');

const sfx = crypto.randomBytes(3).toString('hex');
let pool;
const tech = { id: null, roles: ['radiology_tech'], branchId: 1, fullName: 'RD tech' };

test.before(async () => { await initDb({}); pool = getPool(); });
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('draft saves keep one row; finalising uses it', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const { rows: [p] } = await pool.query(
    'INSERT INTO patients (mrn, full_name, branch_id) VALUES ($1, $2, 1) RETURNING id', [`RD-${sfx}`, `مريض أشعة ${sfx}`]);
  const { rows: [v] } = await pool.query(
    "INSERT INTO visits (visit_number, patient_id, branch_id) VALUES ($1, $2, 1) RETURNING id", [`RDV-${sfx}`, p.id]);
  const { rows: [o] } = await pool.query(
    `INSERT INTO clinical_orders (visit_id, patient_id, order_type, items, branch_id, status)
     VALUES ($1, $2, 'radiology', '[{"name":"Chest X-ray"}]'::jsonb, 1, 'paid') RETURNING id`, [v.id, p.id]);
  const first = await radiology.createReport({ orderId: o.id, modality: 'XRAY', findings: 'أولي', finalize: false }, tech);
  const second = await radiology.createReport({ orderId: o.id, modality: 'XRAY', findings: 'معدل', finalize: false }, tech);
  assert.equal(second.id, first.id, 'the same draft is updated');
  const done = await radiology.createReport({ orderId: o.id, modality: 'XRAY', findings: 'نهائي', impression: 'سليم' }, tech);
  assert.equal(done.id, first.id);
  assert.equal(done.status, 'final');
  const { rows } = await pool.query('SELECT status, findings FROM radiology_reports WHERE order_id = $1', [o.id]);
  assert.deepEqual(rows, [{ status: 'final', findings: 'نهائي' }]);
});
