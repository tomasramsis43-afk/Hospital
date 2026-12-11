/**
 * Excel import of specialties, doctors and services: the template downloads, an upload is checked
 * row by row without writing anything, the commit writes the whole file or nothing, prices keep their
 * history, a second upload of the same file changes nothing, and each sheet needs its own permission.
 * Also the bulk percentage price change. Requires a migrated DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const ExcelJS = require('exceljs');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Data-import-1234';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
let server, base, pool, adminTok, financeTok, sfx;

const skip = (t) => (isDatabaseMock() ? (t.skip('requires real DATABASE_URL'), true) : false);

async function call(path, { method, body, token, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (raw) { headers['Content-Type'] = XLSX; headers['X-File-Name'] = encodeURIComponent('بيانات.xlsx'); }
  else if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, {
    method: method || (body !== undefined || raw ? 'POST' : 'GET'), headers,
    body: raw || (body !== undefined ? JSON.stringify(body) : undefined)
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, type, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
const login = async (username) => (await call('/api/auth/login', { body: { username, password } })).body.token;

/** A workbook shaped like the template: sheet name -> [header row, ...rows]. */
async function workbook(sheets) {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = wb.addWorksheet(name);
    rows.forEach((r) => ws.addRow(r));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const SPEC_HEAD = ['اسم التخصص بالعربي *', 'الاسم بالإنجليزي', 'أسماء أخرى للتخصص'];
const DOC_HEAD = ['كود الطبيب', 'اسم الطبيب *', 'التخصص *', 'رقم الموبايل', 'المسمى الوظيفي'];
const SVC_HEAD = ['كود الخدمة', 'اسم الخدمة *', 'الاسم بالإنجليزي', 'القسم *', 'التخصص', 'نوع الكشف', 'السعر *', 'الضريبة %', 'نوع نصيب الطبيب', 'قيمة نصيب الطبيب', 'نوع السعر'];

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  sfx = String(Date.now()).slice(-7);
  await auth.createUser({ username: `di_admin_${sfx}`, password, fullName: 'DI Admin', roles: ['general_manager'] });
  await auth.createUser({ username: `di_fin_${sfx}`, password, fullName: 'DI Finance', roles: ['financial_director'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  adminTok = await login(`di_admin_${sfx}`);
  financeTok = await login(`di_fin_${sfx}`);
});

test.after(async () => {
  if (server) server.close();
  if (pool) await pool.end();
});

test('the template downloads as an Excel file with the three sheets, dropdowns and instructions', async (t) => {
  if (skip(t)) return;
  const res = await call('/api/data-import/template', { token: adminTok });
  assert.equal(res.status, 200);
  assert.ok(res.type.includes('spreadsheetml'), res.type);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.body);
  const names = wb.worksheets.map((w) => w.name);
  for (const n of ['التخصصات', 'الأطباء', 'الخدمات والأسعار', 'القوائم', 'تعليمات']) assert.ok(names.includes(n), names.join());
  const svc = wb.getWorksheet('الخدمات والأسعار');
  assert.equal(svc.getCell('B1').value, 'اسم الخدمة *');
  assert.equal(svc.getCell('D2').dataValidation.type, 'list');
  assert.equal(svc.getCell('B2').value, null, 'the empty template carries no data rows');
  assert.ok(wb.getWorksheet('القوائم').getColumn(1).values.includes('باطنة'));

  const filled = await call('/api/data-import/template?withData=1', { token: adminTok });
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(filled.body);
  const specs = wb2.getWorksheet('التخصصات');
  assert.ok(specs.getCell('A2').value, 'the export carries the current specialties from row 2');
  assert.ok(wb2.getWorksheet('الخدمات والأسعار').getCell('B2').value, 'services start right under the header');
});

test('preview checks every row and writes nothing; errors name the row and the reason', async (t) => {
  if (skip(t)) return;
  const file = await workbook({
    'الخدمات والأسعار': [SVC_HEAD,
      ['', `منظار ${sfx}`, '', 'إجراء طبي', 'تخصص غير موجود', '', '1500'],
      ['', `رسم قلب ${sfx}`, '', 'إجراء طبي', 'باطنة', '', 'مية'],
      ['', '', '', 'قسم غلط', '', '', '100']]
  });
  const before = await pool.query('SELECT COUNT(*)::int AS n FROM services');
  const res = await call('/api/data-import/preview', { token: adminTok, raw: file });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.summary.services.error, 3);
  const rows = res.body.sheets.services.rows;
  assert.equal(rows[0].row, 2);
  assert.match(rows[0].errors.join(), /تخصص غير موجود/);
  assert.match(rows[1].errors.join(), /ليس رقمًا/);
  assert.match(rows[2].errors.join(), /اسم الخدمة مطلوب/);
  assert.match(rows[2].errors.join(), /القسم «قسم غلط» غير معروف/);
  const commit = await call('/api/data-import/commit', { token: adminTok, raw: file });
  assert.equal(commit.status, 400, JSON.stringify(commit.body));
  const after = await pool.query('SELECT COUNT(*)::int AS n FROM services');
  assert.equal(after.rows[0].n, before.rows[0].n, 'a file with errors writes nothing');
});

test('one file adds a specialty, its doctors and its procedures; a second upload changes nothing', async (t) => {
  if (skip(t)) return;
  const spec = `قلب ${sfx}`;
  const file = await workbook({
    'التخصصات': [SPEC_HEAD, [spec, `Cardiology ${sfx}`, `القلب ${sfx}`]],
    'الأطباء': [DOC_HEAD, ['', `د. سامي ${sfx}`, spec, '01011112222', 'استشاري'], ['', `د. منى ${sfx}`, `${spec}، باطنة`, '', '']],
    'الخدمات والأسعار': [SVC_HEAD,
      ['', `كشف ${spec}`, '', 'العيادات الخارجية', spec, 'كشف', '350', '', 'نسبة %', '40', ''],
      ['', `رسم قلب بالمجهود ${sfx}`, 'Stress ECG', 'إجراء طبي', `القلب ${sfx}`, '', '1,200', '0', 'مبلغ ثابت', '300', 'متغير'],
      [`DI-ECHO-${sfx}`, `إيكو ${sfx}`, '', 'اجراء', spec, '', '900']]
  });
  const pre = await call('/api/data-import/preview', { token: adminTok, raw: file });
  assert.equal(pre.status, 200, JSON.stringify(pre.body));
  assert.equal(pre.body.summary.errors, 0, JSON.stringify(pre.body.sheets, null, 1));
  assert.deepEqual([pre.body.summary.specialties.create, pre.body.summary.doctors.create, pre.body.summary.services.create], [1, 2, 3]);
  assert.equal(await pool.query('SELECT 1 FROM medical_specialties WHERE name_ar = $1', [spec]).then((r) => r.rowCount), 0, 'preview writes nothing');

  const res = await call('/api/data-import/commit', { token: adminTok, raw: file });
  assert.equal(res.status, 200, JSON.stringify(res.body));

  const { rows: [sp] } = await pool.query('SELECT code, name_en FROM medical_specialties WHERE name_ar = $1', [spec]);
  assert.equal(sp.name_en, `Cardiology ${sfx}`);
  assert.equal((await pool.query('SELECT resolve_specialty_code($1) AS c', [`القلب ${sfx}`])).rows[0].c, sp.code, 'alias added');

  const docs = await pool.query(
    `SELECT e.full_name, e.phone, e.job_title, e.is_doctor, array_agg(DISTINCT m.name_ar) AS specs
       FROM employees e JOIN employee_specialty_assignments a ON a.employee_id = e.id JOIN medical_specialties m ON m.code = a.specialty_code
      WHERE e.full_name LIKE $1 GROUP BY e.id ORDER BY e.full_name`, [`د. %${sfx}`]);
  assert.equal(docs.rowCount, 2);
  const sami = docs.rows.find((d) => d.full_name.includes('سامي'));
  assert.equal(sami.is_doctor, true);
  assert.equal(sami.phone, '01011112222');
  assert.deepEqual(sami.specs, [spec]);
  assert.deepEqual(docs.rows.find((d) => d.full_name.includes('منى')).specs.sort(), [spec, 'باطنة'].sort());

  // the doctors reach the reception list, under the new specialty
  const hrDoctors = await call('/api/hr/doctors', { token: adminTok });
  assert.ok(hrDoctors.body.some((d) => d.fullName === `د. سامي ${sfx}` && d.specialties.includes(spec)));

  const svcs = (await pool.query('SELECT * FROM services WHERE specialty_code = $1 ORDER BY name_ar', [sp.code])).rows;
  assert.equal(svcs.length, 3);
  const exam = svcs.find((s) => s.category === 'clinic');
  assert.equal(exam.visit_kind, 'exam');
  assert.equal(Number(exam.price), 350);
  assert.equal(exam.doctor_share_type, 'percent');
  assert.equal(Number(exam.doctor_share_value), 40);
  assert.equal(exam.specialty, spec, 'the specialty name follows the code');
  const stress = svcs.find((s) => s.name_en === 'Stress ECG');
  assert.equal(Number(stress.price), 1200, 'a thousands separator is accepted');
  assert.equal(stress.price_mode, 'variable');
  assert.match(stress.code, /^SVC-\d{4}$/, 'a row without a code gets one');
  assert.ok(svcs.some((s) => s.code === `DI-ECHO-${sfx}` && s.category === 'procedure'));
  const hist = await pool.query('SELECT reason FROM service_price_history WHERE service_id = $1', [exam.id]);
  assert.equal(hist.rows[0].reason, 'استيراد من ملف Excel');
  const audited = await pool.query("SELECT after_data FROM audit_log WHERE action = 'data_import.commit' ORDER BY id DESC LIMIT 1").catch(() => null);
  if (audited) assert.equal(audited.rowCount, 1);

  const again = await call('/api/data-import/preview', { token: adminTok, raw: file });
  assert.equal(again.status, 200);
  for (const kind of ['specialties', 'doctors', 'services']) {
    assert.equal(again.body.summary[kind].unchanged, again.body.summary[kind].total, `${kind}: ${JSON.stringify(again.body.sheets[kind].rows)}`);
  }
});

test('an upload by code updates the price and keeps the old one in the history', async (t) => {
  if (skip(t)) return;
  const code = `DI-UPD-${sfx}`;
  await pool.query(`INSERT INTO services (code, name_ar, category, price, branch_id) VALUES ($1, 'خدمة للتعديل', 'lab', 100, 1)`, [code]);
  const file = await workbook({ 'الخدمات والأسعار': [SVC_HEAD, [code.toLowerCase(), 'خدمة للتعديل', '', 'المعمل', '', '', '125.50']] });
  const pre = await call('/api/data-import/preview', { token: adminTok, raw: file });
  assert.equal(pre.body.sheets.services.rows[0].action, 'update');
  assert.match(pre.body.sheets.services.rows[0].changes.join(), /100 ← 125.5/);
  const res = await call('/api/data-import/commit', { token: adminTok, raw: file });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { rows: [s] } = await pool.query('SELECT id, price FROM services WHERE code = $1', [code]);
  assert.equal(Number(s.price), 125.5);
  const h = await pool.query('SELECT old_price, new_price FROM service_price_history WHERE service_id = $1', [s.id]);
  assert.deepEqual(h.rows.map((r) => [Number(r.old_price), Number(r.new_price)]), [[100, 125.5]]);
});

test('a second clinic price for the same specialty and kind is refused; the right code updates it', async (t) => {
  if (skip(t)) return;
  const spec = `أنف ${sfx}`;
  const first = await workbook({ 'التخصصات': [SPEC_HEAD, [spec]], 'الخدمات والأسعار': [SVC_HEAD, ['', `كشف ${spec}`, '', 'عيادة', spec, 'كشف', '200']] });
  assert.equal((await call('/api/data-import/commit', { token: adminTok, raw: first })).status, 200);
  const { rows: [{ code }] } = await pool.query(`SELECT s.code FROM services s JOIN medical_specialties m ON m.code = s.specialty_code WHERE m.name_ar = $1`, [spec]);
  // Different name, no code: it is the same exam price, so it updates rather than duplicates
  const renamed = await workbook({ 'الخدمات والأسعار': [SVC_HEAD, ['', `كشف عيادة ${spec}`, '', 'عيادة', spec, 'كشف', '250']] });
  const pre = await call('/api/data-import/preview', { token: adminTok, raw: renamed });
  assert.equal(pre.body.sheets.services.rows[0].action, 'update', JSON.stringify(pre.body.sheets.services.rows));
  // Another code for the same specialty + kind is refused
  const clash = await workbook({ 'الخدمات والأسعار': [SVC_HEAD, [`DI-X-${sfx}`, 'كشف تاني', '', 'عيادة', spec, 'كشف', '300']] });
  const bad = await call('/api/data-import/preview', { token: adminTok, raw: clash });
  assert.match(bad.body.sheets.services.rows[0].errors.join(), new RegExp(code));
});

test('each sheet needs its own permission: a finance director cannot add doctors', async (t) => {
  if (skip(t)) return;
  const file = await workbook({ 'الأطباء': [DOC_HEAD, ['', `د. ممنوع ${sfx}`, 'باطنة']] });
  const res = await call('/api/data-import/preview', { token: financeTok, raw: file });
  assert.equal(res.status, 403, JSON.stringify(res.body));
  const prices = await workbook({ 'الخدمات والأسعار': [SVC_HEAD, ['', `خدمة مالية ${sfx}`, '', 'أخرى', '', '', '10']] });
  assert.equal((await call('/api/data-import/preview', { token: financeTok, raw: prices })).status, 200);
});

test('files that are not xlsx, empty, or missing a required column are refused clearly', async (t) => {
  if (skip(t)) return;
  const notXlsx = await call('/api/data-import/preview', { token: adminTok, raw: Buffer.from('name,price\nx,1') });
  assert.equal(notXlsx.status, 400);
  assert.match(notXlsx.body.error.message, /xlsx/);
  const empty = await call('/api/data-import/preview', { token: adminTok, raw: await workbook({ 'الخدمات والأسعار': [SVC_HEAD] }) });
  assert.equal(empty.status, 400);
  assert.match(empty.body.error.message, /لا يحتوي على بيانات/);
  const noPrice = await call('/api/data-import/preview', {
    token: adminTok, raw: await workbook({ 'الخدمات والأسعار': [['اسم الخدمة', 'القسم'], ['x', 'أخرى']] })
  });
  assert.equal(noPrice.status, 400);
  assert.match(noPrice.body.error.message, /السعر/);
});

test('bulk price change previews, then applies a rounded percentage with history', async (t) => {
  if (skip(t)) return;
  const spec = `جلدية ${sfx}`;
  const file = await workbook({
    'التخصصات': [SPEC_HEAD, [spec]],
    'الخدمات والأسعار': [SVC_HEAD, ['', `إجراء أ ${sfx}`, '', 'إجراء طبي', spec, '', '100'], ['', `إجراء ب ${sfx}`, '', 'إجراء طبي', spec, '', '333']]
  });
  assert.equal((await call('/api/data-import/commit', { token: adminTok, raw: file })).status, 200);
  const { rows: [{ code }] } = await pool.query('SELECT code FROM medical_specialties WHERE name_ar = $1', [spec]);
  const preview = await call('/api/services/bulk-price', { token: adminTok, body: { specialtyCode: code, percent: 10, roundTo: 5 } });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.deepEqual(preview.body.changes.map((c) => c.newPrice).sort((a, b) => a - b), [110, 365]);
  const stillOld = await pool.query('SELECT price FROM services WHERE specialty_code = $1 ORDER BY price', [code]);
  assert.deepEqual(stillOld.rows.map((r) => Number(r.price)), [100, 333]);
  const applied = await call('/api/services/bulk-price', { token: adminTok, body: { specialtyCode: code, percent: 10, roundTo: 5, apply: true, reason: 'زيادة سنوية' } });
  assert.equal(applied.status, 200);
  const now = await pool.query(
    `SELECT s.price, h.reason FROM services s JOIN service_price_history h ON h.service_id = s.id AND h.old_price IS NOT NULL
      WHERE s.specialty_code = $1 ORDER BY s.price`, [code]);
  assert.deepEqual(now.rows.map((r) => [Number(r.price), r.reason]), [[110, 'زيادة سنوية'], [365, 'زيادة سنوية']]);
  const none = await call('/api/services/bulk-price', { token: adminTok, body: { percent: 10 } });
  assert.equal(none.status, 400);
});

test('the export with current data uploads back with no errors and no changes', async (t) => {
  if (skip(t)) return;
  // Data the import itself would not create: a doctor with no specialty, an old exam price with no
  // visit type next to another, and a price the doctor decides
  await pool.query(`INSERT INTO employees (employee_code, full_name, department, job_title, is_doctor, branch_id)
                    VALUES ($1, 'د. بدون تخصص', 'عيادات', 'استشاري', true, 1)`, [`DI-NS-${sfx}`]);
  await pool.query(`INSERT INTO services (code, name_ar, category, price, branch_id) VALUES ($1, 'كشف قديم', 'clinic', 90, 1), ($2, 'كشف قديم 2', 'clinic', 95, 1)`,
    [`DI-OLD1-${sfx}`, `DI-OLD2-${sfx}`]);
  await pool.query(`UPDATE services SET visit_kind = NULL WHERE code IN ($1, $2)`, [`DI-OLD1-${sfx}`, `DI-OLD2-${sfx}`]);
  await pool.query(`INSERT INTO services (code, name_ar, category, price, price_mode, min_price, max_price, branch_id)
                    VALUES ($1, 'غرز', 'procedure', 100, 'open', 50, 500, 1)`, [`DI-OPEN-${sfx}`]);
  const exported = await call('/api/data-import/template?withData=1', { token: adminTok });
  assert.equal(exported.status, 200);
  const res = await call('/api/data-import/preview', { token: adminTok, raw: exported.body });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const problems = Object.values(res.body.sheets).flatMap((sh) => sh.rows.filter((r) => r.action !== 'unchanged').map((r) => [sh.name, r.row, r.action, r.errors, r.changes]));
  assert.deepEqual(problems, []);
});
