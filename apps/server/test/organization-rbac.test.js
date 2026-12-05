const test = require('node:test');
const assert = require('node:assert/strict');
const { hasPermission, Roles } = require('../../../packages/shared/roles');
const { isApprovalStepEligible } = require('../src/modules/approvals/approval.service');

test('approval permissions follow least privilege', () => {
  assert.equal(hasPermission([Roles.GENERAL_MANAGER], 'approval:manage'), true);
  assert.equal(hasPermission([Roles.FINANCIAL_DIRECTOR], 'approval:act'), true);
  assert.equal(hasPermission([Roles.DOCTOR], 'approval:manage'), false);
  assert.equal(hasPermission([Roles.NURSE], 'approval:act'), false);
});

test('department supervisors can request but cannot configure workflows', () => {
  assert.equal(hasPermission([Roles.RECEPTION_SUPERVISOR], 'approval:request'), true);
  assert.equal(hasPermission([Roles.RECEPTION_SUPERVISOR], 'approval:manage'), false);
});

test('system administrator bypass remains explicit and limited to the named super role', () => {
  assert.equal(hasPermission([Roles.SUPER_ADMIN], 'approval:manage'), true);
  assert.equal(hasPermission([Roles.IT_ADMIN], 'approval:manage'), false);
});

test('non-clinical management and diagnostic technicians cannot write or read the full EMR', () => {
  assert.equal(hasPermission([Roles.GENERAL_MANAGER], 'emr:read'), false);
  assert.equal(hasPermission([Roles.LAB_TECH], 'emr:read'), false);
  assert.equal(hasPermission([Roles.RADIOLOGY_TECH], 'emr:read'), false);
  assert.equal(hasPermission([Roles.LAB_TECH], 'order:create'), false);
  assert.equal(hasPermission([Roles.RADIOLOGY_TECH], 'order:create'), false);
});

test('diagnostic technicians retain only their result-entry permissions', () => {
  assert.equal(hasPermission([Roles.LAB_TECH], 'lab:result'), true);
  assert.equal(hasPermission([Roles.LAB_TECH], 'radiology:report'), false);
  assert.equal(hasPermission([Roles.RADIOLOGY_TECH], 'radiology:report'), true);
  assert.equal(hasPermission([Roles.RADIOLOGY_TECH], 'lab:result'), false);
});

test('approval inbox eligibility enforces role, permission, and amount bounds', () => {
  const finance = { id: 20, roles: [Roles.FINANCIAL_DIRECTOR] };
  assert.equal(isApprovalStepEligible({ required_role_code: undefined, required_permission_code: 'approval:act', amount: 100, min_amount: 50, max_amount: 500 }, finance), true);
  assert.equal(isApprovalStepEligible({ required_role_code: Roles.ACCOUNTANT, amount: 100 }, finance), false);
  assert.equal(isApprovalStepEligible({ required_permission_code: 'approval:act', amount: 1000, max_amount: 500 }, finance), false);
  assert.equal(isApprovalStepEligible({ required_permission_code: 'accounting:manage', amount: 100 }, finance), true);
});
