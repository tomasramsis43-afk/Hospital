import { useEffect, useRef, useState } from 'react';
import { api, formDialog, hasRole, print, reasonField, toast } from '../../lib/legacy';
import { useAction, useListNav, useLive, useLoad } from '../../lib/hooks';
import { ExportButtons, type ExportCol } from '../../components/ExportButtons';
import { Sheet } from '../../components/Sheet';
import { escapeHtml as esc } from '../../lib/html';

type Order = { id: number; patientId: number; patientName?: string; mrn?: string; visitNumber?: string; status: string; notes?: string; heldInvoiceNumber?: string | null; items?: Array<{ name?: string; serviceId?: number }> };
type Sample = { id: number; orderId: number; patientId: number; patientName?: string; barcode: string; sampleType: string; receivedAt: string };
type Test = { name: string; code?: string | null; value: string; unit?: string | null; referenceRange?: string | null; flag: string };
type Result = { id: number; orderId: number; patientId: number; visitId?: number; sampleId?: number; patientName?: string; mrn?: string; status: string; critical?: boolean; enteredAt: string; version: number; barcode?: string; correctionReason?: string; receivedBy?: string; enteredBy?: string; verifiedBy?: string; tests: Test[] };
type CatalogTest = { id: number; name: string; serviceId?: number; sampleType?: string; items: Array<{ name: string; unit?: string }> };
type LabPanel = { id: number; name: string; tests: Array<CatalogTest & { serviceId?: number }> };
type Row = { key: number; name: string; code?: string; value: string; unit: string; range: string; placeholder?: string; flag: string; manual?: boolean };
type Active = { order: Order; correcting?: Result };
type LabDialogs = { testEditor(o: { tests: CatalogTest[]; onSaved(): Promise<void> }): Promise<unknown>; panelEditor(o: { tests: CatalogTest[]; panels: LabPanel[]; onSaved(): Promise<void> }): unknown; trend(patientId: number, name: string): Promise<unknown>; timeline(id: number): Promise<unknown> };
type Globals = { LabDialogs: LabDialogs; Code128: { svg(code: string, o: { module: number; height: number }): string }; qrcode(t: number, l: string): { addData(s: string): void; make(): void; createSvgTag(o: object): string } };

const g = () => window as unknown as Globals;
const STATUS: Record<string, string> = { final: 'بانتظار الاعتماد', verified: 'معتمدة', corrected: 'نسخة سابقة' };
const INV_STATUS: Record<string, string> = { sent: 'أُرسلت للخزنة', approved: 'معتمدة بانتظار التحصيل', partial: 'سداد جزئي' };
const FLAGS: Array<[string, string]> = [['normal', 'طبيعي'], ['low', 'منخفض'], ['high', 'مرتفع'], ['critical', 'حرج']];
const dt = (d: string) => new Date(d).toLocaleString('ar-EG-u-nu-latn');
const fmtMins = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}س ${m % 60}د` : `${m}د`);
const orderBadge = (o: Order) => (o.heldInvoiceNumber ? 'قبل السداد' : o.status === 'paid' ? (o.notes?.startsWith('inpatient') ? 'تنويم' : 'مدفوع') : 'جارٍ');
type LabService = { id: number; code?: string; nameAr?: string; name_ar?: string; price?: string };

/** Pick one or more tests or panels to add to an order: a wide searchable list instead of a long dropdown. */
type PickProps = { panels: LabPanel[]; onClose(): void; onSend(serviceIds: number[]): Promise<void> };
function AddTestsSheet({ open, ...props }: PickProps & { open: boolean }) {
  return <Sheet title="إضافة تحليل للطلب" open={open} onClose={props.onClose} wide><AddTestsBody {...props} /></Sheet>;
}

function AddTestsBody({ panels, onClose, onSend }: PickProps) {
  const [services, setServices] = useState<LabService[] | null>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState('');
  const { busy, run } = useAction();
  useEffect(() => {
    api<LabService[]>('/services?category=lab').then(setServices).catch((e: Error) => setError(e.message));
  }, []);
  const norm = (s: string) => s.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  const rows: Array<{ key: string; name: string; sub: string; price?: string }> = [
    ...panels.map((p) => ({ key: `p${p.id}`, name: p.name, sub: `باقة · ${p.tests.length} تحليل` })),
    ...(services || []).map((x) => ({ key: `s${x.id}`, name: String(x.nameAr || x.name_ar || ''), sub: x.code || '', price: x.price }))
  ].filter((r) => !q.trim() || norm(`${r.name} ${r.sub}`).includes(norm(q.trim())));
  const toggle = (k: string) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  const send = () => void run(async () => {
    setError('');
    const ids: number[] = [];
    for (const k of picked) {
      if (k[0] === 's') { ids.push(Number(k.slice(1))); continue; }
      const panel = panels.find((p) => `p${p.id}` === k)!;
      const unlinked = panel.tests.filter((t) => !t.serviceId).map((t) => t.name);
      if (unlinked.length) { setError(`اربط هذه التحاليل بقائمة الأسعار أولاً: ${unlinked.join('، ')}`); return; }
      ids.push(...panel.tests.map((t) => t.serviceId!));
    }
    if (!ids.length) { setError('اختر تحليلاً واحداً على الأقل'); return; }
    try { await onSend([...new Set(ids)]); } catch (e) { setError((e as Error).message); }
  });
  return (
      <div className="lab-pick">
        <input type="search" className="lab-pick-q" placeholder="ابحث باسم التحليل أو الكود أو الباقة…" aria-label="بحث التحاليل" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <div className="lab-pick-list" role="listbox" aria-multiselectable="true" aria-label="التحاليل والباقات">
          {!services && !error ? <div className="muted">جارٍ التحميل…</div> : rows.length ? rows.map((r) => (
            <label key={r.key} className={`lab-pick-row${picked.includes(r.key) ? ' on' : ''}`} role="option" aria-selected={picked.includes(r.key)}>
              <input type="checkbox" checked={picked.includes(r.key)} onChange={() => toggle(r.key)} />
              <span className="lab-pick-name"><bdi>{r.name}</bdi>{r.sub && <small className="muted"><bdi>{r.sub}</bdi></small>}</span>
              {r.price != null && <span className="lab-pick-price">{r.price}</span>}
            </label>
          )) : <div className="muted">لا توجد نتائج</div>}
        </div>
        {error && <p className="message error" role="alert">{error}</p>}
        <div className="actions lab-pick-foot">
          <span className="muted">{picked.length ? `تم اختيار ${picked.length}` : 'اختر تحليلاً أو أكثر'}</span>
          <button className="btn" type="button" onClick={onClose}>إلغاء</button>
          <button className="btn btn-primary" type="button" disabled={busy || !picked.length} onClick={send}>إرسال للخزنة</button>
        </div>
      </div>
  );
}
/** Results export one line per test. */
type ResultLine = { r: Result; t: Test };
const resultLines = (list: readonly Result[] | null | undefined): ResultLine[] => (list || []).flatMap((r) => (r.tests?.length ? r.tests : [{ name: '', value: '', flag: '' }]).map((t) => ({ r, t })));
const RESULT_COLS: Array<ExportCol<ResultLine>> = [
  { label: 'المريض', value: (x) => x.r.patientName }, { label: 'الرقم الطبي', value: (x) => x.r.mrn }, { label: 'الباركود', value: (x) => x.r.barcode },
  { label: 'التاريخ', value: (x) => dt(x.r.enteredAt) }, { label: 'التحليل', value: (x) => x.t.name }, { label: 'النتيجة', type: 'text', value: (x) => x.t.value },
  { label: 'الوحدة', value: (x) => x.t.unit }, { label: 'المعدل الطبيعي', value: (x) => x.t.referenceRange },
  { label: 'التنبيه', tr: true, value: (x) => FLAGS.find(([k]) => k === x.t.flag)?.[1] || x.t.flag }, { label: 'الحالة', tr: true, value: (x) => STATUS[x.r.status] || x.r.status }
];
let rowSeq = 0;
const row = (name = '', code?: string, unit = ''): Row => ({ key: ++rowSeq, name, code, value: '', unit, range: '', flag: 'normal' });
const itemsOf = (t: CatalogTest) => t.items.map((i) => row(i.name, `T${t.id}`, i.unit || ''));

async function printLabel(sampleId: number) {
  const l = await api<{ patientName: string; mrn?: string; sampleType: string; barcode: string; tests: string[] }>(`/lab/samples/${sampleId}/label`);
  print('openPrintWindow', 'ملصق عينة', `<style>@page{size:50mm 30mm;margin:1mm} body{padding:0} .sheet{max-width:48mm} .lbl{font-size:8pt;line-height:1.25;text-align:center} .lbl svg{width:100%;height:11mm}</style>
    <div class="lbl"><strong>${esc(l.patientName)}</strong><br>${esc(l.mrn || '')} · ${esc(l.sampleType)}<br>
    ${g().Code128.svg(l.barcode, { module: 2, height: 40 })}<br>${esc(l.barcode)}<br>${esc(l.tests.join('، '))}</div>`, { slip: true });
}
async function shareResult(r: Result) {
  const link = await api<{ path: string; expiresAt: string }>(`/lab/results/${r.id}/link`, { days: 30 });
  const url = `${location.origin}${link.path}`;
  const qr = g().qrcode(0, 'M'); qr.addData(url); qr.make();
  try { await navigator.clipboard.writeText(url); toast.success('تم نسخ رابط النتيجة — صالح 30 يوماً'); } catch { toast.info('تم إنشاء الرابط'); }
  print('openPrintWindow', 'رابط النتيجة', `<div class="center"><h2>نتيجتك جاهزة</h2><p>امسح الرمز لعرض النتيجة المعتمدة</p>
    <div style="width:52mm;margin:8px auto">${qr.createSvgTag({ cellSize: 4, margin: 1, scalable: true })}</div>
    <p style="word-break:break-all;font-size:0.7rem;direction:ltr">${esc(url)}</p>
    <p class="muted">صالح حتى ${esc(new Date(link.expiresAt).toLocaleDateString('ar-EG-u-nu-latn'))}</p></div>`, { slip: true });
}
async function printReport(path: string) {
  const report = await api<{ pendingOrderIds?: number[] }>(path);
  print('printLabReport', report, null);
  if (report.pendingOrderIds?.length) toast.warning(`لم تُطبع طلبات غير معتمدة: ${report.pendingOrderIds.map((i) => `#${i}`).join('، ')}`);
}

function ResultCard({ r, title, canWork, onChanged, onCorrect, showWho }: { r: Result; title?: string; canWork: boolean; onChanged(): Promise<unknown>; onCorrect(r: Result): void; showWho?: boolean }) {
  const { busy, run } = useAction();
  const meta = [dt(r.enteredAt), `نسخة ${r.version}`, r.barcode, r.correctionReason && `سبب التعديل: ${r.correctionReason}`].filter(Boolean).join(' · ');
  const who = [r.receivedBy && `استلم: ${r.receivedBy}`, r.enteredBy && `أدخل: ${r.enteredBy}`, r.verifiedBy && `اعتمد: ${r.verifiedBy}`].filter(Boolean).join(' · ');
  const act = (fn: () => Promise<unknown>) => () => void run(fn);
  return (
    <div className="hist-row">
      <div>{title && <strong>{`${title} `}</strong>}<span className={`badge badge-${r.status}`}>{STATUS[r.status] || r.status}</span>{r.critical && <span className="critical"> حرجة</span>}</div>
      <div className="muted">{meta}</div>
      {showWho && who && <div className="muted">{who}</div>}
      <table>
        <tbody>{r.tests.map((t, i) => {
          const mark = t.flag === 'high' ? ' ↑' : t.flag === 'low' ? ' ↓' : '';
          return (
            <tr key={i}>
              <td><button className="link-btn" type="button" title="مقارنة بالنتائج السابقة" onClick={act(() => g().LabDialogs.trend(r.patientId, t.name))}><bdi translate="no">{t.name}</bdi></button></td>
              <td className={t.flag === 'critical' ? 'critical' : mark ? 'out-of-range' : ''}><bdi>{t.value}</bdi>{mark}</td>
              <td><bdi>{t.unit || '—'}</bdi></td><td><bdi>{t.referenceRange || '—'}</bdi></td>
            </tr>
          );
        })}</tbody>
      </table>
      <div className="actions">
        {canWork && r.status === 'final' && <button className="btn btn-sm" type="button" disabled={busy} onClick={act(async () => { await api(`/lab/results/${r.id}/verify`, {}); toast.success('تم اعتماد النتيجة'); await onChanged(); })}>اعتماد</button>}
        {canWork && r.status !== 'corrected' && <button className="btn btn-sm" type="button" onClick={() => onCorrect(r)}>تعديل</button>}
        {r.status === 'verified' && <>
          <button className="btn btn-sm" type="button" disabled={busy} onClick={act(() => printReport(`/lab/results/${r.id}/report`))}>طباعة</button>
          {r.visitId && <button className="btn btn-sm" type="button" disabled={busy} onClick={act(() => printReport(`/lab/visits/${r.visitId}/report`))}>طباعة تحاليل الزيارة</button>}
          <button className="btn btn-sm" type="button" disabled={busy} onClick={act(() => shareResult(r))}>رابط / QR</button>
        </>}
        {showWho && r.status !== 'verified' && <span className="muted">غير معتمدة — الطباعة معطلة حتى الاعتماد</span>}
        <button className="btn btn-sm" type="button" onClick={act(() => g().LabDialogs.timeline(r.id))}>السجل</button>
      </div>
    </div>
  );
}

function Entry({ active, sample, catalog, panels, canWork, onSaved, onReload }: {
  active: Active; sample: Sample | null; catalog: CatalogTest[]; panels: LabPanel[]; canWork: boolean; onSaved(patientId: number): Promise<unknown>; onReload(): Promise<unknown>;
}) {
  const { order, correcting } = active;
  const catalogFor = (item?: { serviceId?: number }) => catalog.find((t) => t.serviceId && t.serviceId === item?.serviceId);
  const [rows, setRows] = useState<Row[]>(() => {
    if (correcting) return correcting.tests.map((t) => ({ ...row(t.name, t.code || undefined, t.unit || ''), value: t.value, range: t.code ? '' : t.referenceRange || '', flag: t.flag }));
    const out: Row[] = [];
    for (const item of order.items || []) { const t = catalogFor(item); if (t) out.push(...itemsOf(t)); else if (item.name) out.push(row(item.name)); }
    return out.length ? out : [row()];
  });
  const [reason, setReason] = useState('');
  const { busy, run } = useAction();
  const status = correcting ? 'completed' : order.status;
  const filled = (rs: Row[]) => rs.filter((r) => r.name.trim() && r.value.trim());
  const toTest = (r: Row): Test => ({ code: r.code || null, name: r.name.trim(), value: r.value.trim(), unit: r.unit.trim() || null, referenceRange: r.range.trim() || null, flag: r.code && !r.manual ? 'normal' : r.flag });
  const set = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addItems = (items: Row[]) => setRows((rs) => [...rs.filter((r) => r.value), ...items]);

  const preview = () => void run(async () => {
    const f = filled(rows);
    if (!f.some((r) => r.code)) return;
    const res = await api<Array<{ code?: string; flag: string; referenceRange?: string }>>('/lab/results/preview', { orderId: order.id, tests: f.map(toTest) });
    const byKey = new Map(f.map((r, i) => [r.key, res[i]]));
    setRows((rs) => rs.map((r) => { const p = byKey.get(r.key); return p?.code && !r.manual ? { ...r, flag: p.flag, placeholder: p.referenceRange || '' } : r; }));
  });
  const receive = () => void run(async () => {
    const sampleType = (order.items || []).map(catalogFor).find(Boolean)?.sampleType || 'blood';
    const s = await api<Sample>('/lab/samples', { orderId: order.id, sampleType });
    toast.success(`تم استلام العينة ${s.barcode}`);
    await onReload();
    await printLabel(s.id);
  });
  const reject = (s: Sample) => void run(() => formDialog({
    title: 'رفض العينة', saveLabel: 'رفض العينة', fields: [{ name: 'reason', label: 'سبب الرفض (متجلطة، كمية غير كافية…)', required: true, maxLength: 300 }],
    onSave: async (v) => { await api(`/lab/samples/${s.id}/reject`, { reason: v.reason }); toast.success('تم رفض العينة، اسحب عينة جديدة على نفس الطلب بدون رسوم'); await onReload(); }
  }));
  const [picking, setPicking] = useState(false);
  const addTests = async (serviceIds: number[]) => {
    const res = await api<{ invoice: { invoiceNumber: string } }>(`/lab/orders/${order.id}/add-tests`, { items: serviceIds.map((serviceId) => ({ serviceId, quantity: 1 })) });
    setPicking(false);
    toast.success(`أُرسلت الفاتورة ${res.invoice.invoiceNumber} للخزنة`);
    await onReload();
  };
  // Reception sent this request before payment: the lab sends its invoice to the treasury when the service is done
  const [held, setHeld] = useState(order.heldInvoiceNumber || null);
  const sendToCashier = () => void run(async () => {
    const res = await api<{ invoiceNumber: string }>(`/orders/${order.id}/send-to-cashier`, {});
    setHeld(null);
    toast.success(`أُرسلت الفاتورة ${res.invoiceNumber} للخزنة`);
    await onReload();
  });
  const requestCancel = () => void run(() => formDialog({
    title: 'طلب إلغاء واسترداد', saveLabel: 'إرسال للخزنة', fields: [reasonField()],
    onSave: async ({ reason: r }) => { await api(`/lab/orders/${order.id}/cancel-request`, { reason: r }); toast.success('أُرسل طلب الإلغاء للخزنة، ويبقى الطلب حتى تعتمده'); }
  }));
  const save = () => void run(async () => {
    const tests = filled(rows).map(toTest);
    if (!tests.length) throw new Error('أدخل نتيجة واحدة على الأقل');
    let message = 'تم حفظ النتيجة، وهي بانتظار الاعتماد';
    if (correcting) {
      if (!reason.trim()) throw new Error('اكتب سبب التعديل');
      await api(`/lab/results/${correcting.id}/correct`, { reason: reason.trim(), tests });
      message = 'تم حفظ نسخة معدّلة، وهي بانتظار الاعتماد';
    } else {
      if (!sample) throw new Error('استلم العينة أولاً');
      const saved = await api<{ consumableShortages?: Array<{ name: string }> }>('/lab/results', { orderId: order.id, tests });
      if (held) message += ` — لا تنسَ «إنهاء الإجراء وإرسال للخزنة» للفاتورة ${held}`;
      const short = (saved.consumableShortages || []).map((s) => s.name).join('، ');
      if (short) message += ` — رصيد غير كافٍ: ${short}`;
    }
    toast.success(message);
    await onSaved(order.patientId);
  });

  return (
    <section className="panel" id="lab-active">
      <div className="panel-title">
        <span>{[order.patientName, correcting ? `طلب #${order.id}` : order.visitNumber].filter(Boolean).join(' · ')}</span>
        <span className={`badge badge-${status}`}>{status === 'completed' ? 'تعديل' : orderBadge(order)}</span>
      </div>
      {!correcting && <div className="muted order-items">{(order.items || []).map((i) => i.name).filter(Boolean).join('، ')}</div>}
      {!correcting && (sample ? (
        <div className="sample">
          <div className="muted">{`العينة: ${sample.barcode} · ${sample.sampleType} · ${dt(sample.receivedAt)}`}</div>
          <div className="actions">
            <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void run(() => printLabel(sample.id))}>طباعة ملصق الأنبوبة</button>
            <button className="btn btn-sm" type="button" disabled={busy || !canWork} onClick={() => reject(sample)}>رفض العينة</button>
          </div>
        </div>
      ) : <button className="btn" type="button" disabled={busy || !canWork} onClick={receive}>سحب العينة وطباعة الملصق</button>)}
      {!correcting && (
        <div className="actions">
          <button className="btn btn-sm" type="button" disabled={busy} onClick={() => setPicking(true)}>إضافة تحليل (مطالبة جديدة للخزنة)</button>
          {order.status === 'paid' && canWork && <button className="btn btn-sm" type="button" onClick={requestCancel}>طلب إلغاء واسترداد</button>}
        </div>
      )}
      <div className="panel-title sub">{correcting ? 'تعديل النتيجة' : 'إدخال النتيجة'}</div>
      {correcting && <div className="field"><label htmlFor="lab-reason">سبب التعديل</label><input id="lab-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div>}
      <div className="test-rows">
        {rows.map((r) => {
          const id = (k: string) => `t${r.key}-${k}`;
          return (
            <div key={r.key} className={`test-row flag-${r.flag}`}>
              <div><label htmlFor={id('n')}>الفحص</label><input id={id('n')} value={r.name} onChange={(e) => set(r.key, { name: e.target.value })} /></div>
              <div className="value"><label htmlFor={id('v')}>النتيجة</label><input id={id('v')} value={r.value} onChange={(e) => set(r.key, { value: e.target.value })} onBlur={preview} /></div>
              <div><label htmlFor={id('u')}>الوحدة</label><input id={id('u')} value={r.unit} onChange={(e) => set(r.key, { unit: e.target.value })} /></div>
              <div><label htmlFor={id('r')}>المعدل</label><input id={id('r')} value={r.range} placeholder={r.placeholder} onChange={(e) => set(r.key, { range: e.target.value })} /></div>
              <div><label htmlFor={id('f')}>التنبيه</label><select id={id('f')} value={r.flag} data-no-search onChange={(e) => set(r.key, { flag: e.target.value, manual: true })}>{FLAGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
              <button className="btn btn-sm remove" type="button" aria-label="حذف الفحص" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>×</button>
            </div>
          );
        })}
      </div>
      <div className="actions">
        <select aria-label="تحليل من الدليل" value="" onChange={(e) => { const t = catalog.find((x) => String(x.id) === e.target.value); if (t) addItems(itemsOf(t)); }}>
          <option value="">إضافة من دليل التحاليل…</option>{catalog.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <select aria-label="باقة تحاليل" value="" onChange={(e) => { const p = panels.find((x) => String(x.id) === e.target.value); if (p) addItems(p.tests.flatMap(itemsOf)); }}>
          <option value="">إضافة باقة…</option>{panels.map((p) => <option key={p.id} value={p.id}>{`${p.name} (${p.tests.length})`}</option>)}
        </select>
      </div>
      <div className="actions">
        <button className="btn" type="button" disabled={!canWork} onClick={() => setRows((rs) => [...rs, row()])}>إضافة فحص</button>
        <button className="btn btn-primary" type="button" disabled={busy || !canWork || (!correcting && !sample)} onClick={save}>حفظ النتيجة</button>
        {!correcting && held && canWork && (
          <button className="btn btn-primary" type="button" disabled={busy || !sample} onClick={sendToCashier} title={sample ? `الفاتورة ${held} تنتظر إنهاء الإجراء` : 'اسحب العينة أولاً'}>إنهاء الإجراء وإرسال للخزنة</button>
        )}
      </div>
      {!correcting && held && <p className="muted held-note">{`الفاتورة ${held} لم تُرسل للخزنة بعد. بعد سحب العينة اضغط «إنهاء الإجراء وإرسال للخزنة»، ويبقى إدخال النتيجة متاحاً بعدها ولو في يوم آخر.`}</p>}
      <AddTestsSheet open={picking} panels={panels} onClose={() => setPicking(false)} onSend={addTests} />
    </section>
  );
}

export function Screen() {
  const canWork = hasRole('lab_tech', 'general_manager');
  const work = useLoad(async () => {
    const [orders, samples] = await Promise.all([api<Order[]>('/orders/worklist/lab?status=paid,in_progress'), api<Sample[]>('/lab/samples/pending')]);
    return { orders, samples };
  });
  const side = useLoad(async () => {
    const [critical, awaiting, overdue, verify, reagents] = await Promise.all([
      api<Array<{ resultId: number; patientName: string; mrn?: string; items: Array<{ name: string; value: string }> }>>('/lab/critical/pending').catch(() => []),
      api<Array<{ patientName: string; mrn?: string; tests?: string; invoiceNumber: string; parentInvoiceId?: number; status: string }>>('/lab/awaiting-payment').catch(() => []),
      api<Array<{ orderId: number; patientName: string; barcode: string; lateMinutes: number; tatMinutes: number }>>('/lab/overdue').catch(() => []),
      canWork ? api<Result[]>('/lab/results?status=final&limit=50') : Promise.resolve([]),
      canWork ? api<Array<{ name: string; low?: boolean; quantity?: number; unit?: string; expiry?: string }>>('/lab/consumable-alerts').catch(() => []) : Promise.resolve([])
    ]);
    return { critical, awaiting, overdue, verify, reagents };
  });
  const defs = useLoad(async () => (canWork ? { catalog: await api<CatalogTest[]>('/lab/catalog'), panels: await api<LabPanel[]>('/lab/panels') } : { catalog: [], panels: [] }));
  const [active, setActive] = useState<Active | null>(null);
  const [activeKey, setActiveKey] = useState(0);
  const [patientId, setPatientId] = useState<number | null>(null);
  const [hist, setHist] = useState({ patient: '', barcode: '', from: '', to: '' });
  const [histList, setHistList] = useState<Result[] | null>(null);
  const patientResults = useLoad(() => (patientId ? api<Result[]>(`/patients/${patientId}/lab-results?limit=10`) : Promise.resolve(null)), String(patientId));
  const { busy, run } = useAction();
  const listRef = useRef<HTMLDivElement>(null);
  const orders = work.data?.orders || [];
  const samples = work.data?.samples || [];
  const catalog = defs.data?.catalog || [];
  const panels = defs.data?.panels || [];
  useListNav(listRef, `${orders.length}-${active?.order.id}`);
  const reloadAll = async () => { await Promise.all([work.reload(), side.reload(), patientResults.reload()]); };
  useLive(['lab', 'billing', 'orders'], () => { void work.reload(); void side.reload(); });
  useEffect(() => { const id = setInterval(() => { if (!document.hidden) { void work.reload(); void side.reload(); } }, 15000); return () => clearInterval(id); }, [work.reload, side.reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (order: Order, correcting?: Result) => { setActive({ order, correcting }); setActiveKey((k) => k + 1); setPatientId(order.patientId); if (correcting) setTimeout(() => document.getElementById('lab-active')?.scrollIntoView({ block: 'start' })); };
  const correct = (r: Result) => open({ id: r.orderId, patientId: r.patientId, patientName: r.patientName || active?.order.patientName, status: 'completed' }, r);
  const searchHistory = () => void run(async () => {
    const q = new URLSearchParams(Object.entries(hist).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]));
    setHistList(await api<Result[]>(`/lab/results?${q}`));
  });
  const ack = (c: { resultId: number; patientName: string; items: Array<{ name: string; value: string }> }) => void run(() => formDialog({
    title: 'تسجيل استلام بلاغ نتيجة حرجة', saveLabel: 'تسجيل', message: `${c.patientName}: ${c.items.map((i) => `${i.name} ${i.value}`).join('، ')}`,
    fields: [{ name: 'notifiedName', label: 'اسم من استلم البلاغ (الطبيب/التمريض)', required: true, maxLength: 150 }, { name: 'note', label: 'ملاحظة', maxLength: 500 }],
    onSave: async (v) => { await api(`/lab/critical/${c.resultId}/ack`, { notifiedName: v.notifiedName, note: v.note || undefined }); toast.success('تم تسجيل استلام البلاغ'); await side.reload(); }
  }));
  const s = side.data;

  return (
    <>
      {!!s?.critical.length && (
        <div className="crit-box" role="alert">
          <div className="crit-title">{`نتائج حرجة بانتظار تسجيل البلاغ (${s.critical.length})`}</div>
          {s.critical.map((c) => (
            <div className="crit-row" key={c.resultId}>
              <span>{`${c.patientName} · ${c.mrn || ''} — ${c.items.map((i) => `${i.name} ${i.value}`).join('، ')}`}</span>
              <button className="btn btn-sm" type="button" disabled={!canWork || busy} onClick={() => ack(c)}>تسجيل استلام البلاغ</button>
            </div>
          ))}
        </div>
      )}
      <div className="page-header page-header-row">
        <h1 className="page-title">المعمل</h1>
        <div className="actions">
          <button className="btn" type="button" disabled={!canWork} onClick={() => void run(() => g().LabDialogs.testEditor({ tests: catalog, onSaved: async () => { await defs.reload(); toast.success('تم حفظ التحليل'); } }))}>دليل التحاليل</button>
          <button className="btn" type="button" disabled={!canWork} onClick={() => g().LabDialogs.panelEditor({ tests: catalog, panels, onSaved: async () => { await defs.reload(); toast.success('تم حفظ الباقة'); } })}>الباقات</button>
        </div>
      </div>
      {work.error && <p className="message error" role="alert">{work.error.message}</p>}
      <div className="ld lab-grid">
        <div>
          <section className="panel">
            <div className="panel-title"><span>طلبات المعمل</span>
              <ExportButtons title="طلبات المعمل" rows={orders} columns={[
                { label: 'المريض', value: (o) => o.patientName }, { label: 'الرقم الطبي', value: (o) => o.mrn }, { label: 'الزيارة', value: (o) => o.visitNumber },
                { label: 'التحاليل', value: (o) => (o.items || []).map((i) => i.name).filter(Boolean).join('، ') }, { label: 'الحالة', tr: true, value: orderBadge }
              ]} /><button className="btn btn-sm" type="button" onClick={() => void reloadAll()}>تحديث</button></div>
            <div ref={listRef}>
              {!work.data ? <div className="muted">جارٍ التحميل…</div> : !orders.length ? <div className="muted">لا توجد طلبات مدفوعة — بعد تحصيل فاتورة تحاليل من الخزنة تظهر هنا بانتظار المعمل</div> : orders.map((o) => (
                <div key={o.id} className={`order-row ld-row stack${active?.order.id === o.id && !active.correcting ? ' active' : ''}`} onClick={() => open(o)}>
                  <div className="name">{`${o.patientName || ''} · ${o.mrn || ''}`}</div>
                  <div className="meta"><bdi translate="no">{(o.items || []).map((i) => i.name).filter(Boolean).join('، ') || 'تحليل'}</bdi>{` · ${o.visitNumber || ''}`}</div>
                  <span className={`badge badge-${o.status}`}>{orderBadge(o)}</span>
                </div>
              ))}
            </div>
          </section>
          <section className="panel">
            <div className="panel-title"><span>بانتظار السداد من الخزنة</span><span className="badge badge-in_progress">{s?.awaiting.length ?? 0}</span>
              <ExportButtons title="تحاليل بانتظار السداد من الخزنة" rows={s?.awaiting} columns={[
                { label: 'المريض', value: (i) => i.patientName }, { label: 'الرقم الطبي', value: (i) => i.mrn }, { label: 'التحاليل', value: (i) => i.tests },
                { label: 'الفاتورة', value: (i) => `${i.invoiceNumber}${i.parentInvoiceId ? ' (إضافة)' : ''}` }, { label: 'الحالة', tr: true, value: (i) => INV_STATUS[i.status] || i.status }
              ]} /></div>
            {!s ? <div className="muted">—</div> : !s.awaiting.length ? <div className="muted">لا توجد فواتير معلقة</div> : s.awaiting.map((i) => (
              <div className="order-row static" key={i.invoiceNumber}>
                <div className="name">{`${i.patientName} · ${i.mrn || ''}`}</div>
                <div className="meta">{`${i.tests || ''} · ${i.invoiceNumber}${i.parentInvoiceId ? ' (إضافة)' : ''}`}</div>
                <span className="badge badge-in_progress">{`غير مدفوع — ${INV_STATUS[i.status] || i.status}`}</span>
              </div>
            ))}
          </section>
          {!!s?.overdue.length && (
            <section className="panel">
              <div className="panel-title"><span>متأخرة عن زمن التسليم</span><span className="badge badge-rejected">{s.overdue.length}</span>
                <ExportButtons title="تحاليل متأخرة عن زمن التسليم" rows={s.overdue} columns={[
                  { label: 'المريض', value: (o) => o.patientName }, { label: 'الباركود', value: (o) => o.barcode },
                  { label: 'التأخير (دقيقة)', type: 'number', value: (o) => o.lateMinutes }, { label: 'زمن التسليم (دقيقة)', type: 'number', value: (o) => o.tatMinutes }
                ]} /></div>
              {s.overdue.map((o) => { const order = orders.find((x) => x.id === o.orderId); return (
                <div className={`order-row${order ? '' : ' static'}`} key={o.barcode} onClick={order ? () => open(order) : undefined}>
                  <div className="name">{o.patientName}</div>
                  <div className="meta critical">{`${o.barcode} · متأخر ${fmtMins(o.lateMinutes)} (المدة ${fmtMins(o.tatMinutes)})`}</div>
                </div>
              ); })}
            </section>
          )}
          <section className="panel">
            <div className="panel-title"><span>عينات بانتظار النتيجة</span>
              <ExportButtons title="عينات بانتظار النتيجة" rows={samples} columns={[
                { label: 'المريض', value: (x) => x.patientName || `#${x.patientId}` }, { label: 'الباركود', value: (x) => x.barcode },
                { label: 'نوع العينة', value: (x) => x.sampleType }, { label: 'وقت الاستلام', value: (x) => (x.receivedAt ? dt(x.receivedAt) : '') }
              ]} /></div>
            {!work.data ? <div className="muted">—</div> : !samples.length ? <div className="muted">لا توجد عينات معلقة</div> : samples.map((x) => (
              <div className="order-row static" key={x.id}><div className="name">{x.patientName || `مريض #${x.patientId}`}</div><div className="meta">{`${x.barcode} · ${x.sampleType}`}</div></div>
            ))}
          </section>
          {!!s?.reagents.length && (
            <section className="panel">
              <div className="panel-title"><span>كواشف تحتاج متابعة</span>
                <ExportButtons title="كواشف تحتاج متابعة" rows={s.reagents} columns={[
                  { label: 'الصنف', value: (i) => i.name }, { label: 'الرصيد', type: 'number', value: (i) => i.quantity }, { label: 'الوحدة', value: (i) => i.unit },
                  { label: 'الصلاحية', value: (i) => i.expiry }, { label: 'منخفض', tr: true, value: (i) => (i.low ? 'نعم' : '') }
                ]} /></div>
              {s.reagents.map((i) => <div className="order-row static" key={i.name}><div className="name">{i.name}</div><div className="meta critical">{[i.low && `الرصيد ${i.quantity} ${i.unit || ''}`, i.expiry && `الصلاحية ${i.expiry}`].filter(Boolean).join(' · ')}</div></div>)}
            </section>
          )}
        </div>

        <div>
          {active && <Entry key={activeKey} active={active} sample={active.correcting ? null : samples.find((x) => x.orderId === active.order.id) || null} catalog={catalog} panels={panels} canWork={canWork}
            onReload={reloadAll} onSaved={async (pid) => { setActive(null); setPatientId(pid); await reloadAll(); }} />}
          {!!s?.verify.length && (
            <section className="panel">
              <div className="panel-title"><span>بانتظار الاعتماد</span><span className="badge badge-final">{s.verify.length}</span>
                <ExportButtons title="نتائج بانتظار الاعتماد" rows={resultLines(s.verify)} columns={RESULT_COLS} /></div>
              {s.verify.map((r) => <ResultCard key={r.id} r={r} title={`${r.patientName} · ${r.mrn || ''}`} canWork={canWork} onChanged={reloadAll} onCorrect={correct} />)}
            </section>
          )}
          {patientResults.data && (
            <section className="panel">
              <div className="panel-title"><span>نتائج المريض</span>
                <ExportButtons title="نتائج المريض" rows={resultLines(patientResults.data)} columns={RESULT_COLS} /></div>
              {!patientResults.data.length ? <div className="muted">لا توجد نتائج سابقة</div> : patientResults.data.map((r) => <ResultCard key={r.id} r={r} canWork={canWork} onChanged={reloadAll} onCorrect={correct} />)}
            </section>
          )}
          <section className="panel">
            <div className="panel-title"><span>سجل النتائج</span>
              {!!histList?.length && <ExportButtons title="سجل النتائج" meta={[['المريض', hist.patient], ['الباركود', hist.barcode], ['من', hist.from], ['إلى', hist.to]]} rows={resultLines(histList)} columns={RESULT_COLS} />}</div>
            <form className="hist-filters" onSubmit={(e) => { e.preventDefault(); searchHistory(); }}>
              <input aria-label="المريض" placeholder="اسم المريض أو رقم الملف" value={hist.patient} onChange={(e) => setHist({ ...hist, patient: e.target.value })} />
              <input aria-label="الباركود" placeholder="الباركود" value={hist.barcode} onChange={(e) => setHist({ ...hist, barcode: e.target.value })} />
              <input aria-label="من تاريخ" type="date" value={hist.from} onChange={(e) => setHist({ ...hist, from: e.target.value })} />
              <input aria-label="إلى تاريخ" type="date" value={hist.to} onChange={(e) => setHist({ ...hist, to: e.target.value })} />
              <button className="btn btn-sm" type="submit" disabled={busy}>بحث</button>
            </form>
            {histList && (!histList.length ? <div className="muted">لا توجد نتائج مطابقة</div>
              : histList.map((r) => <ResultCard key={r.id} r={r} title={`${r.patientName} · ${r.mrn || ''}`} canWork={canWork} onChanged={async () => { await reloadAll(); searchHistory(); }} onCorrect={correct} showWho />))}
          </section>
        </div>
      </div>
    </>
  );
}
