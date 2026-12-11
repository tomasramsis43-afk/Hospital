/**
 * Excel data import: one workbook holds three sheets (specialties, doctors, services & prices).
 * The user downloads the template (empty, or filled with the current data to edit it), fills it
 * and uploads it. Every upload is checked first (preview, nothing is written); the commit then
 * applies the whole file in one transaction, or nothing at all when any row has an error.
 * Specialties are applied first, so doctors and services in the same file may use a new specialty.
 */
const ExcelJS = require('exceljs');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { checkPermission } = require('../auth/auth.service');
const hr = require('../hr/hr.service');

const branchOf = (user) => user?.branchId || 1;
const MAX_ROWS = 5000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const REASON = 'استيراد من ملف Excel';

/** Same folding as the database's norm_ar(): spelling variants of one Arabic word compare equal. */
const norm = (v) => String(v ?? '').trim().toLowerCase()
  .replace(/[ً-ٰٟـ]/g, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
  .replace(/\s+/g, ' ');
const splitList = (v) => [...new Set(String(v ?? '').split(/[,،;؛\n]+/).map((s) => s.trim()).filter(Boolean))];

const CATEGORIES = {
  clinic: 'العيادات الخارجية', dental: 'الأسنان', emergency: 'الطوارئ', lab: 'المعمل', radiology: 'الأشعة',
  pharmacy: 'الصيدلية', inpatient: 'الإقامة الداخلية', intermediate: 'العناية المتوسطة', icu: 'العناية المركزة',
  nursery: 'الحضانة', dialysis: 'غسيل الكلى', room: 'غرفة وسرير', nursing: 'تمريض', procedure: 'إجراء طبي', other: 'أخرى'
};
// Short words people type for a department, besides its label and its English key
const CATEGORY_WORDS = {
  clinic: ['عيادة', 'عيادات', 'كشف'], procedure: ['اجراء', 'اجراءات', 'إجراء', 'إجراءات'], lab: ['تحاليل', 'تحليل', 'معمل'],
  radiology: ['اشعة', 'أشعة'], dental: ['اسنان'], emergency: ['طوارئ'], room: ['اقامة', 'غرفة'], other: ['اخري', 'أخرى']
};
const VISIT_KINDS = { exam: 'كشف', consultation: 'استشارة' };
const SHARE_TYPES = { percent: 'نسبة %', fixed: 'مبلغ ثابت', none: 'بدون' };
const PRICE_MODES = { fixed: 'ثابت', variable: 'متغير' };

function lookup(map, extra = {}) {
  const index = new Map();
  for (const [key, label] of Object.entries(map)) {
    index.set(norm(key), key);
    index.set(norm(label), key);
    for (const w of extra[key] || []) index.set(norm(w), key);
  }
  return (v) => index.get(norm(v));
}
const findCategory = lookup(CATEGORIES, CATEGORY_WORDS);
const findVisitKind = lookup(VISIT_KINDS, { consultation: ['متابعة', 'اعادة'] });
const findShareType = lookup(SHARE_TYPES, { percent: ['نسبة', 'نسبه', '%'], fixed: ['مبلغ', 'ثابت'], none: ['لا', 'لايوجد', '-'] });
const findPriceMode = lookup(PRICE_MODES, { variable: ['نعم', 'متغيرة'], fixed: ['لا', 'ثابتة'] });

/** Sheets of the workbook; `header` is what the user sees, `aliases` other headers accepted on upload. */
const SHEETS = {
  specialties: {
    name: 'التخصصات', permission: 'schedule:manage',
    columns: [
      { key: 'nameAr', header: 'اسم التخصص بالعربي', required: true, width: 28, hint: 'مثال: باطنة. لو التخصص موجود بالفعل يتحدث اسمه الإنجليزي ومرادفاته فقط.', example: 'باطنة' },
      { key: 'nameEn', header: 'الاسم بالإنجليزي', width: 28, hint: 'اختياري', example: 'Internal Medicine' },
      { key: 'aliases', header: 'أسماء أخرى للتخصص', width: 34, hint: 'اختياري. كتابات أخرى لنفس التخصص، يفصل بينها بفاصلة.', example: 'الباطنة، باطنه' }
    ]
  },
  doctors: {
    name: 'الأطباء', permission: 'hr:manage',
    columns: [
      { key: 'code', header: 'كود الطبيب', width: 14, hint: 'اختياري. اتركه فارغًا للطبيب الجديد فيأخذ كودًا تلقائيًا؛ اكتبه لتعديل طبيب موجود.', example: 'EMP-0012' },
      { key: 'fullName', header: 'اسم الطبيب', required: true, width: 30, hint: 'الاسم كما يظهر في الاستقبال.', example: 'د. أحمد محمد علي' },
      { key: 'specialties', header: 'التخصص', required: true, width: 26, hint: 'من قائمة التخصصات. أكثر من تخصص يفصل بينها بفاصلة.', example: 'باطنة' },
      { key: 'phone', header: 'رقم الموبايل', width: 16, hint: 'اختياري', example: '01001234567' },
      { key: 'jobTitle', header: 'المسمى الوظيفي', width: 20, hint: 'اختياري. الافتراضي: طبيب', example: 'استشاري' }
    ]
  },
  services: {
    name: 'الخدمات والأسعار', permission: 'settings:prices',
    columns: [
      { key: 'code', header: 'كود الخدمة', width: 16, hint: 'اختياري. اتركه فارغًا للخدمة الجديدة فيأخذ كودًا تلقائيًا؛ الكود الموجود يعدّل الخدمة.', example: 'INT-ECG' },
      { key: 'nameAr', header: 'اسم الخدمة', required: true, width: 32, hint: 'الاسم بالعربي كما يظهر في الفاتورة.', example: 'رسم قلب' },
      { key: 'nameEn', header: 'الاسم بالإنجليزي', width: 28, hint: 'اختياري', example: 'ECG' },
      { key: 'category', header: 'القسم', required: true, width: 20, hint: 'من القائمة: العيادات الخارجية، إجراء طبي، المعمل، الأشعة …', example: 'إجراء طبي' },
      { key: 'specialty', header: 'التخصص', width: 22, hint: 'التخصص الذي يتبعه الإجراء. اتركه فارغًا للخدمة العامة (تحاليل، أشعة).', example: 'باطنة' },
      { key: 'visitKind', header: 'نوع الكشف', width: 14, hint: 'للعيادات فقط: كشف أو استشارة. الافتراضي: كشف', example: '' },
      { key: 'price', header: 'السعر', required: true, width: 12, hint: 'بالجنيه، رقم فقط.', example: '150' },
      { key: 'vatRate', header: 'الضريبة %', width: 11, hint: 'اختياري. 0 للمعفاة', example: '0' },
      { key: 'shareType', header: 'نوع نصيب الطبيب', width: 16, hint: 'اختياري: نسبة % أو مبلغ ثابت أو بدون', example: 'نسبة %' },
      { key: 'shareValue', header: 'قيمة نصيب الطبيب', width: 16, hint: 'النسبة (حتى 100) أو المبلغ بالجنيه.', example: '30' },
      { key: 'priceMode', header: 'نوع السعر', width: 12, hint: 'ثابت أو متغير (الاستقبال يقدر يعدّل القيمة). الافتراضي: ثابت. فارغ في خدمة موجودة = يبقى كما هو', example: 'ثابت' }
    ]
  }
};
const ORDER = ['specialties', 'doctors', 'services'];
const LISTS_SHEET = 'القوائم';
const HELP_SHEET = 'تعليمات';

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'استيراد البيانات يحتاج قاعدة بيانات', 503);
}
const bad = (msg, details) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400, details);

// ---------------------------------------------------------------- template / export

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0A63D1' } };
const REQUIRED_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF084FA8' } };
const thin = { style: 'thin', color: { argb: 'FFD2D2D7' } };

function styleHeader(ws, columns) {
  const row = ws.getRow(1);
  columns.forEach((c, i) => {
    const cell = row.getCell(i + 1);
    cell.value = c.required ? `${c.header} *` : c.header;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, name: 'Arial', size: 11 };
    cell.fill = c.required ? REQUIRED_FILL : HEADER_FILL;
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = { bottom: thin };
    if (c.hint) cell.note = { texts: [{ text: c.hint }] };
  });
  row.height = 30;
  ws.columns = columns.map((c) => ({ width: c.width || 16 }));
}

function listRange(col, count) {
  return `'${LISTS_SHEET}'!$${col}$2:$${col}$${Math.max(2, count + 1)}`;
}

async function loadCurrent(client, user) {
  const branch = branchOf(user);
  const specs = (await client.query(
    `SELECT m.code, m.name_ar, m.name_en,
            COALESCE(array_agg(a.alias_text ORDER BY a.alias_text) FILTER (WHERE a.alias_text IS NOT NULL), ARRAY[]::text[]) AS aliases
       FROM medical_specialties m LEFT JOIN medical_specialty_aliases a ON a.specialty_code = m.code
      WHERE m.is_active GROUP BY m.code ORDER BY m.sort_order, m.name_ar`)).rows;
  const doctors = (await client.query(
    `SELECT e.employee_code, e.full_name, e.phone, e.job_title,
            COALESCE((SELECT array_agg(DISTINCT m.name_ar) FROM employee_specialty_assignments esa
                        JOIN medical_specialties m ON m.code = esa.specialty_code WHERE esa.employee_id = e.id), e.specialties) AS specialties
       FROM employees e WHERE e.branch_id = $1 AND e.is_active AND e.is_doctor ORDER BY e.full_name`, [branch])).rows;
  const services = (await client.query(
    `SELECT s.code, s.name_ar, s.name_en, s.category, s.visit_kind, s.price, s.vat_rate, s.doctor_share_type, s.doctor_share_value,
            COALESCE(s.price_mode, 'fixed') AS price_mode, m.name_ar AS specialty
       FROM services s LEFT JOIN medical_specialties m ON m.code = s.specialty_code
      WHERE s.branch_id = $1 AND s.is_active ORDER BY s.category, m.sort_order NULLS LAST, s.name_ar`, [branch])).rows;
  return { specs, doctors, services };
}

/** The workbook to fill. With `withData` it carries the current records, to edit and upload back. */
async function buildTemplate(user, { withData = false } = {}) {
  requireDb();
  const current = await withUserContext(user, (client) => loadCurrent(client, user));
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Hospital Management System';
  wb.created = new Date();
  const view = [{ rightToLeft: true, state: 'frozen', ySplit: 1 }];

  const sheets = {};
  for (const kind of ORDER) {
    const def = SHEETS[kind];
    const ws = wb.addWorksheet(def.name, { views: view, properties: { tabColor: { argb: 'FF0A63D1' } } });
    styleHeader(ws, def.columns);
    sheets[kind] = ws;
  }

  // Reference lists that the dropdowns read from
  const lists = wb.addWorksheet(LISTS_SHEET, { views: [{ rightToLeft: true }] });
  const listCols = [
    ['التخصصات', current.specs.map((s) => s.name_ar)],
    ['الأقسام', Object.values(CATEGORIES)],
    ['نوع الكشف', Object.values(VISIT_KINDS)],
    ['نوع نصيب الطبيب', Object.values(SHARE_TYPES)],
    ['نوع السعر', Object.values(PRICE_MODES)]
  ];
  lists.columns = listCols.map(() => ({ width: 26 }));
  listCols.forEach(([title, values], i) => {
    const cell = lists.getRow(1).getCell(i + 1);
    cell.value = title;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = HEADER_FILL;
    values.forEach((v, r) => { lists.getRow(r + 2).getCell(i + 1).value = v; });
  });
  // Room for specialties added later in the specialties sheet: the dropdown reads them from there too
  const specCount = current.specs.length;

  const rows = Math.max(1000, (withData ? Math.max(current.specs.length, current.doctors.length, current.services.length) : 0) + 500);
  const dropdown = (ws, colIndex, formula, strict) => {
    for (let r = 2; r <= rows + 1; r++) {
      ws.getCell(r, colIndex).dataValidation = {
        type: 'list', allowBlank: true, formulae: [formula],
        showErrorMessage: strict, errorStyle: strict ? 'stop' : 'information',
        errorTitle: 'قيمة غير موجودة', error: 'اختر من القائمة'
      };
    }
  };
  const col = (kind, key) => SHEETS[kind].columns.findIndex((c) => c.key === key) + 1;
  dropdown(sheets.doctors, col('doctors', 'specialties'), listRange('A', specCount), false);
  dropdown(sheets.services, col('services', 'specialty'), listRange('A', specCount), false);
  dropdown(sheets.services, col('services', 'category'), listRange('B', Object.keys(CATEGORIES).length), true);
  dropdown(sheets.services, col('services', 'visitKind'), listRange('C', 2), true);
  dropdown(sheets.services, col('services', 'shareType'), listRange('D', 3), true);
  dropdown(sheets.services, col('services', 'priceMode'), listRange('E', 2), true);
  for (const key of ['price', 'vatRate', 'shareValue']) {
    for (let r = 2; r <= rows + 1; r++) {
      sheets.services.getCell(r, col('services', key)).dataValidation = {
        type: 'decimal', operator: 'greaterThanOrEqual', allowBlank: true, formulae: [0],
        showErrorMessage: true, errorTitle: 'رقم غير صحيح', error: 'اكتب رقمًا (بدون عملة)'
      };
    }
  }

  if (withData) {
    // Written by index: addRow would go below the 1000 rows that already carry the dropdowns
    const put = (ws) => { let n = 1; return (values) => { ws.getRow(++n).values = values; }; };
    const addSpec = put(sheets.specialties);
    const addDoc = put(sheets.doctors);
    const addSvc = put(sheets.services);
    for (const s of current.specs) addSpec([s.name_ar, s.name_en || '', (s.aliases || []).join('، ')]);
    for (const d of current.doctors) addDoc([d.employee_code, d.full_name, (d.specialties || []).join('، '), d.phone || '', d.job_title || '']);
    for (const s of current.services) {
      addSvc([
        s.code, s.name_ar, s.name_en || '', CATEGORIES[s.category] || s.category, s.specialty || '',
        s.category === 'clinic' ? VISIT_KINDS[s.visit_kind] || '' : '', Number(s.price), Number(s.vat_rate) || 0,
        s.doctor_share_type ? SHARE_TYPES[s.doctor_share_type] : '', s.doctor_share_type ? Number(s.doctor_share_value) : '',
        s.price_mode === 'open' ? '' : PRICE_MODES[s.price_mode] || PRICE_MODES.fixed
      ]);
    }
  }

  // Instructions: one table per sheet (column, required, how to fill it, example)
  const help = wb.addWorksheet(HELP_SHEET, { views: [{ rightToLeft: true }] });
  help.columns = [{ width: 26 }, { width: 10 }, { width: 70 }, { width: 24 }];
  const title = help.addRow(['طريقة ملء النموذج']);
  title.font = { bold: true, size: 14 };
  [
    '1. املأ صفحة «التخصصات» أولًا لو عندك تخصص جديد، ثم «الأطباء»، ثم «الخدمات والأسعار». أي صفحة تقدر تسيبها فاضية.',
    '2. الأعمدة المعلّمة بـ * إلزامية. كل صف = سجل واحد. لا تغيّر أسماء الأعمدة في الصف الأول.',
    '3. ارفع الملف من شاشة «استيراد البيانات». هتظهر لك مراجعة لكل صف قبل الحفظ، ولا يتسجل شيء إلا بعد موافقتك.',
    '4. لو في صف فيه خطأ، صلّحه في الملف وارفعه تاني. الحفظ إما للملف كله أو لا شيء.',
    '5. الكود الموجود يعدّل السجل الموجود (السعر الجديد يتسجل في سجل الأسعار). الصف بدون كود يضيف سجل جديد.'
  ].forEach((line) => { help.addRow([line]).alignment = { wrapText: false }; });
  for (const kind of ORDER) {
    help.addRow([]);
    const h = help.addRow([`صفحة «${SHEETS[kind].name}»`]);
    h.font = { bold: true, size: 12, color: { argb: 'FF0A63D1' } };
    const th = help.addRow(['العمود', 'إلزامي', 'الشرح', 'مثال']);
    th.eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = HEADER_FILL; });
    for (const c of SHEETS[kind].columns) {
      const r = help.addRow([c.header, c.required ? 'نعم' : '', c.hint || '', c.example || '']);
      r.getCell(3).alignment = { wrapText: true, vertical: 'top' };
    }
  }

  // Instructions open first when the file is new; the data sheet when it carries data
  wb.views = [{ activeTab: withData ? 0 : wb.worksheets.length - 1 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------------------------------------------------------------- reading an upload

function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
    if ('result' in v) return cellText(v.result);
    if ('text' in v) return cellText(v.text);
    if ('error' in v) return '';
  }
  return String(v);
}

const headerKey = (text) => norm(String(text).replace(/\*/g, ''));

function findSheet(wb, def) {
  const wanted = norm(def.name);
  const byName = wb.worksheets.find((ws) => norm(ws.name) === wanted);
  if (byName) return byName;
  // A sheet renamed by the user is still recognised by its required headers
  return wb.worksheets.find((ws) => {
    const heads = new Set();
    ws.getRow(1).eachCell((c) => heads.add(headerKey(cellText(c.value))));
    return def.columns.filter((c) => c.required).every((c) => heads.has(norm(c.header)));
  });
}

function readSheet(ws, def) {
  if (!ws) return [];
  const map = new Map();
  ws.getRow(1).eachCell((cell, col) => {
    const h = headerKey(cellText(cell.value));
    const c = def.columns.find((x) => norm(x.header) === h || (x.aliases || []).some((a) => norm(a) === h));
    if (c) map.set(col, c.key);
  });
  const missing = def.columns.filter((c) => c.required && ![...map.values()].includes(c.key));
  if (missing.length) {
    throw bad(`صفحة «${def.name}»: العمود ${missing.map((c) => `«${c.header}»`).join('، ')} غير موجود في الصف الأول. نزّل النموذج من جديد ولا تغيّر أسماء الأعمدة.`);
  }
  const out = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n === 1) return;
    const values = {};
    let any = false;
    for (const [col, key] of map) {
      const t = cellText(row.getCell(col).value).replace(/ /g, ' ').trim();
      values[key] = t;
      if (t) any = true;
    }
    if (any) out.push({ row: n, values });
  });
  return out;
}

async function readWorkbook(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw bad('اختر ملف Excel أولًا');
  if (buf.length > MAX_FILE_BYTES) throw bad('الملف كبير. قسّم البيانات على أكثر من ملف (حتى 5000 صف في الملف).');
  // xlsx is a zip: anything else (an old .xls, a CSV renamed) is refused clearly
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw bad('الملف لازم يكون بصيغة Excel الحديثة (.xlsx). افتحه في Excel واحفظه باسم ‎.xlsx');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf);
  } catch {
    throw bad('تعذر قراءة الملف. تأكد أنه ملف Excel سليم بصيغة ‎.xlsx');
  }
  const data = {};
  let total = 0;
  for (const kind of ORDER) {
    data[kind] = readSheet(findSheet(wb, SHEETS[kind]), SHEETS[kind]);
    total += data[kind].length;
  }
  if (!total) throw bad('الملف لا يحتوي على بيانات. املأ صفًا واحدًا على الأقل تحت العناوين.');
  if (total > MAX_ROWS) throw bad(`الملف فيه ${total} صف، والحد ${MAX_ROWS} صف في المرة الواحدة.`);
  return data;
}

// ---------------------------------------------------------------- checking

const money = (v) => {
  const t = String(v ?? '').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[,،\s]|ج\.?م\.?|جنيه/g, '').replace('٫', '.');
  if (t === '') return null;
  if (!/^\d+(\.\d+)?$/.test(t)) return NaN;
  return Math.round(Number(t) * 100) / 100;
};
const same = (a, b) => String(a ?? '') === String(b ?? '');

/**
 * Check every row against the database and the rest of the file. Each result row carries
 * action create | update | unchanged | error, the errors in Arabic and the field changes.
 */
async function analyse(client, data, user) {
  const branch = branchOf(user);
  const result = { specialties: [], doctors: [], services: [] };

  // --- specialties
  const specNames = data.specialties.map((r) => r.values.nameAr).filter(Boolean);
  const aliasNames = data.specialties.flatMap((r) => splitList(r.values.aliases));
  const resolve = async (names) => {
    if (!names.length) return new Map();
    const { rows } = await client.query(
      `SELECT v, resolve_specialty_code(v) AS code FROM unnest($1::text[]) AS v`, [[...new Set(names)]]);
    return new Map(rows.map((r) => [r.v, r.code]));
  };
  const allSpecRefs = [
    ...specNames, ...aliasNames,
    ...data.doctors.flatMap((r) => splitList(r.values.specialties)),
    ...data.services.map((r) => r.values.specialty).filter(Boolean)
  ];
  const resolved = await resolve(allSpecRefs);
  const specRows = (await client.query('SELECT code, name_ar, name_en, is_active FROM medical_specialties')).rows;
  const specByCode = new Map(specRows.map((s) => [s.code, s]));
  const aliasRows = (await client.query('SELECT alias_text, specialty_code FROM medical_specialty_aliases')).rows;

  const newSpecs = new Map(); // norm(name or alias) -> name of a specialty this file adds
  const seenSpec = new Map();
  for (const { row, values } of data.specialties) {
    const errors = [];
    const name = values.nameAr;
    const r = { row, values, errors, changes: [], action: 'create' };
    if (!name) errors.push('اسم التخصص بالعربي مطلوب');
    else if (name.length > 50) errors.push('اسم التخصص لا يزيد عن 50 حرفًا');
    if ((values.nameEn || '').length > 120) errors.push('الاسم الإنجليزي لا يزيد عن 120 حرفًا');
    const key = norm(name);
    if (name && seenSpec.has(key)) errors.push(`مكرر مع الصف ${seenSpec.get(key)}`);
    if (name) seenSpec.set(key, row);
    const code = name ? resolved.get(name) : null;
    const existing = code ? specByCode.get(code) : null;
    for (const a of splitList(values.aliases)) {
      if (a.length > 120) errors.push(`المرادف «${a}» أطول من 120 حرفًا`);
      const owner = resolved.get(a);
      if (owner && owner !== code) errors.push(`المرادف «${a}» مستخدم لتخصص آخر: ${specByCode.get(owner)?.name_ar || owner}`);
    }
    if (existing) {
      r.action = 'update';
      r.code = existing.code;
      r.label = existing.name_ar;
      if (!existing.is_active) r.changes.push('إعادة تفعيل التخصص');
      if (values.nameEn && !same(values.nameEn, existing.name_en)) r.changes.push(`الاسم الإنجليزي: ${existing.name_en || '—'} ← ${values.nameEn}`);
      const known = new Set(aliasRows.filter((x) => x.specialty_code === existing.code).map((x) => norm(x.alias_text)));
      const added = splitList(values.aliases).filter((a) => !known.has(norm(a)) && norm(a) !== norm(existing.name_ar));
      if (added.length) r.changes.push(`مرادفات جديدة: ${added.join('، ')}`);
      r.newAliases = added;
      if (!r.changes.length) r.action = 'unchanged';
    } else if (name) {
      r.label = name;
      r.newAliases = splitList(values.aliases).filter((a) => norm(a) !== key);
      newSpecs.set(key, name);
      for (const a of r.newAliases) newSpecs.set(norm(a), name);
    }
    if (errors.length) r.action = 'error';
    result.specialties.push(r);
  }
  // A reference to a specialty: one already in the catalog, or one this file adds
  const specialtyOf = (text) => {
    const code = resolved.get(text);
    if (code) {
      const s = specByCode.get(code);
      return { code, name: s.name_ar, active: s.is_active };
    }
    const added = newSpecs.get(norm(text));
    return added ? { code: null, name: added, active: true, pending: true } : null;
  };
  const willBeActive = (spec) => spec.active || result.specialties.some((r) => r.code === spec.code && r.action !== 'error');

  // --- doctors
  const emps = (await client.query(
    `SELECT id, employee_code, full_name, phone, job_title, is_doctor, is_active, specialties,
            COALESCE((SELECT array_agg(DISTINCT esa.specialty_code) FROM employee_specialty_assignments esa WHERE esa.employee_id = e.id), ARRAY[]::varchar[]) AS codes
       FROM employees e WHERE branch_id = $1`, [branch])).rows;
  const byCode = new Map(emps.map((e) => [norm(e.employee_code), e]));
  const seenDoc = new Map();
  for (const { row, values } of data.doctors) {
    const errors = [];
    const r = { row, values, errors, changes: [], action: 'create', label: values.fullName };
    if (!values.fullName) errors.push('اسم الطبيب مطلوب');
    else if (values.fullName.length > 200) errors.push('اسم الطبيب لا يزيد عن 200 حرف');
    if ((values.phone || '').length > 30) errors.push('رقم الموبايل لا يزيد عن 30 حرفًا');
    if ((values.jobTitle || '').length > 120) errors.push('المسمى الوظيفي لا يزيد عن 120 حرفًا');
    const specs = [];
    const list = splitList(values.specialties);
    for (const s of list) {
      const spec = specialtyOf(s);
      if (!spec) errors.push(`التخصص «${s}» غير موجود. أضفه في صفحة «التخصصات» بنفس الملف أو اختر من القائمة.`);
      else if (!willBeActive(spec)) errors.push(`التخصص «${spec.name}» موقوف`);
      else specs.push(spec);
    }
    r.specialties = [...new Map(specs.map((s) => [norm(s.name), s])).values()];
    const dupKey = values.code ? `c:${norm(values.code)}` : `n:${norm(values.fullName)}`;
    if (seenDoc.has(dupKey)) errors.push(`مكرر مع الصف ${seenDoc.get(dupKey)}`);
    seenDoc.set(dupKey, row);

    let existing = null;
    if (values.code) {
      existing = byCode.get(norm(values.code));
      if (!existing) errors.push(`لا يوجد موظف بالكود ${values.code}. اترك الكود فارغًا لإضافة طبيب جديد.`);
    } else if (values.fullName) {
      const matches = emps.filter((e) => e.is_doctor && norm(e.full_name) === norm(values.fullName));
      if (matches.length > 1) errors.push('يوجد أكثر من طبيب بنفس الاسم. اكتب كود الطبيب لتحديد المقصود.');
      existing = matches[0] || null;
    }
    if (!list.length && !existing) errors.push('اكتب تخصص الطبيب');
    r.keepSpecialties = !list.length;
    if (existing) {
      r.action = 'update';
      r.id = existing.id;
      r.code = existing.employee_code;
      if (!same(existing.full_name, values.fullName) && values.fullName) r.changes.push(`الاسم: ${existing.full_name} ← ${values.fullName}`);
      const before = new Set((existing.codes || []).map((c) => specByCode.get(c)?.name_ar).filter(Boolean).map(norm));
      const after = new Set(r.specialties.map((s) => norm(s.name)));
      if (list.length && (before.size !== after.size || [...after].some((x) => !before.has(x)))) r.changes.push(`التخصص: ${r.specialties.map((s) => s.name).join('، ')}`);
      if (values.phone && !same(values.phone, existing.phone)) r.changes.push(`الموبايل: ${values.phone}`);
      if (values.jobTitle && !same(values.jobTitle, existing.job_title)) r.changes.push(`المسمى: ${values.jobTitle}`);
      if (!existing.is_doctor) r.changes.push('يسجَّل كطبيب');
      if (!existing.is_active) r.changes.push('إعادة تفعيل');
      if (!r.changes.length) r.action = 'unchanged';
    }
    if (errors.length) r.action = 'error';
    result.doctors.push(r);
  }

  // --- services
  const svcs = (await client.query(
    `SELECT DISTINCT ON (code) id, code, name_ar, name_en, category, specialty_code, visit_kind, price, vat_rate,
            doctor_share_type, doctor_share_value, COALESCE(price_mode, 'fixed') AS price_mode, is_active
       FROM services WHERE branch_id = $1 ORDER BY code, is_active DESC, effective_from DESC, id DESC`, [branch])).rows;
  const svcByCode = new Map(svcs.map((s) => [s.code.toUpperCase(), s]));
  const seenSvc = new Map();
  for (const { row, values } of data.services) {
    const errors = [];
    const r = { row, values, errors, changes: [], action: 'create', label: values.nameAr };
    const code = (values.code || '').toUpperCase();
    if (code && !/^[A-Z0-9][A-Z0-9_.\-/]{0,39}$/.test(code)) errors.push('الكود حروف إنجليزية وأرقام وشرطة فقط، حتى 40 حرفًا');
    if (!values.nameAr) errors.push('اسم الخدمة مطلوب');
    else if (values.nameAr.length > 160) errors.push('اسم الخدمة لا يزيد عن 160 حرفًا');
    if ((values.nameEn || '').length > 160) errors.push('الاسم الإنجليزي لا يزيد عن 160 حرفًا');
    const category = values.category ? findCategory(values.category) : null;
    if (!values.category) errors.push('اختر القسم');
    else if (!category) errors.push(`القسم «${values.category}» غير معروف. اختر من القائمة.`);
    let spec = null;
    if (values.specialty) {
      spec = specialtyOf(values.specialty);
      if (!spec) errors.push(`التخصص «${values.specialty}» غير موجود. أضفه في صفحة «التخصصات» بنفس الملف أو اختر من القائمة.`);
      else if (!willBeActive(spec)) errors.push(`التخصص «${spec.name}» موقوف`);
    }
    let visitKind = null;
    if (category === 'clinic') {
      visitKind = values.visitKind ? findVisitKind(values.visitKind) : 'exam';
      if (!visitKind) errors.push('نوع الكشف: كشف أو استشارة');
    }
    const price = money(values.price);
    if (price === null) errors.push('السعر مطلوب');
    else if (Number.isNaN(price)) errors.push(`السعر «${values.price}» ليس رقمًا`);
    else if (price > 10000000) errors.push('السعر كبير جدًا');
    const vat = values.vatRate === '' || values.vatRate == null ? null : money(String(values.vatRate).replace('%', ''));
    if (Number.isNaN(vat) || (vat != null && vat > 100)) errors.push('الضريبة نسبة بين 0 و100');
    let shareType = values.shareType ? findShareType(values.shareType) : null;
    if (values.shareType && !shareType) errors.push('نوع نصيب الطبيب: نسبة % أو مبلغ ثابت أو بدون');
    const shareValue = money(String(values.shareValue ?? '').replace('%', ''));
    if (!shareType && shareValue != null && !Number.isNaN(shareValue) && shareValue > 0) shareType = 'percent';
    if (shareType && shareType !== 'none') {
      if (shareValue == null || Number.isNaN(shareValue)) errors.push('اكتب قيمة نصيب الطبيب');
      else if (shareType === 'percent' && shareValue > 100) errors.push('نسبة الطبيب لا تزيد عن 100%');
      else if (shareType === 'fixed' && price != null && shareValue > price) errors.push('نصيب الطبيب الثابت أكبر من سعر الخدمة');
    }
    const priceMode = values.priceMode ? findPriceMode(values.priceMode) : null;
    if (values.priceMode && !priceMode) errors.push('نوع السعر: ثابت أو متغير');

    const dupKey = code ? `c:${code}` : `n:${norm(values.nameAr)}|${category}|${norm(spec?.name)}|${visitKind}`;
    if (seenSvc.has(dupKey)) errors.push(`مكرر مع الصف ${seenSvc.get(dupKey)}`);
    seenSvc.set(dupKey, row);

    let existing = code ? svcByCode.get(code) : null;
    // A clinic visit is priced by specialty + kind (reception looks it up that way): one row for each pair
    const clinicTwin = (s) => s.is_active && s.category === 'clinic' && s.visit_kind === visitKind
      && (s.specialty_code || null) === (spec ? spec.code : null);
    if (!code && category === 'clinic' && visitKind && !(spec && spec.pending)) {
      existing = svcs.find(clinicTwin) || null;
    } else if (!code && values.nameAr && category) {
      // No code: the same name in the same department (and specialty) is the same service
      const matches = svcs.filter((s) => s.is_active && s.category === category && norm(s.name_ar) === norm(values.nameAr)
        && (!spec || spec.pending || s.specialty_code === spec.code));
      if (matches.length > 1) errors.push('يوجد أكثر من خدمة بنفس الاسم في هذا القسم. اكتب كود الخدمة لتحديد المقصود.');
      existing = matches[0] || null;
    }
    // Only a row that adds a clinic price can duplicate one: existing rows stay as they are
    if (!existing && category === 'clinic' && visitKind && !(spec && spec.pending)) {
      const twin = svcs.find(clinicTwin);
      if (twin) errors.push(`يوجد سعر ${VISIT_KINDS[visitKind]} ${spec ? spec.name : 'عام'} بالفعل بالكود ${twin.code}. اكتب هذا الكود لتعديله.`);
    }
    if (!existing && category === 'clinic' && visitKind) {
      const key = `clinic|${spec ? norm(spec.name) : ''}|${visitKind}`;
      if (seenSvc.has(key)) errors.push(`سعر ${VISIT_KINDS[visitKind]} لنفس التخصص مكرر مع الصف ${seenSvc.get(key)}`);
      else seenSvc.set(key, row);
    }
    if (existing && !values.visitKind) visitKind = null;
    r.next = {
      nameAr: values.nameAr, nameEn: values.nameEn || null, category, visitKind, price,
      vatRate: vat, shareType, shareValue: shareType && shareType !== 'none' ? shareValue : null, priceMode, spec
    };
    if (existing) {
      r.action = 'update';
      r.id = existing.id;
      r.code = existing.code;
      const n = r.next;
      if (!existing.is_active) r.changes.push('إعادة تفعيل الخدمة');
      if (n.nameAr && !same(n.nameAr, existing.name_ar)) r.changes.push(`الاسم: ${existing.name_ar} ← ${n.nameAr}`);
      if (n.nameEn && !same(n.nameEn, existing.name_en)) r.changes.push(`الاسم الإنجليزي: ${n.nameEn}`);
      if (n.category && n.category !== existing.category) r.changes.push(`القسم: ${CATEGORIES[existing.category] || existing.category} ← ${CATEGORIES[n.category]}`);
      if (spec && (spec.pending || spec.code !== existing.specialty_code)) r.changes.push(`التخصص: ${specByCode.get(existing.specialty_code)?.name_ar || '—'} ← ${spec.name}`);
      if (n.visitKind && n.visitKind !== existing.visit_kind) r.changes.push(`النوع: ${VISIT_KINDS[n.visitKind]}`);
      if (price != null && !Number.isNaN(price) && Number(existing.price) !== price) r.changes.push(`السعر: ${Number(existing.price)} ← ${price}`);
      if (vat != null && !Number.isNaN(vat) && Number(existing.vat_rate) !== vat) r.changes.push(`الضريبة: ${Number(existing.vat_rate)}% ← ${vat}%`);
      if (shareType) {
        const t = shareType === 'none' ? null : shareType;
        if (t !== (existing.doctor_share_type || null) || (t && Number(existing.doctor_share_value) !== shareValue)) {
          r.changes.push(`نصيب الطبيب: ${t ? (t === 'percent' ? `${shareValue}%` : `${shareValue} ج.م`) : 'بدون'}`);
        }
      }
      if (priceMode && priceMode !== existing.price_mode) {
        if (existing.price_mode === 'open') errors.push('هذه الخدمة سعرها يحدده الطبيب؛ غيّر نوعها من شاشة الخدمات');
        else r.changes.push(`نوع السعر: ${PRICE_MODES[priceMode]}`);
      }
      if (!r.changes.length) r.action = 'unchanged';
    } else if (code) {
      r.code = code;
    }
    if (errors.length) r.action = 'error';
    result.services.push(r);
  }
  return result;
}

function summarise(result) {
  const out = {};
  let errors = 0;
  for (const kind of ORDER) {
    const rows = result[kind];
    const count = (a) => rows.filter((r) => r.action === a).length;
    out[kind] = { total: rows.length, create: count('create'), update: count('update'), unchanged: count('unchanged'), error: count('error') };
    errors += out[kind].error;
  }
  return { ...out, errors };
}

const publicRow = (r) => ({ row: r.row, action: r.action, label: r.label || '', code: r.code || null, errors: r.errors, changes: r.changes, values: r.values });

function checkPermissions(data, user) {
  for (const kind of ORDER) if (data[kind].length) checkPermission(user, SHEETS[kind].permission);
}

/** Check an uploaded file without writing anything. */
async function preview(file, user) {
  requireDb();
  const data = await readWorkbook(file);
  checkPermissions(data, user);
  // The same checks a commit runs, on a scoped connection that only reads
  const result = await withUserContext(user, (client) => analyse(client, data, user));
  const sheets = {};
  for (const kind of ORDER) sheets[kind] = { name: SHEETS[kind].name, rows: result[kind].map(publicRow) };
  return { summary: summarise(result), sheets };
}

// ---------------------------------------------------------------- applying

async function nextServiceCodes(client, branch) {
  const { rows } = await client.query(`SELECT code FROM services WHERE branch_id = $1 AND code ~ '^SVC-[0-9]+$'`, [branch]);
  let n = rows.reduce((m, r) => Math.max(m, Number(r.code.slice(4))), 0);
  return () => `SVC-${String(++n).padStart(4, '0')}`;
}

async function applySpecialties(client, rows, user) {
  const created = new Map();
  for (const r of rows) {
    if (r.action === 'unchanged') continue;
    let code = r.code;
    if (r.action === 'create') {
      const { rows: [{ next }] } = await client.query('SELECT LEAST(COALESCE(MAX(sort_order), 0) + 10, 32000) AS next FROM medical_specialties');
      const ins = await client.query(
        `INSERT INTO medical_specialties (code, name_ar, name_en, sort_order)
         VALUES ('SP_' || UPPER(SUBSTRING(MD5($1) FROM 1 FOR 12)), $1, $2, $3) RETURNING code`,
        [r.values.nameAr, r.values.nameEn || null, next]);
      code = ins.rows[0].code;
    } else {
      await client.query(
        `UPDATE medical_specialties SET name_en = COALESCE(NULLIF($2, ''), name_en), is_active = true, updated_at = NOW() WHERE code = $1`,
        [code, r.values.nameEn || '']);
    }
    for (const a of r.newAliases || []) {
      await client.query(
        'INSERT INTO medical_specialty_aliases (alias_text, specialty_code) VALUES ($1, $2) ON CONFLICT (alias_text) DO NOTHING', [a, code]);
    }
    created.set(norm(r.values.nameAr), code);
  }
  return created;
}

async function specCode(client, spec) {
  if (!spec) return null;
  if (spec.code) return spec.code;
  const { rows } = await client.query('SELECT resolve_specialty_code($1) AS code', [spec.name]);
  return rows[0].code;
}

async function applyDoctors(client, rows, user) {
  const branch = branchOf(user);
  for (const r of rows) {
    if (r.action === 'unchanged') continue;
    const names = r.specialties.map((s) => s.name);
    const v = r.values;
    let emp;
    if (r.action === 'create') {
      const code = await hr.nextEmployeeCode(client, branch);
      emp = (await client.query(
        `INSERT INTO employees (employee_code, full_name, department, job_title, phone, is_active, branch_id, is_doctor, specialties, staff_category)
         VALUES ($1, $2, $3, $4, $5, true, $6, true, $7, 'doctor') RETURNING *`,
        [code, v.fullName, names[0], v.jobTitle || 'طبيب', v.phone || null, branch, names])).rows[0];
    } else {
      // An empty specialty cell keeps the doctor's specialties and department as they are
      const keep = r.keepSpecialties;
      emp = (await client.query(
        `UPDATE employees SET full_name = $2, specialties = CASE WHEN $8 THEN specialties ELSE $3 END,
                phone = COALESCE(NULLIF($4, ''), phone),
                job_title = COALESCE(NULLIF($5, ''), job_title), is_doctor = true, staff_category = 'doctor', is_active = true,
                department = CASE WHEN NOT $8 AND COALESCE(NULLIF($5, ''), job_title) = 'طبيب' THEN $6 ELSE department END
          WHERE id = $1 AND branch_id = $7 RETURNING *`,
        [r.id, v.fullName, names, v.phone || '', v.jobTitle || '', names[0] || null, branch, keep])).rows[0];
      if (keep) continue;
    }
    await hr.syncEmployeeSpecialtyAssignments(client, emp);
    if (emp.user_id) await hr.syncUserSpecialties(client, emp.id, emp.user_id);
  }
}

async function applyServices(client, rows, user) {
  const branch = branchOf(user);
  const nextCode = await nextServiceCodes(client, branch);
  for (const r of rows) {
    if (r.action === 'unchanged') continue;
    const n = r.next;
    const spec = await specCode(client, n.spec);
    const share = n.shareType === 'none' ? [null, null] : n.shareType ? [n.shareType, String(n.shareValue)] : undefined;
    if (r.action === 'create') {
      const code = r.code || nextCode();
      const { rows: [s] } = await client.query(
        `INSERT INTO services (code, name_ar, name_en, category, price, specialty_code, visit_kind, vat_rate, price_mode,
                               doctor_share_type, doctor_share_value, branch_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [code, n.nameAr, n.nameEn, n.category, n.price, spec, n.visitKind, n.vatRate || 0, n.priceMode || 'fixed',
          share ? share[0] : null, share ? share[1] : null, branch, user.id]);
      await client.query(
        `INSERT INTO service_price_history (service_id, branch_id, old_price, new_price, changed_by, reason) VALUES ($1,$2,NULL,$3,$4,$5)`,
        [s.id, branch, n.price, user.id, REASON]);
      continue;
    }
    const { rows: [before] } = await client.query('SELECT * FROM services WHERE id = $1 AND branch_id = $2 FOR UPDATE', [r.id, branch]);
    const sets = ['name_ar = $2', 'is_active = true'];
    const params = [r.id, n.nameAr];
    const set = (col, val) => { params.push(val); sets.push(`${col} = $${params.length}`); };
    if (n.nameEn) set('name_en', n.nameEn);
    if (n.category) set('category', n.category);
    if (n.spec) set('specialty_code', spec);
    if (n.visitKind) set('visit_kind', n.visitKind);
    if (n.price != null) set('price', n.price);
    if (n.vatRate != null) set('vat_rate', n.vatRate);
    if (n.priceMode) set('price_mode', n.priceMode);
    if (share) { set('doctor_share_type', share[0]); set('doctor_share_value', share[1]); }
    await client.query(`UPDATE services SET ${sets.join(', ')} WHERE id = $1`, params);
    if (n.price != null && Number(before.price) !== n.price) {
      await client.query(
        `INSERT INTO service_price_history (service_id, branch_id, old_price, new_price, changed_by, reason) VALUES ($1,$2,$3,$4,$5,$6)`,
        [r.id, branch, before.price, n.price, user.id, REASON]);
    }
  }
}

/** Apply the whole file in one transaction; refused (nothing written) while any row has an error. */
async function commit(file, user, { fileName } = {}) {
  requireDb();
  const data = await readWorkbook(file);
  checkPermissions(data, user);
  return withTransaction(async (client) => {
    // One import at a time per branch, so two uploads never race on new codes
    await client.query('SELECT pg_advisory_xact_lock($1)', [880000 + Number(branchOf(user))]);
    const result = await analyse(client, data, user);
    const summary = summarise(result);
    if (summary.errors) {
      throw bad(`الملف فيه ${summary.errors} صف به أخطاء. صلّحها وارفع الملف تاني؛ لم يتم حفظ أي شيء.`, { summary });
    }
    await applySpecialties(client, result.specialties, user);
    await applyDoctors(client, result.doctors, user);
    await applyServices(client, result.services, user);
    await audit.record(client, {
      user, action: 'data_import.commit', entity: 'data_import', entityId: null,
      after: { fileName: fileName ? String(fileName).slice(0, 200) : null, summary }
    });
    return { summary };
  }, user).catch((err) => {
    if (err.code === '23505') throw new AppError(ErrorCodes.CONFLICT, 'كود مكرر في الملف أو مستخدم من قبل. راجع الأكواد وارفع الملف تاني.', 409);
    throw err;
  });
}

module.exports = { buildTemplate, preview, commit, SHEETS, CATEGORIES, _internal: { readWorkbook, norm, money } };
