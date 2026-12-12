/**
 * Two-factor codes are single use: an authenticator code accepted once cannot sign in again within its
 * validity window, and one backup code cannot open two sessions even when both requests arrive together.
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

const password = 'Test-password-123';
const username = `totp_${crypto.randomBytes(3).toString('hex')}`;
let server, base, secret, backupCodes;

async function call(path, body, tok) {
  const res = await fetch(base + '/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const challenge = async () => (await call('/auth/login', { username, password })).body.challengeToken;
const codeAt = (offsetSteps) => totp.totp(secret, Date.now() + offsetSteps * 30000);

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await auth.createUser({ username, password, fullName: 'TOTP replay', roles: ['reception'] });
  const token = (await call('/auth/login', { username, password })).body.token;
  secret = (await call('/auth/2fa/setup', {}, token)).body.secret;
  const enabled = await call('/auth/2fa/enable', { code: codeAt(0) }, token);
  assert.strictEqual(enabled.status, 200, JSON.stringify(enabled.body));
  backupCodes = enabled.body.backupCodes;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('the code used to switch two-factor on cannot be replayed to sign in', async () => {
  const r = await call('/auth/2fa/verify', { challengeToken: await challenge(), code: codeAt(0) });
  assert.strictEqual(r.status, 401, JSON.stringify(r.body));
});

test('an authenticator code signs in once; the same code again is refused', async () => {
  const code = codeAt(1); // the next 30-second step is still inside the accepted window
  const first = await call('/auth/2fa/verify', { challengeToken: await challenge(), code });
  assert.strictEqual(first.status, 200, JSON.stringify(first.body));
  assert.ok(first.body.token);
  const replay = await call('/auth/2fa/verify', { challengeToken: await challenge(), code });
  assert.strictEqual(replay.status, 401, 'a captured code must not open a second session');
  await getPool().query('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE username = $1', [username]);
});

test('one backup code opens exactly one session, even when sent twice at the same moment', async () => {
  const code = backupCodes[0];
  const [a, b] = await Promise.all([challenge(), challenge()]);
  const results = await Promise.all([
    call('/auth/2fa/verify', { challengeToken: a, code }),
    call('/auth/2fa/verify', { challengeToken: b, code })
  ]);
  const ok = results.filter((r) => r.status === 200);
  assert.strictEqual(ok.length, 1, JSON.stringify(results.map((r) => r.status)));
  const { rows: [u] } = await getPool().query('SELECT totp_backup_codes FROM users WHERE username = $1', [username]);
  assert.strictEqual(u.totp_backup_codes.length, backupCodes.length - 1);
});
