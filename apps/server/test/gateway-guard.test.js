/**
 * Gateway guard: the local API accepts the Render gateway (shared token) and the hospital LAN,
 * and refuses anything else that reaches the machine through the public tunnel.
 */
const test = require('node:test');
const assert = require('node:assert');

const { allowGatewayRequest, gatewayGuard } = require('../src/middleware/gatewayGuard');
const { canJoinDepartmentRoom, branchScopedRooms } = require('../src/realtime/gateway');
const { safeSpreadsheetText } = require('../src/modules/report-exports/report-exports.service');

const originalToken = process.env.GATEWAY_TOKEN;
const originalHosts = process.env.GATEWAY_ALLOWED_HOSTS;
const originalFlag = process.env.LOCAL_API_GUARD;

function request(headers = {}) {
  return { headers, socket: { remoteAddress: '127.0.0.1' } };
}

function response() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test.after(() => {
  const restore = (name, value) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  restore('GATEWAY_TOKEN', originalToken);
  restore('GATEWAY_ALLOWED_HOSTS', originalHosts);
  restore('LOCAL_API_GUARD', originalFlag);
});

test('without LOCAL_API_GUARD the guard is disabled, even with a token', () => {
  delete process.env.LOCAL_API_GUARD;
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  assert.equal(allowGatewayRequest(request({ host: 'hospital.onrender.com' })), true);
});

test('the gateway token is accepted from a public host', () => {
  process.env.LOCAL_API_GUARD = 'true';
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  assert.equal(allowGatewayRequest(request({
    host: 'hospital.onrender.com',
    'x-gateway-token': 'test-secret-token'
  })), true);
});

test('a public host without the gateway token is refused', () => {
  process.env.LOCAL_API_GUARD = 'true';
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  assert.equal(allowGatewayRequest(request({ host: 'hospital.onrender.com' })), false);
  assert.equal(allowGatewayRequest(request({
    host: 'hospital.onrender.com',
    'x-gateway-token': 'wrong-token'
  })), false);
});

test('a guard without a configured token still blocks public hosts', () => {
  process.env.LOCAL_API_GUARD = 'true';
  delete process.env.GATEWAY_TOKEN;
  assert.equal(allowGatewayRequest(request({ host: 'hospital.onrender.com' })), false);
  assert.equal(allowGatewayRequest(request({ host: '192.168.100.156:3000' })), true);
});

test('direct access from the hospital LAN stays allowed', () => {
  process.env.LOCAL_API_GUARD = 'true';
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  assert.equal(allowGatewayRequest(request({ host: '192.168.100.156:3000' })), true);
  assert.equal(allowGatewayRequest(request({ host: 'localhost:3000' })), true);
  assert.equal(allowGatewayRequest(request({ host: '10.0.0.5' })), true);
  assert.equal(allowGatewayRequest(request({ host: '172.20.1.4:3000' })), true);
});

test('a spoofed private Host cannot bypass the guard through a proxy', () => {
  process.env.LOCAL_API_GUARD = 'true';
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  assert.equal(allowGatewayRequest(request({
    host: '192.168.100.156:3000',
    'x-forwarded-for': '203.0.113.9'
  })), false);
  assert.equal(allowGatewayRequest(request({
    host: 'localhost:3000',
    'x-forwarded-host': 'desktop.tailnet.ts.net'
  })), false);
});

test('the gateway token still wins when the proxy adds its headers', () => {
  process.env.LOCAL_API_GUARD = 'true';
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  assert.equal(allowGatewayRequest(request({
    host: 'desktop.tailnet.ts.net',
    'x-gateway-token': 'test-secret-token',
    'x-forwarded-for': '203.0.113.9',
    'x-forwarded-proto': 'https'
  })), true);
});

test('extra hostnames can be allowed explicitly', () => {
  process.env.LOCAL_API_GUARD = 'true';
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  process.env.GATEWAY_ALLOWED_HOSTS = 'hospital.example.com, clinic.example.com';
  assert.equal(allowGatewayRequest(request({ host: 'hospital.example.com' })), true);
  assert.equal(allowGatewayRequest(request({ host: 'other.example.com' })), false);
});

test('the middleware answers 403 without calling next', () => {
  process.env.LOCAL_API_GUARD = 'true';
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  const res = response();
  let nextCalled = false;
  gatewayGuard()(request({ host: 'hospital.onrender.com' }), res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, 'FORBIDDEN');
});

test('department realtime rooms enforce role allowlists', () => {
  assert.equal(canJoinDepartmentRoom('lab', ['lab_tech']), true);
  assert.equal(canJoinDepartmentRoom('lab', ['doctor']), true);
  assert.equal(canJoinDepartmentRoom('lab', ['reception']), false);
  assert.equal(canJoinDepartmentRoom('radiology', ['radiology_tech']), true);
  assert.equal(canJoinDepartmentRoom('radiology', ['accountant']), false);
  assert.equal(canJoinDepartmentRoom('clinic', ['nurse']), true);
  assert.equal(canJoinDepartmentRoom('ward', ['nurse']), true);
  assert.equal(canJoinDepartmentRoom('ward', ['lab_tech']), false);
  assert.equal(canJoinDepartmentRoom('er', ['er']), true);
  assert.equal(canJoinDepartmentRoom('er', ['patient_portal']), false);
});

test('branch-sensitive realtime events are scoped to role and branch', () => {
  assert.deepEqual(
    branchScopedRooms(['role:doctor', 'role:nurse', 'branch:2'], { branchId: 2 }),
    ['role:doctor:branch:2', 'role:nurse:branch:2', 'branch:2']
  );
  assert.deepEqual(branchScopedRooms(['role:admin'], {}), []);
  assert.deepEqual(
    branchScopedRooms(['clinic:باطنة', 'queue-display:باطنة'], { branchId: 3 }),
    ['clinic:باطنة:branch:3', 'queue-display:باطنة:branch:3']
  );
});

test('spreadsheet text neutralizes formula and control prefixes', () => {
  assert.equal(safeSpreadsheetText('=HYPERLINK("x")'), "'=HYPERLINK(\"x\")");
  assert.equal(safeSpreadsheetText('+SUM(A1:A2)'), "'+SUM(A1:A2)");
  assert.equal(safeSpreadsheetText('@cmd'), "'@cmd");
  assert.equal(safeSpreadsheetText('Normal supplier'), 'Normal supplier');
});
