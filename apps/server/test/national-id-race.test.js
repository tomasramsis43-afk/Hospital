/** Two desks registering the same national ID at the same moment create one file; the other gets 409. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const patients = require('../src/modules/patients/patients.service');

let pool;
let reception;

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  const u = await auth.createUser({ username: `nid_rec_${crypto.randomBytes(3).toString('hex')}`,
    password: `Nid-${crypto.randomBytes(9).toString('hex')}`, fullName: 'NID rec', roles: ['reception'] });
  reception = { id: u.id, roles: ['reception'], branchId: 1, fullName: 'NID rec' };
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('the same national ID registered twice at once makes one file', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  // a valid-looking Egyptian national ID: century 2, born 1990-05-01, governorate 01
  const nid = `29005010${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
  const reg = (name) => patients.registerPatient({ fullName: name, phone: '01000000001', nationalId: nid, confirmNotDuplicate: true }, reception);
  const results = await Promise.allSettled([reg('مريض الرقم القومي أ'), reg('مريض الرقم القومي ب'), reg('مريض الرقم القومي ج')]);
  const ok = results.filter((r) => r.status === 'fulfilled');
  const refused = results.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1, JSON.stringify(results.map((r) => r.reason?.message)));
  assert.ok(refused.every((r) => r.reason.statusCode === 409));
});
