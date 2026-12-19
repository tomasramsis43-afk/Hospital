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

test('yes/no tests flag a positive result as abnormal', () => {
  const yesNo = { negative: true };
  for (const v of ['Negative', 'negative', 'Non-reactive', 'سالب']) assert.equal(catalog.flagFor(v, yesNo), 'normal');
  for (const v of ['Positive', 'Reactive', '+', 'موجب']) assert.equal(catalog.flagFor(v, yesNo), 'abnormal');
  assert.equal(catalog.flagFor('trace', yesNo), null);
});

test('a range kept for one sex or age band is used only for the patient it fits', () => {
  const creatinine = [{ sex: 'male', low: 0.6, high: 1.1 }, { sex: 'female', low: 0.5, high: 1 }];
  assert.deepEqual(catalog.matchRange(creatinine, { gender: 'male', age: 30 }), creatinine[0]);
  assert.deepEqual(catalog.matchRange(creatinine, { gender: 'female', age: 30 }), creatinine[1]);
  assert.equal(catalog.matchRange(creatinine, { gender: null, age: 30 }), null);
  const psa = [{ sex: 'male', ageMax: 39, high: 2.5 }, { sex: 'male', ageMin: 40, ageMax: 49, high: 3.5 }];
  assert.equal(catalog.matchRange(psa, { gender: 'male', age: 45 }).high, 3.5);
  assert.equal(catalog.matchRange(psa, { gender: 'female', age: 45 }), null);
});

test('the shipped ranges flag results by the patient sex and word the yes/no tests', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const code = (c) => pool.query(
    `SELECT l.id, l.items FROM lab_tests l JOIN services s ON s.id = l.service_id WHERE s.code = $1 AND l.active`, [c]).then((r) => r.rows[0]);
  const creat = await code('SP-LAB-076');
  const hbsag = await code('SP-LAB-115');
  if (!creat || !hbsag) { t.skip('the price list is not loaded in this database'); return; }
  const mk = async (gender) => (await pool.query(
    "INSERT INTO patients (mrn, full_name, gender, date_of_birth, branch_id) VALUES ($1, 'مريض', $2, '1990-01-01', 1) RETURNING id",
    [uniq('SR-'), gender])).rows[0].id;
  const male = await mk('male');
  const female = await mk('female');
  const run = async (row, name, value, pid) => (await catalog.applyCatalog(pool, [{ code: `T${row.id}`, name, value, flag: 'normal' }], pid))[0];
  const name = creat.items[0].name;
  assert.equal((await run(creat, name, '1.05', male)).flag, 'normal');
  assert.equal((await run(creat, name, '1.05', female)).flag, 'high');
  assert.equal((await run(creat, name, '0.55', male)).flag, 'low');
  assert.equal((await run(creat, name, '1.4', male)).referenceRange, '0.6 - 1.1');
  assert.equal((await run(creat, name, '1.4', female)).referenceRange, '0.5 - 1');
  const hb = hbsag.items[0].name;
  assert.equal((await run(hbsag, hb, '0.2', male)).flag, 'normal');
  assert.equal((await run(hbsag, hb, '5.3', male)).flag, 'high');
});
