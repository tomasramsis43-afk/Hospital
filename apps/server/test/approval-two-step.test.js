/**
 * A supervisor who has two-step verification on approves a discount, price or refund with the
 * password and a code from their app, as they sign in. The code is single use.
 * Needs a migrated database.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const totp = require('../src/core/auth/totp');

const password = `Ap-${crypto.randomBytes(9).toString('hex')}`;
const sfx = crypto.randomBytes(3).toString('hex');
const withMfa = `ap_mfa_${sfx}`;
const plain = `ap_plain_${sfx}`;
let server, base, secret;

async function call(path, body, tok) {
  const res = await fetch(base + '/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const codeAt = (steps) => totp.totp(secret, Date.now() + steps * 30000);
async function rejects(fn, re) {
  await assert.rejects(fn, (e) => {
    assert.strictEqual(e.statusCode, 401, `${e.statusCode} ${e.message}`);
    if (re) assert.match(e.message, re);
    return true;
  });
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await auth.createUser({ username: withMfa, password, fullName: 'AP MFA', roles: ['general_manager'] });
  await auth.createUser({ username: plain, password, fullName: 'AP Plain', roles: ['general_manager'] });
  const token = (await call('/auth/login', { username: withMfa, password })).body.token;
  secret = (await call('/auth/2fa/setup', {}, token)).body.secret;
  const enabled = await call('/auth/2fa/enable', { code: codeAt(0) }, token);
  assert.strictEqual(enabled.status, 200, JSON.stringify(enabled.body));
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('a supervisor with two-step verification on needs a code to approve, once per code', async () => {
  await assert.rejects(() => auth.verifyCredentials(withMfa, password, 'discount:approve'), (e) => {
    assert.strictEqual(e.statusCode, 401);
    assert.strictEqual(e.details?.approvalCodeRequired, true);
    return true;
  });
  await rejects(() => auth.verifyCredentials(withMfa, password, 'discount:approve', '000000'), /غير صحيح/);
  const code = codeAt(1);
  const approver = await auth.verifyCredentials(withMfa, password, 'discount:approve', code);
  assert.strictEqual(approver.username, withMfa);
  // The same code cannot approve a second time.
  await rejects(() => auth.verifyCredentials(withMfa, password, 'discount:approve', code));
  // A wrong password is refused before any code is asked for.
  await rejects(() => auth.verifyCredentials(withMfa, 'wrong-password', 'discount:approve', codeAt(1)), /بيانات اعتماد المشرف/);
});

test('a supervisor without two-step verification approves with the password as before', async () => {
  const approver = await auth.verifyCredentials(plain, password, 'discount:approve');
  assert.strictEqual(approver.username, plain);
});
