const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const suffix = crypto.randomBytes(4).toString('hex');
const password = 'Test-password-123';
let server;
let base;
let adminToken;
let receptionToken;

async function call(path, body, token, method, headers = {}) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    body
  });
  return res;
}
async function login(username) {
  const res = await call('/api/auth/login', JSON.stringify({ username, password }), null, 'POST', { 'Content-Type': 'application/json' });
  assert.equal(res.status, 200);
  return (await res.json()).token;
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `hr_files_admin_${suffix}`, password, fullName: 'HR Files Admin', roles: ['super_admin'] });
  await auth.createUser({ username: `hr_files_rec_${suffix}`, password, fullName: 'HR Files Reception', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  adminToken = await login(`hr_files_admin_${suffix}`);
  receptionToken = await login(`hr_files_rec_${suffix}`);
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (!isDatabaseMock()) await getPool().end();
});

test('employee contracts and encrypted documents are branch-protected and auditable', async () => {
  const created = await call('/api/hr/employees', JSON.stringify({
    employeeCode: `HR-${suffix}`, fullName: 'موظف اختبار الملف', department: 'تمريض', baseSalary: 12000
  }), adminToken, 'POST', { 'Content-Type': 'application/json' });
  assert.equal(created.status, 201, await created.clone().text());
  const employee = await created.json();
  const otherCreated = await call('/api/hr/employees', JSON.stringify({
    employeeCode: `HR-OTHER-${suffix}`, fullName: 'موظف آخر', department: 'تمريض'
  }), adminToken, 'POST', { 'Content-Type': 'application/json' });
  assert.equal(otherCreated.status, 201, await otherCreated.clone().text());
  const otherEmployee = await otherCreated.json();

  const contract = await call(`/api/hr/employees/${employee.id}/contracts`, JSON.stringify({
    contractNumber: `C-${suffix}`, contractType: 'دوام كامل', startDate: '2026-01-01',
    endDate: '2026-12-31', baseSalary: 12000, status: 'active', notes: 'اختبار'
  }), adminToken, 'POST', { 'Content-Type': 'application/json' });
  assert.equal(contract.status, 201, await contract.clone().text());
  assert.equal((await contract.json()).contractNumber, `C-${suffix}`);

  const contractList = await call(`/api/hr/employees/${employee.id}/contracts`, null, adminToken);
  assert.equal(contractList.status, 200);
  assert.equal((await contractList.json()).length, 1);

  const pdf = Buffer.from('%PDF-1.7\nHR test attachment\n');
  const uploaded = await call(`/api/hr/employees/${employee.id}/documents?description=${encodeURIComponent('مستند اختبار')}`,
    pdf, adminToken, 'POST', {
      'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent('contract-test.pdf'),
      'X-Document-Type': 'employment_contract'
    });
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const document = await uploaded.json();
  assert.equal(document.fileName, 'contract-test.pdf');
  assert.equal(document.sizeBytes, pdf.length);

  const listed = await call(`/api/hr/employees/${employee.id}/documents`, null, adminToken);
  assert.equal(listed.status, 200);
  const rows = await listed.json();
  assert.equal(rows.length, 1);
  assert.equal(Object.hasOwn(rows[0], 'content_encrypted'), false);

  const download = await call(`/api/hr/employees/${employee.id}/documents/${document.id}/download`, null, adminToken);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'application/pdf');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf);

  const wrongEmployee = await call(`/api/hr/employees/${otherEmployee.id}/documents/${document.id}/download`, null, adminToken);
  assert.equal(wrongEmployee.status, 404);
  const denied = await call(`/api/hr/employees/${employee.id}/documents`, null, receptionToken);
  assert.equal(denied.status, 403);

  const encrypted = await getPool().query('SELECT content_encrypted FROM employee_documents WHERE id = $1', [document.id]);
  assert.ok(encrypted.rows[0].content_encrypted.startsWith('v1:'));
  assert.equal(encrypted.rows[0].content_encrypted.includes(pdf.toString('base64')), false);
});
