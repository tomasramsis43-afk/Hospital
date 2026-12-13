const test = require('node:test');
const assert = require('node:assert');
const { Roles, canGrantRole, permissionsFor } = require('../../../packages/shared/roles');

test('who may hand out which role', () => {
  assert.ok(canGrantRole([Roles.SUPER_ADMIN], Roles.SUPER_ADMIN));
  assert.ok(canGrantRole([Roles.GENERAL_MANAGER], Roles.ACCOUNTANT));
  assert.ok(canGrantRole([Roles.GENERAL_MANAGER], Roles.HR_MANAGER));
  assert.ok(canGrantRole([Roles.IT_ADMIN], Roles.NURSE));
  assert.ok(canGrantRole([Roles.MEDICAL_DIRECTOR], Roles.DOCTOR));
  for (const role of [Roles.SUPER_ADMIN, Roles.IT_ADMIN]) assert.ok(!canGrantRole([Roles.GENERAL_MANAGER], role), role);
  for (const role of [Roles.SUPER_ADMIN, Roles.GENERAL_MANAGER, Roles.ACCOUNTANT, Roles.CASHIER]) assert.ok(!canGrantRole([Roles.IT_ADMIN], role), role);
  assert.ok(!canGrantRole([Roles.MEDICAL_DIRECTOR], Roles.ACCOUNTANT));
});

test('permissions are the union of the roles', () => {
  const mine = permissionsFor([Roles.HR_MANAGER, Roles.NURSE]);
  assert.ok(mine.includes('hr:manage') && mine.includes('nursing:write'));
  assert.strictEqual(new Set(mine).size, mine.length);
});
