/**
 * Open-price services (stitches etc.): the doctor decides the price, reception enters it.
 * The server requires price + deciding doctor + note, keeps the price inside management's range,
 * needs a supervisor (price:approve, never the same person) outside it, and never lets a fixed-price
 * service be repriced. Requires a migrated DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Open-price-1234';
let server, base, pool, rTok, sTok, aTok, stitches, fixed, doctorUser, hrDoctor, sfx;

async function call(path, { method, body, token, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key !== false) headers['Idempotency-Key'] = crypto.randomUUID();
  const res = await fetch(base + path, {
    method: method || (body !== undefined ? 'POST' : 'GET'),
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const phone = () => `01${String(Date.now() + Math.floor(Math.random() * 1e6)).slice(-9)}`;
const login = async (username) => (await call('/api/auth/login', { body: { username, password } })).body.token;

async function patient() {
  const p = await call('/api/patients', { body: { fullName: 'مريض سعر مفتوح', phone: phone() }, token: rTok });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  return p.body.id;
}
const openItem = (over = {}) => ({
  serviceId: stitches, quantity: 1, unitPrice: '500', priceDoctor: `user:${doctorUser}`, priceNote: '5 غرز - جرح قطعي', ...over
});
async function invoice(items, extra = {}, token = rTok) {
  return call('/api/invoices', { token, body: { patientId: await patient(), items, ...extra } });
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  pool = getPool();
  sfx = String(Date.now()).slice(-6);
  await pool.query(`INSERT INTO services (code, name_ar, category, price, branch_id, is_active) VALUES
    ('OP-STITCH', 'غرز جراحية', 'procedure', 300, 1, true), ('OP-FIXED', 'خدمة ثابتة', 'lab', 100, 1, true) ON CONFLICT DO NOTHING`);
  stitches = (await pool.query("SELECT id FROM services WHERE code = 'OP-STITCH'")).rows[0].id;
  fixed = (await pool.query("SELECT id FROM services WHERE code = 'OP-FIXED'")).rows[0].id;
  await pool.query("UPDATE services SET price_mode = 'open', min_price = 200, max_price = 1500 WHERE id = $1", [stitches]);
  const d = await auth.createUser({ username: `op_doc_${sfx}`, password, fullName: 'د. سعر مفتوح', roles: ['doctor'] });
  doctorUser = d.id;
  await auth.createUser({ username: `op_rec_${sfx}`, password, fullName: 'Op Reception', roles: ['reception'] });
  await auth.createUser({ username: `op_sup_${sfx}`, password, fullName: 'Op Supervisor', roles: ['reception_supervisor'] });
  await auth.createUser({ username: `op_admin_${sfx}`, password, fullName: 'Op Admin', roles: ['super_admin'] });
  hrDoctor = (await pool.query(
    `INSERT INTO employees (employee_code, full_name, department, job_title, is_doctor, branch_id)
     VALUES ($1, 'د. موظف HR', 'جراحة', 'استشاري', true, 1) RETURNING id`, [`OPE${sfx}`])).rows[0].id;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  rTok = await login(`op_rec_${sfx}`);
  sTok = await login(`op_sup_${sfx}`);
  aTok = await login(`op_admin_${sfx}`);
});

test.after(async () => {
  server.close();
  await pool.end();
});

test('reception enters the price the doctor decided; the invoice keeps who decided it and why', async () => {
  const res = await invoice([openItem({ unitPrice: '450' })]);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(Number(res.body.total), 450);
  const full = await call(`/api/invoices/${res.body.id}`, { token: rTok, key: false });
  const line = full.body.items[0];
  assert.equal(Number(line.amount), 450);
  assert.equal(line.priceSource, 'doctor');
  assert.equal(line.priceDoctorName, 'د. سعر مفتوح');
  assert.equal(line.priceDoctorKey, `user:${doctorUser}`);
  assert.equal(line.priceNote, '5 غرز - جرح قطعي');
  const audited = await pool.query("SELECT 1 FROM audit_log WHERE action = 'invoice.open_price' AND entity_id = $1", [String(res.body.id)]);
  assert.equal(audited.rowCount, 1);
});

test('an HR doctor can be the deciding doctor, and quantity multiplies the decided price', async () => {
  const res = await invoice([openItem({ priceDoctor: `employee:${hrDoctor}`, unitPrice: '300', quantity: 2 })]);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(Number(res.body.total), 600);
});

test('price, deciding doctor and note are all required', async () => {
  for (const missing of ['unitPrice', 'priceDoctor', 'priceNote']) {
    const item = openItem();
    delete item[missing];
    const res = await invoice([item]);
    assert.equal(res.status, 400, `${missing}: ${JSON.stringify(res.body)}`);
  }
  const noDoctor = await invoice([openItem({ priceDoctor: 'user:99999999' })]);
  assert.equal(noDoctor.status, 400, JSON.stringify(noDoctor.body));
});

test('a price outside management range needs a supervisor, who cannot be the one who entered it', async () => {
  const blocked = await invoice([openItem({ unitPrice: '5000' })]);
  assert.equal(blocked.status, 403, JSON.stringify(blocked.body));
  assert.equal(blocked.body.error?.details?.requiresPriceApproval ?? blocked.body.details?.requiresPriceApproval, true);

  const wrongPassword = await invoice([openItem({ unitPrice: '5000' })], { priceApprovalUsername: `op_sup_${sfx}`, priceApprovalPassword: 'nope-nope-nope' });
  assert.equal(wrongPassword.status, 401);

  const noPermission = await invoice([openItem({ unitPrice: '5000' })], { priceApprovalUsername: `op_rec_${sfx}`, priceApprovalPassword: password });
  // Same 401 as a wrong password, so approval cannot be used to test whether a password is right
  assert.equal(noPermission.status, 401);
  assert.equal(noPermission.body.error?.message, wrongPassword.body.error?.message);

  const approved = await invoice([openItem({ unitPrice: '5000' })], { priceApprovalUsername: `op_sup_${sfx}`, priceApprovalPassword: password });
  assert.equal(approved.status, 201, JSON.stringify(approved.body));
  assert.equal(Number(approved.body.total), 5000);
  const row = await pool.query('SELECT price_approved_by FROM invoice_items WHERE invoice_id = $1', [approved.body.id]);
  assert.ok(row.rows[0].price_approved_by, 'the approving supervisor is recorded');

  const self = await invoice([openItem({ unitPrice: '5000' })], { priceApprovalUsername: `op_sup_${sfx}`, priceApprovalPassword: password }, sTok);
  assert.equal(self.status, 403, 'a supervisor cannot approve a price they entered themselves');
  const low = await invoice([openItem({ unitPrice: '50' })]);
  assert.equal(low.status, 403, 'below the minimum also needs approval');
});

test('fixed-price services cannot be repriced from the client', async () => {
  const res = await invoice([{ serviceId: fixed, quantity: 1, unitPrice: '1' }]);
  assert.equal(res.status, 400, JSON.stringify(res.body));
  const normal = await invoice([{ serviceId: fixed, quantity: 1 }]);
  assert.equal(normal.status, 201);
  assert.equal(Number(normal.body.total), 100);
  const full = await call(`/api/invoices/${normal.body.id}`, { token: rTok, key: false });
  assert.equal(full.body.items[0].priceSource, 'catalog');
});

test('only price managers switch a service to open pricing, and the range must make sense', async () => {
  const denied = await call(`/api/services/${fixed}/open-pricing`, { method: 'PUT', token: rTok, body: { priceMode: 'open', minPrice: '10', maxPrice: '20', reason: 'اختبار' } });
  assert.equal(denied.status, 403);
  const bad = await call(`/api/services/${fixed}/open-pricing`, { method: 'PUT', token: aTok, body: { priceMode: 'open', minPrice: '50', maxPrice: '20', reason: 'اختبار' } });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
  const missing = await call(`/api/services/${fixed}/open-pricing`, { method: 'PUT', token: aTok, body: { priceMode: 'open', reason: 'اختبار' } });
  assert.equal(missing.status, 400);
  const ok = await call(`/api/services/${fixed}/open-pricing`, { method: 'PUT', token: aTok, body: { priceMode: 'open', minPrice: '20', maxPrice: '50', reason: 'اختبار' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.priceMode, 'open');
  const back = await call(`/api/services/${fixed}/open-pricing`, { method: 'PUT', token: aTok, body: { priceMode: 'fixed', reason: 'إعادة' } });
  assert.equal(back.body.priceMode, 'fixed');
  assert.equal(back.body.minPrice, null);
  const listed = await call('/api/services', { token: rTok, key: false });
  const s = listed.body.find((x) => x.id === stitches);
  assert.equal(s.priceMode, 'open');
  assert.equal(Number(s.minPrice), 200);
});

test('a returned invoice can be edited and keeps the open price rules', async () => {
  const res = await invoice([openItem({ unitPrice: '400' })]);
  assert.equal(res.status, 201);
  const ret = await call(`/api/invoices/${res.body.id}/return`, { token: aTok, body: { reason: 'تصحيح السعر' } });
  assert.equal(ret.status, 200, JSON.stringify(ret.body));
  const edit = await call(`/api/invoices/${res.body.id}`, { method: 'PATCH', token: rTok, body: { items: [openItem({ unitPrice: '9000' })] } });
  assert.equal(edit.status, 403, 'editing cannot dodge the range check');
});
