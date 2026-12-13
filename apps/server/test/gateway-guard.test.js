/**
 * Gateway guard: the local API accepts the Render gateway (shared token) and the hospital LAN,
 * and refuses anything else that reaches the machine through the public tunnel.
 */
const test = require('node:test');
const assert = require('node:assert');

const { allowGatewayRequest, gatewayGuard } = require('../src/middleware/gatewayGuard');

const originalToken = process.env.GATEWAY_TOKEN;
const originalHosts = process.env.GATEWAY_ALLOWED_HOSTS;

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
  if (originalToken === undefined) delete process.env.GATEWAY_TOKEN;
  else process.env.GATEWAY_TOKEN = originalToken;
  if (originalHosts === undefined) delete process.env.GATEWAY_ALLOWED_HOSTS;
  else process.env.GATEWAY_ALLOWED_HOSTS = originalHosts;
});

test('without GATEWAY_TOKEN the guard is disabled', () => {
  delete process.env.GATEWAY_TOKEN;
  assert.equal(allowGatewayRequest(request({ host: 'hospital.onrender.com' })), true);
});

test('the gateway token is accepted from a public host', () => {
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  assert.equal(allowGatewayRequest(request({
    host: 'hospital.onrender.com',
    'x-gateway-token': 'test-secret-token'
  })), true);
});

test('a public host without the gateway token is refused', () => {
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  assert.equal(allowGatewayRequest(request({ host: 'hospital.onrender.com' })), false);
  assert.equal(allowGatewayRequest(request({
    host: 'hospital.onrender.com',
    'x-gateway-token': 'wrong-token'
  })), false);
});

test('direct access from the hospital LAN stays allowed', () => {
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  assert.equal(allowGatewayRequest(request({ host: '192.168.100.156:3000' })), true);
  assert.equal(allowGatewayRequest(request({ host: 'localhost:3000' })), true);
  assert.equal(allowGatewayRequest(request({ host: '10.0.0.5' })), true);
  assert.equal(allowGatewayRequest(request({ host: '172.20.1.4:3000' })), true);
});

test('extra hostnames can be allowed explicitly', () => {
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  process.env.GATEWAY_ALLOWED_HOSTS = 'hospital.example.com, clinic.example.com';
  assert.equal(allowGatewayRequest(request({ host: 'hospital.example.com' })), true);
  assert.equal(allowGatewayRequest(request({ host: 'other.example.com' })), false);
});

test('the middleware answers 403 without calling next', () => {
  process.env.GATEWAY_TOKEN = 'test-secret-token';
  const res = response();
  let nextCalled = false;
  gatewayGuard()(request({ host: 'hospital.onrender.com' }), res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, 'FORBIDDEN');
});
