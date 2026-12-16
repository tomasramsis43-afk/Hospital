/**
 * HR employee <-> login account link: create/link/unlink, one-to-one rule,
 * specialties synced from the HR catalog, and a linked doctor sees the patients
 * booked under his HR record.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
let server; let base; let adminToken;

async function call(path, body, tok, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const login = async (username, pw = password) => {
  const r = await call('/api/auth/login', { username, password: pw });
  assert.strictEqual(r.status, 200, `login ${username}: ${JSON.stringify(r.body)}`);
  return r.body.token;
};
const digits = () => String(parseInt(crypto.randomBytes(3).toString('hex'), 16) % 100000).padStart(5, '0');

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `hl_admin_${suffix}`, password, fullName: 'Link Admin', roles: ['super_admin'] });
  const app = createApp();
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  adminToken = await login(`hl_admin_${suffix}`);
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await getPool().end().catch(() => {});
});

async function newDoctorEmployee(code, department = 'باطنة') {
  const e = await call('/api/hr/employees', {
    employeeCode: code, fullName: `د. ${code}`, department, jobTitle: 'طبيب', isDoctor: true, specialties: [department]
  }, adminToken);
  assert.strictEqual(e.status, 201, JSON.stringify(e.body));
  return e.body;
}

test('catalog: emergency is a specialty and the hash codes got readable names', async () => {
  const { rows } = await getPool().query("SELECT code FROM medical_specialties WHERE code IN ('EMERGENCY')");
  assert.strictEqual(rows.length, 1);
  const { rows: hashed } = await getPool().query("SELECT code FROM medical_specialties WHERE code LIKE 'HR\\_%' AND name_ar IN ('رمد','قلب','كلي','مسالك')");
  assert.strictEqual(hashed.length, 0, 'known HR specialties must not keep hash codes');
});

test('create an account from the employee, specialties follow HR, one account per employee', async () => {
  const emp = await newDoctorEmployee(`DOC-${suffix}-1`);
  assert.ok(Array.isArray(emp.specialties) && emp.specialties.includes('باطنة'), JSON.stringify(emp));

  const created = await call(`/api/hr/employees/${emp.id}/account`, { username: `doc_${suffix}_1`, password }, adminToken);
  assert.strictEqual(created.status, 201, JSON.stringify(created.body));
  assert.deepStrictEqual(created.body.roles, ['doctor']);

  const { rows } = await getPool().query('SELECT specialties, roles FROM users WHERE id = $1', [created.body.userId]);
  assert.deepStrictEqual(rows[0].specialties, ['باطنة']);

  const list = await call('/api/hr/employees', null, adminToken);
  const row = list.body.find((x) => x.id === emp.id);
  assert.strictEqual(row.userId, created.body.userId);
  assert.strictEqual(row.account.username, `doc_${suffix}_1`);

  // second account for the same employee is refused
  const again = await call(`/api/hr/employees/${emp.id}/account`, { username: `doc_${suffix}_x`, password }, adminToken);
  assert.strictEqual(again.status, 409);

  // the same login cannot be attached to another employee
  const other = await newDoctorEmployee(`DOC-${suffix}-2`, 'أطفال');
  const dup = await call(`/api/hr/employees/${other.id}/account`, { userId: created.body.userId }, adminToken, 'PUT');
  assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));

  // unlink then link to the other employee; specialties follow the new employee
  assert.strictEqual((await call(`/api/hr/employees/${emp.id}/account`, { userId: null }, adminToken, 'PUT')).status, 200);
  const moved = await call(`/api/hr/employees/${other.id}/account`, { userId: created.body.userId }, adminToken, 'PUT');
  assert.strictEqual(moved.status, 200, JSON.stringify(moved.body));
  const after = await getPool().query('SELECT specialties FROM users WHERE id = $1', [created.body.userId]);
  assert.deepStrictEqual(after.rows[0].specialties, ['أطفال']);
});

test('users list shows the linked employee and ignores free-text specialties for linked users', async () => {
  const emp = await newDoctorEmployee(`DOC-${suffix}-3`, 'جراحة');
  const acc = await call(`/api/hr/employees/${emp.id}/account`, { username: `doc_${suffix}_3`, password }, adminToken);
  assert.strictEqual(acc.status, 201);
  const users = await call(`/api/users?q=doc_${suffix}_3`, null, adminToken);
  const u = users.body.find((x) => x.id === acc.body.userId);
  assert.ok(u && u.employee && u.employee.id === emp.id, JSON.stringify(users.body));
  const upd = await call(`/api/users/${u.id}`, { fullName: 'اسم جديد', specialties: ['حاجة تانية'] }, adminToken, 'PATCH');
  assert.strictEqual(upd.status, 200, JSON.stringify(upd.body));
  const { rows } = await getPool().query('SELECT specialties FROM users WHERE id = $1', [u.id]);
  assert.deepStrictEqual(rows[0].specialties, ['جراحة'], 'HR stays the source of specialties');
});

test('a linked doctor can open patients booked under his HR record; others cannot', async () => {
  const emp = await newDoctorEmployee(`DOC-${suffix}-4`, 'باطنة');
  const acc = await call(`/api/hr/employees/${emp.id}/account`, { username: `doc_${suffix}_4`, password }, adminToken);
  // An account HR opens asks for a new password first; this test is about record access.
  await getPool().query('UPDATE users SET must_change_password = false WHERE username = $1', [`doc_${suffix}_4`]);
  assert.strictEqual(acc.status, 201);
  await auth.createUser({ username: `doc_${suffix}_other`, password, fullName: 'Other Doctor', roles: ['doctor'] });

  const p = await call('/api/patients', { fullName: `Scope Patient ${suffix}`, phone: `010${digits()}777` }, adminToken);
  assert.strictEqual(p.status, 201, JSON.stringify(p.body));
  const v = await call('/api/visits', { patientId: p.body.id, specialty: 'باطنة', doctorEmployeeId: emp.id }, adminToken);
  assert.strictEqual(v.status, 201, JSON.stringify(v.body));

  const note = await call('/api/emr/notes', { visitId: v.body.id, chiefComplaint: 'صداع', diagnosis: ['صداع'], plan: 'راحة', specialty: 'باطنة' }, adminToken);
  assert.strictEqual(note.status, 201, JSON.stringify(note.body));

  const mine = await call(`/api/patients/${p.body.id}/notes`, null, await login(`doc_${suffix}_4`));
  assert.strictEqual(mine.status, 200, JSON.stringify(mine.body));
  assert.strictEqual((mine.body.items || mine.body).length, 1, 'the linked doctor must see the note');
  const theirs = await call(`/api/patients/${p.body.id}/notes`, null, await login(`doc_${suffix}_other`));
  const theirList = theirs.status === 200 ? (theirs.body.items || theirs.body) : [];
  assert.strictEqual(theirList.length, 0, 'an unrelated doctor must not see this patient');
});

test('a doctor account made on the users page is moved onto the real HR employee, not duplicated', async () => {
  // the users page creates a doctor user; the system auto-creates a placeholder employee DOC-<id>
  const u = await call('/api/users', { username: `doc_${suffix}_ph`, password, fullName: 'Placeholder Doctor', roles: ['doctor'] }, adminToken);
  assert.strictEqual(u.status, 201, JSON.stringify(u.body));
  const ph = await getPool().query('SELECT id, is_active FROM employees WHERE user_id = $1', [u.body.id]);
  assert.strictEqual(ph.rows.length, 1, 'placeholder employee expected');

  // later HR links the account to the real (imported) employee
  const real = await newDoctorEmployee(`DOC-${suffix}-5`, 'عظام');
  const moved = await call(`/api/hr/employees/${real.id}/account`, { userId: u.body.id }, adminToken, 'PUT');
  assert.strictEqual(moved.status, 200, JSON.stringify(moved.body));
  const rows = await getPool().query('SELECT id, is_active, is_doctor, user_id FROM employees WHERE id = ANY($1)', [[ph.rows[0].id, real.id]]);
  const placeholder = rows.rows.find((r) => r.id === ph.rows[0].id);
  const target = rows.rows.find((r) => r.id === real.id);
  assert.strictEqual(placeholder.user_id, null);
  assert.strictEqual(placeholder.is_active, false);
  assert.strictEqual(target.user_id, u.body.id);

  // HR stays the source: updating the user never rewrites the HR employee or its specialties
  const upd = await call(`/api/users/${u.body.id}`, { fullName: 'اسم من المستخدمين', specialties: ['باطنة'] }, adminToken, 'PATCH');
  assert.strictEqual(upd.status, 200, JSON.stringify(upd.body));
  const after = await getPool().query('SELECT full_name, is_doctor FROM employees WHERE id = $1', [real.id]);
  assert.strictEqual(after.rows[0].full_name, `د. DOC-${suffix}-5`);
  assert.strictEqual(after.rows[0].is_doctor, true);
  const spec = await getPool().query('SELECT specialties FROM users WHERE id = $1', [u.body.id]);
  assert.deepStrictEqual(spec.rows[0].specialties, ['عظام']);
});

test('linking an account cannot hand out the doctor role beyond the caller\'s own rights, nor reach another branch', async () => {
  // the grant rules of the users page apply (assertCanGrantRoles / canGrantRole)
  const gm = await auth.createUser({ username: `hl_gm_${suffix}`, password, fullName: 'Link GM', roles: ['general_manager'] });
  const gmToken = await login(`hl_gm_${suffix}`);
  const emp = await newDoctorEmployee(`DOC-${suffix}-6`, 'باطنة');

  // self-link with addDoctorRole is refused and leaves nothing behind
  const self = await call(`/api/hr/employees/${emp.id}/account`, { userId: gm.id, addDoctorRole: true }, gmToken, 'PUT');
  assert.strictEqual(self.status, 403, JSON.stringify(self.body));
  const { rows: gmRow } = await getPool().query('SELECT roles FROM users WHERE id = $1', [gm.id]);
  assert.deepStrictEqual(gmRow[0].roles, ['general_manager']);
  const { rows: empRow } = await getPool().query('SELECT user_id FROM employees WHERE id = $1', [emp.id]);
  assert.strictEqual(empRow[0].user_id, null, 'the refused link must roll back');

  // an HR manager may link accounts but may not hand out the doctor role (canGrantRole: rx:prescribe is not theirs)
  const clerk = await auth.createUser({ username: `hl_clerk_${suffix}`, password, fullName: 'Link Clerk', roles: ['reception'] });
  await auth.createUser({ username: `hl_hr_${suffix}`, password, fullName: 'Link HR', roles: ['hr_manager'] });
  const hrToken = await login(`hl_hr_${suffix}`);
  const other = await call(`/api/hr/employees/${emp.id}/account`, { userId: clerk.id, addDoctorRole: true }, hrToken, 'PUT');
  assert.strictEqual(other.status, 403, JSON.stringify(other.body));
  const { rows: clerkBefore } = await getPool().query('SELECT roles FROM users WHERE id = $1', [clerk.id]);
  assert.deepStrictEqual(clerkBefore[0].roles, ['reception']);

  // the plain link (no role change) still works for an authorised caller
  const plain = await call(`/api/hr/employees/${emp.id}/account`, { userId: clerk.id }, gmToken, 'PUT');
  assert.strictEqual(plain.status, 200, JSON.stringify(plain.body));
  assert.strictEqual((await call(`/api/hr/employees/${emp.id}/account`, { userId: null }, gmToken, 'PUT')).status, 200);

  // a super admin may still link and add the doctor role
  const ok = await call(`/api/hr/employees/${emp.id}/account`, { userId: clerk.id, addDoctorRole: true }, adminToken, 'PUT');
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  const { rows: clerkRow } = await getPool().query('SELECT roles FROM users WHERE id = $1', [clerk.id]);
  assert.ok(clerkRow[0].roles.includes('doctor'));

  // an account in another branch is not reachable from this branch
  const { rows: [b2] } = await getPool().query(
    'INSERT INTO branches (name, code) VALUES ($1, $2) RETURNING id', [`Link branch ${suffix}`, `HL-${suffix}`]);
  const far = await auth.createUser({ username: `hl_far_${suffix}`, password, fullName: 'Far User', roles: ['reception'], branchId: b2.id });
  const emp2 = await newDoctorEmployee(`DOC-${suffix}-7`, 'باطنة');
  const cross = await call(`/api/hr/employees/${emp2.id}/account`, { userId: far.id }, gmToken, 'PUT');
  assert.strictEqual(cross.status, 404, JSON.stringify(cross.body));
  const { rows: emp2Row } = await getPool().query('SELECT user_id FROM employees WHERE id = $1', [emp2.id]);
  assert.strictEqual(emp2Row[0].user_id, null);
});
