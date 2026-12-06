/**
 * HR staff categories: doctors, nursing, technicians, pharmacy, admin, support, other.
 * The category groups employees on the HR screen only; permissions are not affected.
 * Needs an empty, migrated database.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
let server; let base;
const tok = {};

async function call(path, body, token, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  const users = [['sc_gm', 'general_manager'], ['sc_desk', 'reception']];
  for (const [username, role] of users) await auth.createUser({ username, password, fullName: username, roles: [role] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [username] of users) tok[username] = (await call('/api/auth/login', { username, password })).body.token;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('an employee saved without a category is "other"; a nurse is saved as nursing', async () => {
  const plain = await call('/api/hr/employees', { fullName: 'موظف بدون فئة' }, tok.sc_gm);
  assert.equal(plain.status, 201);
  assert.equal(plain.body.staffCategory, 'other');
  assert.equal(plain.body.isDoctor, false);
  const nurse = await call('/api/hr/employees', { fullName: 'ممرضة تجريبية', staffCategory: 'nursing' }, tok.sc_gm);
  assert.equal(nurse.status, 201);
  assert.equal(nurse.body.staffCategory, 'nursing');
  assert.equal(nurse.body.isDoctor, false);
});

test('the doctor category and the doctor flag always agree', async () => {
  const byFlag = await call('/api/hr/employees', { fullName: 'طبيب بالعلامة', isDoctor: true, specialties: ['باطنة'] }, tok.sc_gm);
  assert.equal(byFlag.status, 201);
  assert.equal(byFlag.body.staffCategory, 'doctor');
  const byCategory = await call('/api/hr/employees', { fullName: 'طبيب بالفئة', staffCategory: 'doctor', specialties: ['أطفال'] }, tok.sc_gm);
  assert.equal(byCategory.status, 201);
  assert.equal(byCategory.body.isDoctor, true);
  // a doctor still needs a specialty
  const noSpecialty = await call('/api/hr/employees', { fullName: 'طبيب بلا تخصص', staffCategory: 'doctor' }, tok.sc_gm);
  assert.equal(noSpecialty.status, 400);
});

test('changing the category with PATCH moves the employee and updates the doctor flag', async () => {
  const created = (await call('/api/hr/employees', { fullName: 'موظف للنقل', staffCategory: 'admin' }, tok.sc_gm)).body;
  assert.equal(created.staffCategory, 'admin');
  const toTech = await call(`/api/hr/employees/${created.id}`, { staffCategory: 'technician' }, tok.sc_gm, 'PATCH');
  assert.equal(toTech.status, 200);
  assert.equal(toTech.body.staffCategory, 'technician');
  const doc = (await call('/api/hr/employees', { fullName: 'طبيب سيترك الطب', isDoctor: true, specialties: ['جراحة'] }, tok.sc_gm)).body;
  const demoted = await call(`/api/hr/employees/${doc.id}`, { staffCategory: 'nursing' }, tok.sc_gm, 'PATCH');
  assert.equal(demoted.status, 200);
  assert.equal(demoted.body.staffCategory, 'nursing');
  assert.equal(demoted.body.isDoctor, false);
});

test('an unknown category is rejected, and the list returns each employee category', async () => {
  const bad = await call('/api/hr/employees', { fullName: 'فئة خاطئة', staffCategory: 'wizard' }, tok.sc_gm);
  assert.equal(bad.status, 400);
  const list = await call('/api/hr/employees?all=1', null, tok.sc_gm);
  assert.equal(list.status, 200);
  assert.ok(list.body.every((e) => typeof e.staffCategory === 'string'));
  assert.ok(list.body.some((e) => e.staffCategory === 'nursing'));
});

test('categories do not change permissions: reception still cannot manage employees', async () => {
  assert.equal((await call('/api/hr/employees', { fullName: 'x', staffCategory: 'nursing' }, tok.sc_desk)).status, 403);
});
