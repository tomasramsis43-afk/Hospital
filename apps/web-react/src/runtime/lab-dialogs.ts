/**
 * Lab screen dialogs: catalogue test editor, panel editor, trend chart, result history.
 * Needs api() from api.js.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- moved from the plain page scripts */
// Moved from apps/web/assets/js/lab-dialogs.js.
const global = (typeof window !== 'undefined' ? window : globalThis) as any;
const SAMPLE_TYPES = [['blood', 'دم'], ['urine', 'بول'], ['stool', 'براز'], ['sputum', 'بلغم'], ['swab', 'مسحة'], ['other', 'أخرى']];

const el = (tag: any, props = {}, ...children: any[]) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const button = (text: any, onClick: any, className = 'btn') => {
  const b = el('button', { type: 'button', className, textContent: text });
  b.addEventListener('click', onClick);
  return b;
};
const select = (options: any, value = '') => {
  const s = el('select');
  for (const [v, label] of options) s.append(new Option(label, v));
  s.value = value ?? '';
  return s;
};
const input = (value = '', props: any = {}) => el('input', { value: value ?? '', ...props });
const field = (label: any, control: any) => el('div', { className: 'field' }, el('label', { textContent: label }), control);

// A dialog with a scrolling body; onSave may throw and the message stays inside.
function modal(title: any, body: any, onSave?: any) {
  const dialog = el('dialog', { className: 'edit-dialog lab-dialog' });
  const error = el('p', { className: 'edit-dialog-error' });
  error.setAttribute('role', 'alert');
  const actions = el('div', { className: 'actions' });
  if (onSave) {
    const save = button('حفظ', async () => {
      save.disabled = true;
      error.textContent = '';
      try { await onSave(); dialog.close(); } catch (e: any) { error.textContent = e.message; }
      save.disabled = false;
    }, 'btn btn-primary');
    actions.append(save);
  }
  actions.append(button(onSave ? 'إلغاء' : 'إغلاق', () => dialog.close()));
  const form = el('form', {}, el('h2', { textContent: title }), el('div', { className: 'edit-dialog-body' }, body), error, actions);
  form.addEventListener('submit', (e: any) => e.preventDefault());
  dialog.append(form);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

const number = (control: any, label: any): any => {
  const raw = control.value.trim();
  if (!raw) return null;
  if (!Number.isFinite(Number(raw))) throw new Error(`رقم غير صحيح في "${label}": ${raw}`);
  return Number(raw);
};

const RANGE_COLUMNS = [['name', 'البند'], ['unit', 'الوحدة'], ['sex', 'النوع'], ['ageMin', 'سن من'], ['ageMax', 'سن إلى'],
  ['low', 'أدنى'], ['high', 'أعلى'], ['criticalLow', 'حرج أدنى'], ['criticalHigh', 'حرج أعلى']];

async function testEditor({ tests, onSaved }: any) {
  const [services, stock] = await Promise.all([global.api('/services?category=lab'), global.api('/lab/consumable-items')]);
  let current: any = null;
  const pick = select([['', 'تحليل جديد'], ...tests.map((t: any) => [t.id, t.name])]);
  const name = input('', { maxLength: 200 });
  const service = select([['', '—'], ...services.map((s: any) => [s.id, `${s.nameAr || s.name_ar} — ${s.price}`])]);
  const sampleType = select(SAMPLE_TYPES, 'blood');
  const tat = input('', { inputMode: 'numeric' });
  const ranges = el('tbody');
  const reagents = el('div');

  function rangeRow(v: any = {}) {
    const cells: any = {};
    const tr = el('tr');
    for (const [key, label] of RANGE_COLUMNS) {
      cells[key] = key === 'sex' ? select([['', 'الكل'], ['male', 'ذكر'], ['female', 'أنثى']], v.sex) : input(v[key]);
      cells[key].setAttribute('aria-label', label);
      tr.append(el('td', {}, cells[key]));
    }
    tr.cells_ = cells;
    tr.append(el('td', {}, button('×', () => tr.remove(), 'mini')));
    ranges.append(tr);
  }

  function reagentRow(v: any = {}) {
    const item = select([['', 'اختر الصنف'], ...stock.map((s: any) => [s.id, `${s.name} (${s.quantity} ${s.unit || ''})`])], v.itemId);
    const quantity = input(v.quantity, { inputMode: 'decimal', placeholder: 'الكمية' });
    const row = el('div', { className: 'reagent-row' }, item, quantity, button('×', () => row.remove(), 'mini'));
    row.cells_ = { item, quantity };
    reagents.append(row);
  }

  async function show(test: any) {
    current = test;
    name.value = test?.name || '';
    name.readOnly = !!test;
    service.value = test?.serviceId || '';
    sampleType.value = test?.sampleType || 'blood';
    tat.value = test?.tatMinutes || '';
    ranges.replaceChildren();
    reagents.replaceChildren();
    for (const item of test?.items || []) {
      for (const r of item.ranges.length ? item.ranges : [{}]) rangeRow({ ...r, name: item.name, unit: item.unit });
    }
    if (!test) { rangeRow(); return; }
    for (const c of await global.api(`/lab/tests/${test.id}/consumables`)) reagentRow(c);
  }
  pick.addEventListener('change', () => show(tests.find((t: any) => String(t.id) === pick.value)));

  const table = el('table', { className: 'range-table' },
    el('thead', {}, el('tr', {}, ...RANGE_COLUMNS.map(([, label]) => el('th', { textContent: label })), el('th'))), ranges);
  const body = el('div', {},
    field('التحليل', pick),
    el('div', { className: 'lab-form-grid' },
      field('اسم التحليل', name), field('الخدمة في قائمة الأسعار', service),
      field('نوع العينة', sampleType), field('زمن التسليم بالدقائق', tat)),
    el('div', { className: 'table-scroll' }, table),
    el('div', { className: 'actions' }, button('إضافة بند أو معدل', () => rangeRow())),
    el('h3', { textContent: 'الكواشف المستهلكة' }), reagents,
    el('div', { className: 'actions' }, button('إضافة كاشف', () => reagentRow())));

  modal('دليل التحاليل', body, async () => {
    if (!name.value.trim()) throw new Error('اكتب اسم التحليل');
    const items: any[] = [];
    for (const tr of ranges.children) {
      const c = tr.cells_;
      const itemName = c.name.value.trim();
      if (!itemName) continue;
      let item = items.find((i) => i.name === itemName);
      if (!item) items.push(item = { name: itemName, unit: c.unit.value.trim() || null, ranges: [] });
      const range: any = { sex: c.sex.value || null };
      for (const [key, label] of RANGE_COLUMNS.slice(3)) range[key] = number(c[key], label);
      if (Object.values(range).some((v) => v != null)) item.ranges.push(range);
    }
    if (!items.length) throw new Error('أضف بنداً واحداً على الأقل');
    const consumables = Array.from<any>(reagents.children).filter((r: any) => r.cells_.item.value).map((r: any) => {
      const quantity = number(r.cells_.quantity, 'الكمية');
      if (!(quantity > 0)) throw new Error('اكتب كمية كل كاشف');
      return { itemId: Number(r.cells_.item.value), quantity };
    });
    const saved = await global.api('/lab/catalog', {
      name: name.value.trim(), items, sampleType: sampleType.value,
      tatMinutes: number(tat, 'زمن التسليم'), serviceId: service.value ? Number(service.value) : null
    });
    if (consumables.length || current) await global.api(`/lab/tests/${saved.id}/consumables`, { items: consumables }, { method: 'PUT' });
    await onSaved();
  });
  await show(null);
}

function panelEditor({ tests, panels, onSaved }: any) {
  const pick = select([['', 'باقة جديدة'], ...panels.map((p: any) => [p.id, p.name])]);
  const name = input('', { maxLength: 200 });
  const checks = tests.map((t: any) => {
    const box = el('input', { type: 'checkbox', value: t.id });
    return { box, label: el('label', { className: 'check-row' }, box, el('span', { textContent: t.name })) };
  });
  pick.addEventListener('change', () => {
    const panel = panels.find((p: any) => String(p.id) === pick.value);
    name.value = panel?.name || '';
    name.readOnly = !!panel;
    for (const c of checks) c.box.checked = !!panel?.testIds.includes(Number(c.box.value));
  });
  const body = el('div', {}, field('الباقة', pick), field('اسم الباقة', name), ...checks.map((c: any) => c.label));
  modal('باقات التحاليل', body, async () => {
    const testIds = checks.filter((c: any) => c.box.checked).map((c: any) => Number(c.box.value));
    if (!name.value.trim() || !testIds.length) throw new Error('اكتب الاسم واختر تحليلاً على الأقل');
    await global.api('/lab/panels', { name: name.value.trim(), testIds });
    await onSaved();
  });
}

function chart(points: any) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 600 180');
  svg.setAttribute('class', 'trend-chart');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'تطور التحليل');
  const values = points.map((p: any) => p.numeric);
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const xy = points.map((p: any, i: any) => [40 + (i * 520) / (points.length - 1), 150 - ((p.numeric - min) / span) * 120]);
  const add = (tag: any, attrs: any, text?: any) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text != null) node.textContent = text;
    svg.append(node);
  };
  add('polyline', { points: xy.map((p: any) => p.join(',')).join(' '), fill: 'none', stroke: 'currentColor', 'stroke-width': 2 });
  xy.forEach(([x, y]: any, i: any) => {
    add('circle', { cx: x, cy: y, r: 4, class: points[i].flag === 'normal' ? 'dot' : 'dot out' });
    add('text', { x, y: y - 9, 'text-anchor': 'middle' }, points[i].value);
    add('text', { x, y: 172, 'text-anchor': 'middle' }, new Date(points[i].at).toLocaleDateString('en-GB').slice(0, 5));
  });
  return svg;
}

async function trend(patientId: any, testName: any) {
  const points = await global.api(`/lab/trend?patientId=${patientId}&test=${encodeURIComponent(testName)}`);
  const numeric = points.filter((p: any) => p.numeric != null).slice(-10);
  const rows = points.slice().reverse().map((p: any) => el('tr', {},
    el('td', { textContent: new Date(p.at).toLocaleDateString('ar-EG-u-nu-latn') }),
    el('td', { textContent: `${p.value} ${p.unit || ''}`, className: p.flag === 'critical' ? 'critical' : '' }),
    el('td', { textContent: p.referenceRange || '—' })));
  const body = el('div', {});
  if (numeric.length > 1) body.append(chart(numeric));
  body.append(el('table', {}, el('tbody', {}, ...rows)));
  modal(testName, body);
}

const ACTIONS = {
  'lab.sample.receive': 'استلام العينة', 'lab.sample.reject': 'رفض العينة', 'lab.result.enter': 'إدخال النتيجة',
  'lab.result.correct': 'تعديل النتيجة', 'lab.result.verify': 'اعتماد', 'lab.result.print': 'طباعة',
  'lab.critical.ack': 'تسجيل بلاغ حرج', 'lab.report_link.create': 'إنشاء رابط'
};

async function timeline(resultId: any) {
  const events = await global.api(`/lab/results/${resultId}/timeline`);
  const rows = events.map((e: any) => el('tr', {},
    el('td', { textContent: new Date(e.at).toLocaleString('ar-EG-u-nu-latn') }),
    el('td', { textContent: (ACTIONS as any)[e.action] || e.action }),
    el('td', { textContent: e.by || '—' }),
    el('td', { textContent: e.reason || '' })));
  modal('سجل الطلب', el('table', {}, el('tbody', {}, ...rows)));
}

global.LabDialogs = { testEditor, panelEditor, trend, timeline };
export {};
