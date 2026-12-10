/** Shared treasury pieces: cash count dialog and shift closing report. Needs api.js and, from the React bundle, window.HospitalEdit and window.HospitalPrint. */
/* eslint-disable @typescript-eslint/no-explicit-any -- moved from the plain page scripts */
// Moved from apps/web/assets/js/treasury.js.
import { html } from './api';

const global = (typeof window !== 'undefined' ? window : globalThis) as any;
const NOTES = ['200', '100', '50', '20', '10', '5', '1', '0.5', '0.25'];
const money = (v: any) => Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Blind count: the expected figure is not shown until the server compares it. */
function countCash({ title, saveLabel, onSave }: any) {
  const dialog = global.HospitalEdit.open({
    title, saveLabel,
    message: 'اكتب عدد كل فئة، أو اكتب الإجمالي مباشرة.',
    fields: [
      ...NOTES.map((n) => ({ name: `n${n.replace('.', '_')}`, label: `فئة ${n}`, type: 'number', min: 0, step: '1' })),
      { name: 'total', label: 'الإجمالي المعدود (ج.م)', type: 'number', min: 0, step: '0.01', required: true },
      { name: 'reason', label: 'سبب العجز أو الزيادة (إن وجد)', type: 'textarea', maxLength: 500 }
    ],
    onSave: async (values: any) => {
      const counts: any = {};
      for (const n of NOTES) {
        const count = Number(values[`n${n.replace('.', '_')}`]);
        if (count) counts[n] = count;
      }
      await onSave({
        total: values.total,
        counts: Object.keys(counts).length ? counts : undefined,
        varianceReason: values.reason || undefined
      });
    }
  });
  dialog.classList.add('cash-count');
  const form = dialog.querySelector('form');
  form.addEventListener('input', (e: any) => {
    if (!/^n\d/.test(e.target.name)) return;
    const piasters = NOTES.reduce((sum, n) =>
      sum + Math.round(Number(n) * 100) * Number(form.elements[`n${n.replace('.', '_')}`].value || 0), 0);
    form.elements.total.value = (piasters / 100).toFixed(2);
  });
}

async function printShiftReport(shiftId: any) {
  const r = await global.api(`/shifts/${shiftId}/report`);
  const when = (d: any) => (d ? new Date(d).toLocaleString('ar-EG-u-nu-latn') : '—');
  const row = (label: any, value: any) => html`<tr><td>${label}</td><td><bdi>${value}</bdi></td></tr>`;
  const counts = r.closingCounts
    ? '<h2>جرد الإقفال بالفئات</h2><table><tr><th>الفئة</th><th>العدد</th><th>القيمة</th></tr>'
      + Object.entries<any>(r.closingCounts).sort((a: any, b: any) => b[0] - a[0])
        .map(([note, n]: any) => html`<tr><td>${note}</td><td>${n}</td><td>${money(note * n)}</td></tr>`).join('') + '</table>'
    : '';
  const reasons = [r.openingReason && `التسليم: ${r.openingReason}`, r.closingReason && `الإقفال: ${r.closingReason}`].filter(Boolean).join(' · ');
  const body = html`<div class="head"><div><div class="brand">تقرير إقفال وردية رقم ${r.id}</div><div class="sub">أمين الخزنة: ${r.userName}</div></div>
      <div class="meta"><div>الفتح: ${when(r.openedAt)}</div><div>الإقفال: ${when(r.closedAt)}</div></div></div>`
    + '<table>'
    + row('رصيد الاستلام', money(r.opening))
    + row('فرق التسليم', money(r.openingVariance))
    + row('تحصيل فواتير نقدي', money(r.invoices))
    + row('إيرادات أخرى نقدية', money(r.otherIncome))
    + row('مستردات', money(r.refunds))
    + row('مصروفات معتمدة', money(r.expenses))
    + row('توريدات', money(r.deposits))
    + row('المفروض في الدرج', money(r.expected))
    + row('المعدود فعلياً', r.closing === null ? 'لم تقفل' : money(r.closing))
    + row('العجز أو الزيادة', r.variance === null ? '—' : money(r.variance))
    + row('تحصيل غير نقدي (خارج الدرج)', money(r.nonCash))
    + (reasons ? row('أسباب الفروق', reasons) : '')
    + '</table>' + counts
    + html`<div class="foot" style="display:flex;gap:24px">
        <div style="flex:1;text-align:center">المسلِّم: ${r.userName}<br><br>________</div>
        <div style="flex:1;text-align:center">المستلم<br><br>________</div>
        <div style="flex:1;text-align:center">المشرف: ${r.closedByName || ''}<br><br>________</div></div>`;
  global.HospitalPrint.openPrintWindow(`وردية ${r.id}`, body);
}

async function openAttachment(expenseId: any) {
  const file = await global.api(`/cashbox/expenses/${expenseId}/attachment`);
  const bytes = Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
  const link = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([bytes], { type: file.type })), download: file.name
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

/** Photos are shrunk before upload so a phone picture fits the server limit. */
async function readAttachment(file: any) {
  if (!file) return undefined;
  let blob = file;
  let name = file.name;
  if (file.type.startsWith('image/')) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width * scale, height: bitmap.height * scale });
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    name = name.replace(/\.\w+$/, '') + '.jpg';
  }
  if (blob.size > 700 * 1024) throw new Error('حجم المرفق أكبر من 700 كيلوبايت');
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('تعذرت قراءة المرفق'));
    reader.readAsDataURL(blob);
  });
  return { name: name.slice(-200), type: blob.type, data };
}

global.Treasury = { money, countCash, printShiftReport, openAttachment, readAttachment };
export {};
