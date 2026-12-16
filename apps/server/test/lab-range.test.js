/**
 * The lab doctor keeps a normal range typed while entering a result: the test is saved in the catalogue,
 * the next result of it shows the range and is flagged high/low by itself.
 * Needs a migrated database in DATABASE_URL (the range parser needs none).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const auth = require('../src/modules/auth/auth.service');
const catalog = require('../src/modules/lab/catalog.service');

const sfx = crypto.randomBytes(3).toString('hex').toUpperCase();
let n = 0;
const uniq = (p) => `${p}${sfx}${(n++).toString(36)}`;
let pool;
let admin;

test('normal ranges typed as text are read as numbers', () => {
  assert.deepEqual(catalog.parseRangeText('70 - 110'), { low: 70, high: 110 });
  assert.deepEqual(catalog.parseRangeText('0.5–1.2'), { low: 0.5, high: 1.2 });
  assert.deepEqual(catalog.parseRangeText('< 5'), { high: 5 });
  assert.deepEqual(catalog.parseRangeText('≥ 10'), { low: 10 });
  assert.equal(catalog.parseRangeText('Negative'), null);
  assert.equal(catalog.parseRangeText(''), null);
});

test.before(async () => {
  await initDb({});
  pool = getPool();
  if (isDatabaseMock()) return;
  const u = await auth.createUser({ username: uniq('lr_admin_'), password: 'Lab-range-1!', fullName: 'LR Admin', roles: ['super_admin'] });
  admin = { id: u.id, roles: ['super_admin'], branchId: 1, fullName: 'LR Admin' };
});
test.after(async () => { if (pool) await pool.end().catch(() => {}); });

test('a saved range creates the catalogue test and then flags results', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const code = uniq('LRS');
  const svc = (await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate)
     VALUES ($1, $2, 'lab', 40, 1, true, 0) RETURNING id, name_ar`, [code, `سكر ${code}`])).rows[0];
  const pid = (await pool.query("INSERT INTO patients (mrn, full_name, branch_id) VALUES ($1, 'مريض معدل', 1) RETURNING id", [uniq('LR-')])).rows[0].id;

  await assert.rejects(catalog.saveRange({ serviceId: svc.id, name: svc.name_ar, range: 'Negative' }, admin), /اكتب المعدل بصيغة/);

  const saved = await catalog.saveRange({ serviceId: svc.id, name: svc.name_ar, unit: 'mg/dl', range: '70 - 110' }, admin);
  assert.equal(saved.serviceId, svc.id);
  assert.equal(saved.items[0].unit, 'mg/dl');

  const run = async (value) => (await catalog.applyCatalog(pool, [{ code: `T${saved.id}`, name: svc.name_ar, value, flag: 'normal' }], pid))[0];
  const high = await run('150');
  assert.equal(high.flag, 'high');
  assert.equal(high.referenceRange, '70 - 110');
  assert.equal((await run('90')).flag, 'normal');
  assert.equal((await run('50')).flag, 'low');

  // typing a new range for the same test replaces the old one instead of piling up
  const again = await catalog.saveRange({ testId: saved.id, name: svc.name_ar, range: '60 - 100' }, admin);
  assert.equal(again.id, saved.id);
  assert.equal(again.items.length, 1);
  assert.equal(again.items[0].ranges.length, 1);
  assert.equal((await run('105')).flag, 'high');
});
