/**
 * HR shifts: templates, weekly roster, interaction with approved leaves.
 * Needs an empty, migrated database in DATABASE_URL.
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
  for (const [username, role] of [['sh_gm', 'general_manager'], ['sh_desk', 'reception']]) {
    await auth.createUser({ username, password, fullName: username, roles: [role] });
  }
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const username of ['sh_gm', 'sh_desk']) tok[username] = (await call('/api/auth/login', { username, password })).body.token;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

const gm = () => tok.sh_gm;
const MON = '2030-01-07'; // a Monday
const SUN = '2030-01-13';
let morning; let evening; let a; let b;

test('the three usual shifts are there; managers add shifts, names are unique, times validated', async () => {
  const list = (await call('/api/hr/shifts/templates', null, gm())).body;
  morning = list.find((s) => s.name === 'صباحي');
  evening = list.find((s) => s.name === 'مسائي');
  assert.ok(morning && evening && list.some((s) => s.name === 'سهر'));
  assert.equal(morning.startTime, '08:00'); assert.equal(morning.overnight, false);
  assert.equal(evening.overnight, true, '16:00-00:00 wraps past midnight');
  assert.equal(list.find((s) => s.name === 'سهر').overnight, false, '00:00-08:00 stays inside one calendar day');
  assert.equal((await call('/api/hr/shifts/templates', { name: 'x', startTime: '09:00', endTime: '17:00' }, tok.sh_desk)).status, 403);
  const made = await call('/api/hr/shifts/templates', { name: 'جزئي', startTime: '10:00', endTime: '14:00' }, gm());
  assert.equal(made.status, 201);
  assert.equal((await call('/api/hr/shifts/templates', { name: 'جزئي', startTime: '10:00', endTime: '14:00' }, gm())).status, 409);
  assert.equal((await call('/api/hr/shifts/templates', { name: 'غلط', startTime: '25:00', endTime: '14:00' }, gm())).status, 400);
  assert.equal((await call('/api/hr/shifts/templates', { name: 'غلط', startTime: '10:00', endTime: '10:00' }, gm())).status, 400);
  const off = await call('/api/hr/shifts/templates', { id: made.body.id, name: 'جزئي', startTime: '10:00', endTime: '14:00', isActive: false }, gm());
  assert.equal(off.body.isActive, false);
  assert.ok(!(await call('/api/hr/shifts/templates', null, gm())).body.some((s) => s.name === 'جزئي'), 'inactive shifts leave the picker');
});

test('assign a day and a range, read the roster with coverage, clear', async () => {
  a = (await call('/api/hr/employees', { fullName: 'موظف أ' }, gm())).body;
  b = (await call('/api/hr/employees', { fullName: 'موظف ب' }, gm())).body;
  assert.equal((await call('/api/hr/shifts/assign', { employeeId: a.id, shiftId: morning.id, from: MON, to: SUN }, tok.sh_desk)).status, 403);
  const week = await call('/api/hr/shifts/assign', { employeeId: a.id, shiftId: morning.id, from: MON, to: SUN }, gm());
  assert.deepEqual(week.body, { assigned: 7, skippedLeaveDays: [] });
  await call('/api/hr/shifts/assign', { employeeId: b.id, shiftId: morning.id, from: MON, to: MON }, gm());
  await call('/api/hr/shifts/assign', { employeeId: b.id, shiftId: evening.id, from: MON, to: MON }, gm()); // changes the shift, still one per day

  const roster = (await call(`/api/hr/shifts/roster?from=${MON}&days=7`, null, gm())).body;
  assert.equal(roster.dates.length, 7);
  const rowA = roster.rows.find((r) => r.employeeId === a.id);
  assert.equal(rowA.cells[MON].shiftId, morning.id);
  assert.equal(roster.rows.find((r) => r.employeeId === b.id).cells[MON].shiftId, evening.id);
  assert.equal(roster.coverage[MON][morning.id], 1);
  assert.equal(roster.coverage[MON][evening.id], 1);
  assert.equal(roster.coverage['2030-01-08'][morning.id], 1);

  assert.equal((await call('/api/hr/shifts/assign', { employeeId: a.id, shiftId: morning.id, from: MON, to: '2030-06-01' }, gm())).status, 400, 'range too long');
  assert.equal((await call('/api/hr/shifts/assign', { employeeId: a.id, shiftId: 999999, from: MON }, gm())).status, 404);
  assert.equal((await call('/api/hr/shifts/clear', { employeeId: b.id, from: MON, to: MON }, gm())).body.cleared, 1);
});

test('a day on approved leave cannot be rostered: single day refused, ranges skip it', async () => {
  const lv = (await call('/api/hr/leaves', { employeeId: b.id, type: 'sick', startDate: '2030-01-09', endDate: '2030-01-10' }, gm())).body;
  assert.equal((await call(`/api/hr/leaves/${lv.id}/approve`, {}, gm())).status, 200);
  assert.equal((await call('/api/hr/shifts/assign', { employeeId: b.id, shiftId: morning.id, from: '2030-01-09' }, gm())).status, 409);
  const r = await call('/api/hr/shifts/assign', { employeeId: b.id, shiftId: morning.id, from: MON, to: SUN }, gm());
  assert.equal(r.body.assigned, 5);
  assert.deepEqual(r.body.skippedLeaveDays, ['2030-01-09', '2030-01-10']);
  const roster = (await call(`/api/hr/shifts/roster?from=${MON}&days=7`, null, gm())).body;
  const cell = roster.rows.find((x) => x.employeeId === b.id).cells['2030-01-09'];
  assert.equal(cell.leave, true); assert.equal(cell.shiftId, null);
  assert.equal(roster.coverage['2030-01-09'][morning.id], 1, 'only employee A is on duty that day');
});

test('copy the week to the next one: leave days skipped, repeating it adds nothing', async () => {
  const c = await call('/api/hr/shifts/copy-week', { weekStart: MON }, gm());
  assert.equal(c.status, 200);
  assert.equal(c.body.targetWeekStart, '2030-01-14');
  assert.equal(c.body.copied, 12, 'A: 7 days + B: 5 days');
  const next = (await call('/api/hr/shifts/roster?from=2030-01-14&days=7', null, gm())).body;
  assert.equal(next.rows.find((x) => x.employeeId === a.id).cells['2030-01-14'].shiftId, morning.id);
  assert.equal((await call('/api/hr/shifts/copy-week', { weekStart: MON }, gm())).body.copied, 0);
  // a leave approved for the target week afterwards is not overwritten by a later copy
  const lv = (await call('/api/hr/leaves', { employeeId: a.id, type: 'sick', startDate: '2030-01-21', endDate: '2030-01-21' }, gm())).body;
  await call(`/api/hr/leaves/${lv.id}/approve`, {}, gm());
  const c2 = await call('/api/hr/shifts/copy-week', { weekStart: '2030-01-14' }, gm());
  assert.equal(c2.body.targetWeekStart, '2030-01-21');
  const w3 = (await call('/api/hr/shifts/roster?from=2030-01-21&days=1', null, gm())).body;
  assert.equal(w3.rows.find((x) => x.employeeId === a.id).cells['2030-01-21'].shiftId, null);
});

test('employees who left the hospital are neither rostered nor listed', async () => {
  await call(`/api/hr/employees/${b.id}/terminate`, { reason: 'استقالة' }, gm());
  assert.equal((await call('/api/hr/shifts/assign', { employeeId: b.id, shiftId: morning.id, from: MON }, gm())).status, 404);
  const roster = (await call(`/api/hr/shifts/roster?from=${MON}&days=7`, null, gm())).body;
  assert.ok(!roster.rows.some((r) => r.employeeId === b.id));
});
