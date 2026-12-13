/**
 * Blood bank issue safety: ABO/Rh compatibility, a compatible cross-match before issue, an unknown
 * patient group blocks issue, and emergency release only through blood:override with a reason.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const bloodBank = require('../src/modules/blood-bank/blood-bank.service');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
let server;
let base;
let admin;      // super_admin
let director;   // medical_director: blood:manage, blood:crossmatch, blood:override
let pharmacist; // blood:manage, blood:crossmatch, no override
let labTech;    // blood:crossmatch only

async function call(path, body, tok, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function loginAs(username) {
  const r = await call('/api/auth/login', { username, password });
  assert.strictEqual(r.status, 200, `login ${username}: ${JSON.stringify(r.body)}`);
  return r.body.token;
}

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
let phoneSeq = 0;
async function patient(bloodType) {
  const phone = '011' + String((Math.floor(Math.random() * 1e7) * 10 + (phoneSeq++ % 10))).padStart(8, '0');
  const p = await call('/api/patients', { fullName: `Blood Patient ${suffix} ${phoneSeq}`, phone, ...(bloodType && { bloodType }) }, admin);
  assert.strictEqual(p.status, 201, JSON.stringify(p.body));
  return p.body.id;
}
async function unit(bloodType) {
  const u = await call('/api/blood/units', { bloodType, expiryDate: day(20) }, pharmacist);
  assert.strictEqual(u.status, 201, JSON.stringify(u.body));
  return u.body.id;
}
const crossmatch = (unitId, patientId, result = 'compatible', tok = labTech) =>
  call('/api/blood/crossmatches', { unitId, patientId, result }, tok);
const issue = (unitId, patientId, tok = pharmacist, extra = {}) => call('/api/blood/issue', { unitId, patientId, ...extra }, tok);

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `bx_admin_${suffix}`, password, fullName: 'BX Admin', roles: ['super_admin'] });
  await auth.createUser({ username: `bx_md_${suffix}`, password, fullName: 'BX Director', roles: ['medical_director'] });
  await auth.createUser({ username: `bx_ph_${suffix}`, password, fullName: 'BX Pharmacist', roles: ['pharmacist'] });
  await auth.createUser({ username: `bx_lab_${suffix}`, password, fullName: 'BX Lab', roles: ['lab_tech'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await loginAs(`bx_admin_${suffix}`);
  director = await loginAs(`bx_md_${suffix}`);
  pharmacist = await loginAs(`bx_ph_${suffix}`);
  labTech = await loginAs(`bx_lab_${suffix}`);
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('red-cell compatibility table', () => {
  const ok = (p, u) => { const c = bloodBank.compatibility(p, u); return c.abo && c.rh; };
  for (const u of bloodBank.BLOOD_TYPES) assert.ok(ok('AB+', u), `AB+ receives ${u}`);
  for (const p of bloodBank.BLOOD_TYPES) assert.ok(ok(p, 'O-'), `O- goes to ${p}`);
  assert.ok(!ok('O+', 'A+')); assert.ok(!ok('A+', 'B+')); assert.ok(!ok('B-', 'AB-'));
  assert.ok(ok('A+', 'O+')); assert.ok(ok('B+', 'B-'));
  const neg = bloodBank.compatibility('A-', 'A+');
  assert.ok(neg.abo && !neg.rh, 'Rh-negative patient refuses Rh-positive unit');
  assert.strictEqual(bloodBank.normalizeGroup(' o - '), 'O-');
  assert.strictEqual(bloodBank.normalizeGroup('AB−'), 'AB-');
  assert.strictEqual(bloodBank.normalizeGroup('unknown'), null);
});

test('ABO-incompatible unit is refused even with a cross-match on record', async () => {
  const pid = await patient('O+');
  const uid = await unit('A+');
  assert.strictEqual((await crossmatch(uid, pid)).status, 201);
  const r = await issue(uid, pid);
  assert.strictEqual(r.status, 409, JSON.stringify(r.body));
  const { rows } = await getPool().query('SELECT status FROM blood_units WHERE id = $1', [uid]);
  assert.strictEqual(rows[0].status, 'available');
  // Not even through emergency release.
  assert.strictEqual((await issue(uid, pid, director, { emergencyRelease: true, reason: 'نزيف حاد في الطوارئ' })).status, 409);
});

test('Rh-negative patient gets only Rh-negative units', async () => {
  const pid = await patient('A-');
  const pos = await unit('A+');
  assert.strictEqual((await crossmatch(pos, pid)).status, 201);
  assert.strictEqual((await issue(pos, pid)).status, 409);
  const neg = await unit('O-');
  assert.strictEqual((await crossmatch(neg, pid)).status, 201);
  const r = await issue(neg, pid);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.status, 'issued');
});

test('a compatible cross-match is required before issue; an incompatible latest result blocks', async () => {
  const pid = await patient('B+');
  const uid = await unit('B+');
  const none = await issue(uid, pid);
  assert.strictEqual(none.status, 409, 'no cross-match on record');
  assert.match(none.body.error?.message || JSON.stringify(none.body), /Cross-match|توافق/);

  assert.strictEqual((await crossmatch(uid, pid, 'incompatible')).status, 201);
  assert.strictEqual((await issue(uid, pid)).status, 409, 'incompatible cross-match');

  const good = await crossmatch(uid, pid, 'compatible');
  assert.strictEqual(good.status, 201);
  const r = await issue(uid, pid);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(Number(r.body.crossmatchId), Number(good.body.id));
  assert.strictEqual(r.body.emergencyRelease, false);

  const list = await call(`/api/blood/crossmatches?unitId=${uid}`, null, pharmacist);
  assert.strictEqual(list.status, 200);
  assert.strictEqual(list.body.length, 2);

  // A cross-match for another patient does not count.
  const other = await patient('B+');
  const uid2 = await unit('B-');
  assert.strictEqual((await crossmatch(uid2, other)).status, 201);
  assert.strictEqual((await issue(uid2, pid)).status, 409);
});

test('cross-match entry: permission, validation and unit state', async () => {
  const pid = await patient('AB+');
  const uid = await unit('AB+');
  const recTok = await (async () => {
    await auth.createUser({ username: `bx_rec_${suffix}`, password, fullName: 'BX Rec', roles: ['reception'] });
    return loginAs(`bx_rec_${suffix}`);
  })();
  assert.strictEqual((await crossmatch(uid, pid, 'compatible', recTok)).status, 403);
  assert.strictEqual((await call('/api/blood/crossmatches', { unitId: uid, patientId: pid, result: 'maybe' }, labTech)).status, 400);
  assert.strictEqual((await crossmatch(999999999, pid)).status, 404);
  assert.strictEqual((await crossmatch(uid, 999999999)).status, 404);
  // The lab tech records the cross-match, then issues (blood:manage).
  assert.strictEqual((await crossmatch(uid, pid)).status, 201);
  assert.strictEqual((await issue(uid, pid, labTech)).status, 200);
  assert.strictEqual((await crossmatch(uid, pid)).status, 409, 'issued unit takes no new cross-match');
});

test('unknown patient group blocks issue; emergency O-negative release needs override and a reason', async () => {
  const pid = await patient(null);
  const oneg = await unit('O-');
  assert.strictEqual((await crossmatch(oneg, pid)).status, 201);
  const blocked = await issue(oneg, pid);
  assert.strictEqual(blocked.status, 409, 'group unknown, even with a cross-match');

  // Override without the permission, or without a reason, is refused.
  assert.strictEqual((await issue(oneg, pid, pharmacist, { emergencyRelease: true, reason: 'نزيف حاد في الطوارئ' })).status, 403);
  assert.strictEqual((await issue(oneg, pid, director, { emergencyRelease: true })).status, 400);

  // Emergency release of a non-O-negative unit to an unknown-group patient is refused.
  const opos = await unit('O+');
  assert.strictEqual((await issue(opos, pid, director, { emergencyRelease: true, reason: 'نزيف حاد في الطوارئ' })).status, 409);

  const before = (await getPool().query("SELECT COALESCE(MAX(id), 0) AS m FROM audit_log")).rows[0].m;
  const r = await issue(oneg, pid, director, { emergencyRelease: true, reason: 'نزيف حاد في الطوارئ' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.emergencyRelease, true);
  assert.strictEqual(r.body.overrideReason, 'نزيف حاد في الطوارئ');
  const { rows } = await getPool().query(
    "SELECT after_data FROM audit_log WHERE id > $1 AND action = 'blood.emergency_release' AND entity_id = $2", [before, String(oneg)]);
  assert.strictEqual(rows.length, 1);
  const after = typeof rows[0].after_data === 'string' ? JSON.parse(rows[0].after_data) : rows[0].after_data;
  assert.strictEqual(after.reason, 'نزيف حاد في الطوارئ');
  assert.ok(after.bypassed.includes('patient_group_unknown'));
});

test('emergency release skips the cross-match and the Rh rule but is audited', async () => {
  const pid = await patient('A-');
  const uid = await unit('A+');
  const r = await issue(uid, pid, director, { emergencyRelease: true, reason: 'لا توجد وحدات سالبة متاحة' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const { rows } = await getPool().query(
    "SELECT after_data FROM audit_log WHERE action = 'blood.emergency_release' AND entity_id = $1", [String(uid)]);
  const after = typeof rows[0].after_data === 'string' ? JSON.parse(rows[0].after_data) : rows[0].after_data;
  assert.deepStrictEqual([...after.bypassed].sort(), ['crossmatch', 'rh']);
});
