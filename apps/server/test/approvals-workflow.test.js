/**
 * Approval engine integration tests. Needs an empty, migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const approvals = require('../src/modules/approvals/approval.service');

const password = 'Test-password-123';
let server; let base;

async function call(path, body, token) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}
const login = async (u) => (await call('/api/auth/login', { username: u, password })).body.token;
const tok = {};

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  const users = [['mgr', 'general_manager'], ['sup', 'reception_supervisor'], ['acc', 'accountant'],
    ['fin', 'financial_director'], ['fin2', 'financial_director'], ['doc', 'doctor']];
  for (const [username, role] of users) await auth.createUser({ username, password, fullName: username, roles: [role] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [username] of users) tok[username] = await login(username);

  // Workflows are data, created through the API by management.
  const wf = (code, steps, entityType) => call('/api/approvals/workflows', { code, nameAr: code, entityType, steps }, tok.mgr);
  assert.equal((await wf('PURCHASE_REQ', [
    { nameAr: 'المحاسب', requiredRoleCode: 'accountant' },
    { nameAr: 'المدير المالي', requiredRoleCode: 'financial_director' }], 'purchase_request')).status, 201);
  assert.equal((await wf('TWO_STEP_PERM', [
    { nameAr: 'مرحلة 1', requiredPermissionCode: 'approval:act' },
    { nameAr: 'مرحلة 2', requiredPermissionCode: 'approval:act' }], 'expense_payment')).status, 201);
});

test.after(async () => { server.close(); await getPool().end(); });

const open = (entityId, code = 'PURCHASE_REQ', entityType = 'purchase_request', amount = 500) =>
  call('/api/approvals/requests', { workflowCode: code, entityType, entityId, amount }, tok.sup);
const act = (id, action, who, note) => call(`/api/approvals/requests/${id}/action`, { action, note }, tok[who]);

test('only managers configure workflows; a doctor cannot even open the queue', async () => {
  const denied = await call('/api/approvals/workflows', { code: 'X1', nameAr: 'x', entityType: 'x', steps: [{ nameAr: 'a', requiredRoleCode: 'accountant' }] }, tok.sup);
  assert.equal(denied.status, 403);
  assert.equal((await call('/api/approvals/requests', null, tok.doc)).status, 403);
});

test('stages cannot be skipped, the requester cannot approve, a stage is approved once', async () => {
  const r = await open('PR-1'); assert.equal(r.status, 201);
  assert.equal((await act(r.body.id, 'approve', 'sup')).status, 403, 'requester cannot approve');
  assert.equal((await act(r.body.id, 'approve', 'fin')).status, 403, 'finance cannot jump over the accountant stage');
  const s1 = await act(r.body.id, 'approve', 'acc');
  assert.equal(s1.status, 200); assert.equal(s1.body.currentStepNo, 2); assert.equal(s1.body.status, 'pending');
  assert.equal((await act(r.body.id, 'approve', 'acc')).status, 403, 'accountant cannot take stage 2');
  const s2 = await act(r.body.id, 'approve', 'fin');
  assert.equal(s2.body.status, 'approved');
  assert.equal((await act(r.body.id, 'approve', 'fin2')).status, 409, 'an approved request cannot be approved again');
});

test('a second open request for the same operation is refused', async () => {
  assert.equal((await open('PR-2')).status, 201);
  assert.equal((await open('PR-2')).status, 409);
});

test('the same person cannot approve two stages of one request', async () => {
  const r = await open('EXP-1', 'TWO_STEP_PERM', 'expense_payment');
  assert.equal((await act(r.body.id, 'approve', 'fin')).status, 200);
  assert.equal((await act(r.body.id, 'approve', 'fin')).status, 403);
  assert.equal((await act(r.body.id, 'approve', 'fin2')).body.status, 'approved');
});

test('return for edit, resubmit restarts from stage one; only the requester resubmits', async () => {
  const r = await open('PR-3');
  assert.equal((await act(r.body.id, 'approve', 'acc')).status, 200);
  const back = await act(r.body.id, 'return', 'fin', 'عدّل الكمية');
  assert.equal(back.body.status, 'returned');
  assert.equal((await call(`/api/approvals/requests/${r.body.id}/resubmit`, {}, tok.acc)).status, 403);
  const again = await call(`/api/approvals/requests/${r.body.id}/resubmit`, { amount: 450 }, tok.sup);
  assert.equal(again.status, 200); assert.equal(again.body.status, 'pending'); assert.equal(again.body.currentStepNo, 1);
  assert.equal((await act(r.body.id, 'approve', 'fin')).status, 403, 'earlier approvals do not carry over');
});

test('the requester can cancel their own pending request; rejection needs the stage holder', async () => {
  const r = await open('PR-4');
  assert.equal((await call(`/api/approvals/requests/${r.body.id}/cancel`, { note: 'x' }, tok.acc)).status, 403, 'only the requester cancels through this route');
  assert.equal((await call(`/api/approvals/requests/${r.body.id}/cancel`, { note: 'لم تعد مطلوبة' }, tok.sup)).body.status, 'cancelled');
  const r2 = await open('PR-5');
  assert.equal((await act(r2.body.id, 'reject', 'fin', 'x')).status, 403);
  assert.equal((await act(r2.body.id, 'reject', 'acc', 'سعر مرتفع')).body.status, 'rejected');
});

test('the approved effect runs in the same transaction; a failing effect rolls the approval back', async () => {
  const applied = [];
  approvals.registerHandler('effect_ok', async (client, request) => { applied.push(request.entity_id); });
  approvals.registerHandler('effect_fail', async () => { throw new Error('boom'); });
  const wf = await call('/api/approvals/workflows', { code: 'EFFECT_OK', nameAr: 'e', entityType: 'effect_ok', steps: [{ nameAr: 's', requiredRoleCode: 'accountant' }] }, tok.mgr);
  await call('/api/approvals/workflows', { code: 'EFFECT_FAIL', nameAr: 'f', entityType: 'effect_fail', steps: [{ nameAr: 's', requiredRoleCode: 'accountant' }] }, tok.mgr);
  assert.equal(wf.status, 201);
  const ok = await open('E-1', 'EFFECT_OK', 'effect_ok');
  assert.equal((await act(ok.body.id, 'approve', 'acc')).body.status, 'approved');
  assert.deepEqual(applied, ['E-1']);
  const bad = await open('E-2', 'EFFECT_FAIL', 'effect_fail');
  assert.notEqual((await act(bad.body.id, 'approve', 'acc')).status, 200);
  const { rows } = await getPool().query('SELECT status, executed_at FROM approval_requests WHERE id=$1', [bad.body.id]);
  assert.equal(rows[0].status, 'pending'); assert.equal(rows[0].executed_at, null);
});

test('every decision is in the audit log', async () => {
  const { rows } = await getPool().query("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'approval.%'");
  const actions = rows.map((r) => r.action);
  for (const a of ['approval.request.create', 'approval.approve', 'approval.reject', 'approval.return', 'approval.cancel', 'approval.resubmit']) {
    assert.ok(actions.includes(a), `missing audit action ${a}`);
  }
});

test('the pending list carries each request: number, entity, stage and amount', async () => {
  const r = await open('PR-LIST', 'PURCHASE_REQ', 'purchase_request', 750);
  assert.equal(r.status, 201);
  const list = await call('/api/approvals/requests?status=pending', null, tok.acc);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const row = list.body.find((x) => String(x.id) === String(r.body.id));
  assert.ok(row, 'the new request is listed with its id');
  assert.equal(row.entityId, 'PR-LIST');
  assert.equal(row.currentStepNo, 1);
  assert.equal(Number(row.amount), 750);
});
