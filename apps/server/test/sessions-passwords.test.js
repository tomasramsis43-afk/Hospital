/**
 * Sign-in sessions an administrator can see and end, password change by the user, and an
 * administrator's reset that makes the user choose a new password. Requires a migrated DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const { passwordProblems, temporaryPassword } = require('../src/modules/auth/sessions.service');

const password = 'Sess-tests-1234';
const tag = crypto.randomBytes(3).toString('hex');
const U = { admin: `ss_admin_${tag}`, desk: `ss_desk_${tag}`, nurse: `ss_nurse_${tag}`, gone: `ss_gone_${tag}` };
let server, base, pool, admin;

async function call(path, { method, body, token } = {}) {
  const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, {
    method: method || (body !== undefined ? 'POST' : 'GET'), headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const login = (username, pw = password) => call('/api/auth/login', { body: { username, password: pw } });
const userId = async (username) => (await pool.query('SELECT id FROM users WHERE username = $1', [username])).rows[0].id;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  pool = getPool();
  await auth.createUser({ username: U.admin, password, fullName: 'Sessions Admin', roles: ['super_admin'] });
  await auth.createUser({ username: U.desk, password, fullName: 'Sessions Desk', roles: ['reception'] });
  await auth.createUser({ username: U.nurse, password, fullName: 'Sessions Nurse', roles: ['nurse'] });
  await auth.createUser({ username: U.gone, password, fullName: 'Sessions Gone', roles: ['nurse'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await login(U.admin)).body.token;
});

test.after(async () => {
  server.close();
  await pool.end().catch(() => {});
});

test('password rules: length, letters and digits, not the username', () => {
  assert.deepEqual(passwordProblems('Good-pass-2026', 'someone'), []);
  assert.ok(passwordProblems('short1', 'x').length);
  assert.ok(passwordProblems('onlyletterslong', 'x').some((m) => /حروف وأرقام/.test(m)));
  assert.ok(passwordProblems('ahmed-2026-pass', 'Ahmed').some((m) => /اسم المستخدم/.test(m)));
  const temp = temporaryPassword();
  assert.deepEqual(passwordProblems(temp, 'anyone'), [], temp);
});

test('each sign-in is a session the user and the administrator can see', async () => {
  const first = await login(U.desk);
  assert.equal(first.status, 200);
  assert.equal(first.body.previousLoginAt, null, 'first sign-in has no earlier one');
  const second = await login(U.desk);
  assert.ok(second.body.previousLoginAt, 'the second sign-in shows when the first was');

  const mine = await call('/api/auth/sessions', { token: second.body.token });
  assert.equal(mine.status, 200);
  assert.equal(mine.body.length, 2);
  assert.equal(mine.body.filter((s) => s.current).length, 1);

  const id = await userId(U.desk);
  const listed = await call(`/api/sessions?userId=${id}`, { token: admin });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.length, 2);
  assert.ok(listed.body.every((s) => s.username === U.desk && s.createdAt && s.lastSeenAt));
  assert.equal((await call('/api/sessions', { token: second.body.token })).status, 403, 'reception cannot list sessions');
});

test('the administrator ends a session and its token stops working at once', async () => {
  const a = await login(U.nurse);
  const b = await login(U.nurse);
  const listed = await call(`/api/sessions?userId=${await userId(U.nurse)}`, { token: admin });
  const sessions = (await call('/api/auth/sessions', { token: a.body.token })).body;
  const target = sessions.find((s) => s.current);
  assert.ok(listed.body.some((s) => s.id === target.id));

  assert.equal((await call(`/api/sessions/${target.id}/end`, { body: {}, token: admin })).status, 200);
  assert.equal((await call('/api/auth/me', { token: a.body.token })).status, 401, 'the ended session is refused');
  assert.equal((await call('/api/auth/me', { token: b.body.token })).status, 200, 'the other session is untouched');
  assert.equal((await call(`/api/sessions/${target.id}/end`, { body: {}, token: admin })).status, 409);
  assert.equal((await call('/api/sessions/not-a-uuid/end', { body: {}, token: admin })).status, 404);

  const own = (await call('/api/auth/sessions', { token: admin })).body.find((s) => s.current);
  assert.equal((await call(`/api/sessions/${own.id}/end`, { body: {}, token: admin })).status, 400, 'use sign-out for your own session');

  const all = await call(`/api/users/${await userId(U.nurse)}/sessions/end`, { body: {}, token: admin });
  assert.equal(all.status, 200);
  assert.ok(all.body.ended >= 1);
  assert.equal((await call('/api/auth/me', { token: b.body.token })).status, 401);
});

test('signing out ends the session; a user can end their other sessions', async () => {
  const a = await login(U.nurse);
  const b = await login(U.nurse);
  assert.equal((await call('/api/auth/logout', { body: {}, token: a.body.token })).status, 200);
  assert.equal((await call('/api/auth/me', { token: a.body.token })).status, 401);
  const c = await login(U.nurse);
  const ended = await call('/api/auth/sessions/end-others', { body: {}, token: c.body.token });
  assert.equal(ended.status, 200);
  assert.ok(ended.body.ended >= 1);
  assert.equal((await call('/api/auth/me', { token: b.body.token })).status, 401);
  assert.equal((await call('/api/auth/me', { token: c.body.token })).status, 200);
});

test('a user changes their own password; other sessions end and old passwords are refused', async () => {
  const other = await login(U.desk);
  const me = await login(U.desk);
  const tok = me.body.token;
  const change = (currentPassword, newPassword) => call('/api/auth/password', { body: { currentPassword, newPassword }, token: tok });

  assert.equal((await change('wrong-password-1', 'Brand-new-2026')).status, 400);
  const weak = await change(password, 'abc');
  assert.equal(weak.status, 400);
  assert.ok(weak.body.error.details.problems.length >= 1);
  assert.equal((await change(password, password)).status, 400, 'not the same password again');

  const ok = await change(password, 'Brand-new-2026');
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(ok.body.token);
  assert.equal((await call('/api/auth/me', { token: ok.body.token })).status, 200, 'this device stays signed in');
  assert.equal((await call('/api/auth/me', { token: other.body.token })).status, 401, 'other devices are signed out');
  assert.equal((await login(U.desk)).status, 401, 'old password no longer works');
  assert.equal((await login(U.desk, 'Brand-new-2026')).status, 200);

  const back = await call('/api/auth/password', { body: { currentPassword: 'Brand-new-2026', newPassword: password }, token: ok.body.token });
  assert.equal(back.status, 400, 'one of the last passwords is refused');
});

test('an administrator reset forces a new password at the next sign-in', async () => {
  const before = await login(U.gone);
  const id = await userId(U.gone);
  const deskTok = (await login(U.desk, 'Brand-new-2026')).body.token;
  assert.equal((await call(`/api/users/${id}/reset-password`, { body: {}, token: deskTok })).status, 403);
  assert.equal((await call(`/api/users/${await userId(U.admin)}/reset-password`, { body: {}, token: admin })).status, 400, 'not your own');

  const reset = await call(`/api/users/${id}/reset-password`, { body: {}, token: admin });
  assert.equal(reset.status, 200);
  const temp = reset.body.temporaryPassword;
  assert.ok(temp);
  assert.equal((await call('/api/auth/me', { token: before.body.token })).status, 401, 'signed out everywhere');

  const signed = await login(U.gone, temp);
  assert.equal(signed.status, 200);
  assert.equal(signed.body.user.mustChangePassword, true);
  const t = signed.body.token;
  const blocked = await call('/api/auth/sessions', { token: t });
  assert.equal(blocked.status, 200, 'own account endpoints stay open');
  const other = await call('/api/users/doctors', { token: t });
  assert.equal(other.status, 403);
  assert.equal(other.body.error.code, 'PASSWORD_CHANGE_REQUIRED');

  const changed = await call('/api/auth/password', { body: { currentPassword: temp, newPassword: 'Mine-at-last-77' }, token: t });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.user.mustChangePassword, false);
  assert.equal((await call('/api/users/doctors', { token: changed.body.token })).status, 200);
});

test('a password set by an administrator in the user form also forces a change', async () => {
  const id = await userId(U.nurse);
  const upd = await call(`/api/users/${id}`, { method: 'PATCH', body: { password: 'Admin-set-2026x' }, token: admin });
  assert.equal(upd.status, 200, JSON.stringify(upd.body));
  const signed = await login(U.nurse, 'Admin-set-2026x');
  assert.equal(signed.body.user.mustChangePassword, true);
});

test('an account an administrator opens asks for a new password at the first sign-in', async () => {
  const tag3 = crypto.randomBytes(3).toString('hex');
  const created = await call('/api/users', { body: { username: `ss_new_${tag3}`, password: 'Opened-by-admin-26', fullName: 'New', roles: ['nurse'] }, token: admin });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const signed = await login(`ss_new_${tag3}`, 'Opened-by-admin-26');
  assert.equal(signed.status, 200);
  assert.equal(signed.body.user.mustChangePassword, true);
  const other = await call('/api/users/doctors', { token: signed.body.token });
  assert.equal(other.body.error?.code, 'PASSWORD_CHANGE_REQUIRED');
});

test('deactivating a user ends their sessions', async () => {
  const tag2 = crypto.randomBytes(3).toString('hex');
  await auth.createUser({ username: `ss_off_${tag2}`, password, fullName: 'Off', roles: ['nurse'] });
  const t = (await login(`ss_off_${tag2}`)).body.token;
  const id = await userId(`ss_off_${tag2}`);
  assert.equal((await call(`/api/users/${id}/deactivate`, { body: {}, token: admin })).status, 200);
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM user_sessions WHERE user_id = $1 AND ended_at IS NULL', [id]);
  assert.equal(rows[0].n, 0);
  assert.equal((await call('/api/auth/me', { token: t })).status, 401);
});

test('no reset or set of a password on an account whose rights match or exceed the caller\'s', async () => {
  const gm = await auth.createUser({ username: `ss_gm_${tag}`, password, fullName: 'Sessions GM', roles: ['general_manager'] });
  const gm2 = await auth.createUser({ username: `ss_gm2_${tag}`, password, fullName: 'Sessions GM 2', roles: ['general_manager'] });
  const fd = await auth.createUser({ username: `ss_fd_${tag}`, password, fullName: 'Sessions FD', roles: ['financial_director'] });
  const it = await auth.createUser({ username: `ss_it_${tag}`, password, fullName: 'Sessions IT', roles: ['it_admin'] });
  const gmTok = (await login(gm.username)).body.token;
  const itTok = (await login(it.username)).body.token;
  assert.ok(gmTok && itTok);

  // a general manager cannot take over a peer general manager (the finance director is his to manage)
  for (const target of [gm2]) {
    const r = await call(`/api/users/${target.id}/reset-password`, { body: {}, token: gmTok });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    const p = await call(`/api/users/${target.id}`, { method: 'PATCH', body: { password: 'Taken-over-2026' }, token: gmTok });
    assert.equal(p.status, 403, JSON.stringify(p.body));
    assert.equal((await login(target.username, 'Taken-over-2026')).status, 401);
    assert.equal((await login(target.username)).status, 200, 'the owner\'s password is untouched');
  }
  // nor can IT admin reset a finance director or a general manager
  for (const target of [fd, gm2]) {
    assert.equal((await call(`/api/users/${target.id}/reset-password`, { body: {}, token: itTok })).status, 403);
  }

  // a general manager still resets an account whose rights are within his own
  const desk = await auth.createUser({ username: `ss_qual_${tag}`, password, fullName: 'Sessions Quality', roles: ['quality'] });
  const ok = await call(`/api/users/${desk.id}/reset-password`, { body: {}, token: gmTok });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  // and IT admin still resets the staff roles it hands out (reception, nurse...)
  const clerk = await auth.createUser({ username: `ss_rec_${tag}`, password, fullName: 'Sessions Reception', roles: ['reception'] });
  const itOk = await call(`/api/users/${clerk.id}/reset-password`, { body: {}, token: itTok });
  assert.equal(itOk.status, 200, JSON.stringify(itOk.body));

  // the account's own password still changes through the user form, and super_admin keeps the override
  const own = await call(`/api/users/${gm.id}`, { method: 'PATCH', body: { password: 'Own-change-2026x' }, token: gmTok });
  assert.equal(own.status, 200, JSON.stringify(own.body));
  const sa = await call(`/api/users/${fd.id}/reset-password`, { body: {}, token: admin });
  assert.equal(sa.status, 200, JSON.stringify(sa.body));
});
