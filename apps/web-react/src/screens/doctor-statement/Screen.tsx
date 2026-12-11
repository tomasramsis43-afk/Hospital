import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ask, confirmDialog, hasRole, newKey, reasonField, toast, type ExportSpec } from '../../lib/legacy';
import { runExport } from '../../components/ExportButtons';
import { useAction, useLoad } from '../../lib/hooks';
import { Segmented } from '../../components/Segmented';

type Doc = { id: number; name: string; jobTitle?: string; balance: string; pending: string };
type Move = { id: number; kind: string; lineId?: number | null; date: string; description: string; invoiceNumber?: string; patientName?: string; baseAmount?: string | null; shareType?: string; shareValue?: string; credit: string; debit: string; balance: string; canCancel?: boolean };
type BoxRow = Omit<Move, 'balance'> & { canRestore?: boolean };
type Pend = { date: string; description: string; invoiceNumber: string; patientName: string; shareAmount: string; releasedAmount: string; pendingAmount: string };
type Statement = { doctor: { id: number; name: string }; summary: Record<'opening' | 'due' | 'paid' | 'otherDebits' | 'closing' | 'pending', string>; movements: Move[]; removed: BoxRow[]; notProvided: BoxRow[]; pending: Pend[] };
type ShareSvc = { serviceId: number; nameAr: string; price: number; serviceShareType?: string; serviceShareValue?: string; shareType?: string; shareValue?: string | number | null };
type Shares = { doctor: { defaultSharePercent?: number | null }; services: ShareSvc[] };
type Provider = { name: string; due: string; paid: string; remaining: string };
type CostItem = { itemId: number; invoiceNumber: string; patientName: string; description: string; needsProvider?: boolean; providerId?: number; providerName?: string; cost?: string | null; doctorWaived?: boolean; doctorName?: string; doctorShare?: string | null; options: Array<{ providerId: number; name: string; cost: string }> };
type Tab = 'stmt' | 'shares' | 'all' | 'cost';

const money = (v: unknown) => Number(v || 0).toFixed(2);
const day = (d?: string) => (d ? String(d).slice(0, 10) : '');
const shareText = (t?: string, v?: unknown) => (t === 'percent' ? `${Number(v)}%` : t === 'fixed' ? `${money(v)} ج` : '');
/** Signed amount of a box row: the operation (+) and what took it off the statement (-). */
const signed = (r: { credit: string; debit: string }) => Number(r.credit) - Number(r.debit);

/** A box under the statement: operations that left it, each shown with its opposite so they add up to zero. */
function Box({ title, hint, rows, empty, action }: { title: string; hint: string; rows: BoxRow[]; empty: string; action?: (r: BoxRow) => ReactNode }) {
  const total = rows.reduce((t, r) => t + Math.max(0, signed(r)), 0);
  return (
    <section className="box" aria-label={title}>
      <h3>{title} <span className="box-count">{rows.filter((r) => signed(r) > 0).length}</span></h3>
      <p className="muted">{hint}</p>
      <div className="wrap"><table data-no-search data-export-title={title}>
        <thead><tr><th>التاريخ</th><th>البيان</th><th>الفاتورة</th><th>المريض</th><th>بالموجب</th><th>بالسالب</th>{action && <th><span className="sr-only">إجراء</span></th>}</tr></thead>
        <tbody>{rows.length ? rows.map((r) => (
          <tr key={r.id}>
            <td className="num">{day(r.date)}</td><td>{r.description}</td><td className="num">{r.invoiceNumber || ''}</td><td>{r.patientName || ''}</td>
            <td className="num cr">{signed(r) > 0 ? money(signed(r)) : ''}</td><td className="num db">{signed(r) < 0 ? `-${money(-signed(r))}` : ''}</td>
            {action && <td className="noprint">{action(r)}</td>}
          </tr>
        )) : <tr><td colSpan={action ? 7 : 6} className="muted">{empty}</td></tr>}</tbody>
        {rows.length > 0 && <tfoot><tr><th colSpan={4}>الإجمالي</th><th className="num">{money(total)}</th><th className="num">{`-${money(total)}`}</th>{action && <th />}</tr></tfoot>}
      </table></div>
    </section>
  );
}

function StatementTab({ docs, doctorId, setDoctorId }: { docs: Doc[]; doctorId: string; setDoctorId(v: string): void }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [range, setRange] = useState('|');
  const st = useLoad(() => {
    if (!doctorId) return Promise.resolve(null);
    const [f, t] = range.split('|');
    const q = new URLSearchParams(); if (f) q.set('from', f); if (t) q.set('to', t);
    return api<Statement>(`/doctor-statement/doctors/${doctorId}?${q}`);
  }, `${doctorId}|${range}`);
  const { busy, run } = useAction();
  const s = st.data;
  // Only the finance director cancels a doctor's share (the server checks it as well)
  const canCancelShare = hasRole('financial_director', 'super_admin');
  const cancelShare = (r: Move) => run(async () => {
    const ok = await confirmDialog('خدمة لم تُقدَّم للمريض',
      `إلغاء نسبة الطبيب (${money(r.credit)}) عن «${r.description}». تُحذف من كشف الحساب وتنتقل إلى صندوق «خدمات لم تُقدَّم للمريض» ويعود المبلغ لإيرادات المستشفى.`,
      'إلغاء النسبة');
    if (!ok) return;
    await api(`/doctor-statement/entries/${r.id}/cancel-share`, {}, { idempotencyKey: newKey() });
    toast.success('أُلغيت النسبة ونُقلت إلى خدمات لم تُقدَّم');
    await st.reload();
  });
  const restoreShare = (r: BoxRow) => run(async () => {
    const ok = await confirmDialog('تراجع عن إلغاء النسبة', `تعود نسبة الطبيب عن «${r.description}» إلى كشف الحساب.`, 'تراجع');
    if (!ok) return;
    await api(`/doctor-statement/lines/${r.lineId}/restore-share`, {}, { idempotencyKey: newKey() });
    toast.success('عادت النسبة إلى كشف الحساب');
    await st.reload();
  });

  const spec = (): ExportSpec | null => (!s ? null : {
    title: `كشف حساب ${s.doctor.name}`, filename: `doctor-statement-${s.doctor.id}${range !== '|' ? `-${range.replace('|', '-')}` : ''}`,
    meta: [['من', range.split('|')[0]], ['إلى', range.split('|')[1]], ['رصيد أول المدة', money(s.summary.opening)], ['إجمالي المستحق', money(s.summary.due)],
      ['المدفوع', money(s.summary.paid)], ['خصومات', money(s.summary.otherDebits)], ['الرصيد الحالي', money(s.summary.closing)], ['معلّق', money(s.summary.pending)]],
    columns: [{ label: 'التاريخ' }, { label: 'البيان' }, { label: 'الفاتورة' }, { label: 'المريض' }, { label: 'المبلغ الأصلي', type: 'money' }, { label: 'نسبة / قيمة' },
      { label: 'مستحق', type: 'money', total: true }, { label: 'مدفوع / مخصوم', type: 'money', total: true }, { label: 'الرصيد', type: 'money' }],
    rows: s.movements.map((r) => [day(r.date), r.description, r.invoiceNumber, r.patientName, r.baseAmount ?? '', shareText(r.shareType, r.shareValue), r.credit, r.debit, r.balance])
  });
  const doExport = (kind: 'pdf' | 'excel') => { const x = spec(); if (x) runExport(kind, x); };
  const post = (path: string, done: string) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body = Object.fromEntries([...new FormData(form)].filter(([, v]) => v !== ''));
    void run(async () => {
      if (!s) return;
      await api(`/doctor-statement/doctors/${s.doctor.id}/${path}`, body, { idempotencyKey: newKey() });
      toast.success(done);
      form.reset();
      await st.reload();
    });
  };

  return (
    <section className="panel">
      <div className="filters noprint">
        <label>الطبيب <select value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>{docs.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>من <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>إلى <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <div className="actions">
          <button className="btn btn-primary" type="button" onClick={() => (range === `${from}|${to}` ? void st.reload() : setRange(`${from}|${to}`))}>عرض</button>
          <button className="btn" type="button" disabled={!s} onClick={() => doExport('excel')}>تصدير Excel</button>
          <button className="btn" type="button" disabled={!s} onClick={() => doExport('pdf')}>طباعة PDF</button>
        </div>
      </div>
      {st.error && <p className="message error" role="alert">{st.error.message}</p>}
      {s && (
        <>
          <h2>{`كشف حساب ${s.doctor.name}`}</h2>
          <div className="metrics">
            {([['رصيد أول المدة', s.summary.opening, ''], ['إجمالي المستحق', s.summary.due, ''], ['المدفوع', s.summary.paid, ''], ['خصومات', s.summary.otherDebits, ''], ['الرصيد الحالي', s.summary.closing, 'bal'], ['معلّق لم يُسدَّد', s.summary.pending, 'pend']] as Array<[string, string, string]>)
              .map(([k, v, c]) => <div className={`metric ${c}`} key={k}><b>{money(v)}</b>{k}</div>)}
          </div>
          <div className="wrap"><table data-no-search data-no-export>
            <thead><tr><th>التاريخ</th><th>البيان</th><th>الفاتورة</th><th>المريض</th><th>المبلغ الأصلي</th><th>نسبة / قيمة</th><th>مستحق</th><th>مدفوع / مخصوم</th><th>الرصيد</th>{canCancelShare && <th className="noprint"><span className="sr-only">إجراء</span></th>}</tr></thead>
            <tbody>{s.movements.length ? s.movements.map((r) => (
              <tr key={r.id}>
                <td className="num">{day(r.date)}</td><td>{r.description}</td><td className="num">{r.invoiceNumber || ''}</td><td>{r.patientName || ''}</td>
                <td className="num">{r.baseAmount != null ? money(r.baseAmount) : ''}</td><td className="num">{shareText(r.shareType, r.shareValue)}</td>
                <td className="num cr">{Number(r.credit) ? money(r.credit) : ''}</td><td className="num db">{Number(r.debit) ? money(r.debit) : ''}</td>
                <td className="num">{money(r.balance)}</td>
                {canCancelShare && <td className="noprint">{r.canCancel && (
                  <button className="btn btn-sm" type="button" disabled={busy} title="المريض دفع ولم يأخذ الخدمة: النسبة تعود للمستشفى"
                    onClick={() => void cancelShare(r)}>إلغاء النسبة</button>
                )}</td>}
              </tr>
            )) : <tr><td colSpan={canCancelShare ? 10 : 9} className="muted">لا حركات في هذه الفترة</td></tr>}</tbody>
          </table></div>

          <Box title="العمليات المحذوفة من كشف الحساب" rows={s.removed} empty="لا توجد عمليات محذوفة في هذه الفترة"
            hint="عمليات استُردت أو أُلغيت: تظهر العملية بالموجب وعكسها بالسالب، ولا تدخل في رصيد الطبيب." />
          <Box title="خدمات لم تُقدَّم للمريض" rows={s.notProvided} empty="لا توجد خدمات ملغاة النسبة في هذه الفترة"
            hint="دفع المريض ثمنها ولم يأخذها: أُلغيت نسبة الطبيب منها وأصبح المبلغ كله إيراداً للمستشفى."
            action={canCancelShare ? (r) => (r.canRestore ? (
              <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void restoreShare(r)}>تراجع</button>
            ) : null) : undefined} />
          <h3>مستحق معلّق (لم يسدده المريض بعد)</h3>
          <div className="wrap"><table data-no-search data-export-title={`مستحق معلّق — ${s.doctor.name}`}>
            <thead><tr><th>التاريخ</th><th>الخدمة</th><th>الفاتورة</th><th>المريض</th><th>حصة الطبيب</th><th>المحرَّر</th><th>المعلّق</th></tr></thead>
            <tbody>{s.pending.length ? s.pending.map((r, i) => (
              <tr key={i}><td className="num">{day(r.date)}</td><td>{r.description}</td><td className="num">{r.invoiceNumber}</td><td>{r.patientName}</td>
                <td className="num">{money(r.shareAmount)}</td><td className="num">{money(r.releasedAmount)}</td><td className="num">{money(r.pendingAmount)}</td></tr>
            )) : <tr><td colSpan={7} className="muted">لا يوجد مستحق معلّق</td></tr>}</tbody>
          </table></div>

          <div className="noprint adjust">
            <h3>الرصيد الافتتاحي</h3>
            <form className="row3" onSubmit={post('opening-balance', 'تم حفظ الرصيد الافتتاحي')}>
              <label>الاتجاه <select name="side"><option value="due_to_doctor">له (مستحق للطبيب)</option><option value="due_from_doctor">عليه (مدين للمستشفى)</option></select></label>
              <label>المبلغ <input type="number" name="amount" min={0} step="0.01" required /></label>
              <label>بتاريخ <input type="date" name="date" /></label>
              <label>البيان * <input type="text" name="note" maxLength={300} required /></label>
              <div className="actions"><button className="btn" type="submit" disabled={busy}>حفظ الرصيد</button></div>
            </form>
            <h3>مكافأة / خصم يدوي</h3>
            <form className="row3" onSubmit={post('adjustments', 'تم التسجيل')}>
              <label>النوع <select name="kind"><option value="bonus">مكافأة</option><option value="deduction">خصم / جزاء</option></select></label>
              <label>المبلغ <input type="number" name="amount" min="0.01" step="0.01" required /></label>
              <label>السبب * <input type="text" name="note" maxLength={300} required /></label>
              <div className="actions"><button className="btn" type="submit" disabled={busy}>تسجيل</button></div>
            </form>
          </div>
        </>
      )}
    </section>
  );
}

function SharesTab({ docs }: { docs: Doc[] }) {
  const [doctorId, setDoctorId] = useState(String(docs[0]?.id ?? ''));
  const data = useLoad(() => (doctorId ? api<Shares>(`/doctor-statement/doctors/${doctorId}/shares`) : Promise.resolve(null)), doctorId);
  const [edits, setEdits] = useState<Record<number, { t: string; v: string }>>({});
  const [def, setDef] = useState('');
  const { busy, run } = useAction();
  const sh = data.data;
  useEffect(() => {
    if (!sh) return;
    void Promise.resolve().then(() => {
      setDef(sh.doctor.defaultSharePercent != null ? String(sh.doctor.defaultSharePercent) : '');
      setEdits(Object.fromEntries(sh.services.map((s) => [s.serviceId, { t: s.shareType || '', v: s.shareValue != null ? String(s.shareValue) : '' }])));
    });
  }, [sh]);
  const save = () => run(async () => {
    const services = Object.entries(edits).map(([id, e]) => ({ serviceId: Number(id), type: e.t, value: e.v })).filter((s) => s.type && s.value !== '');
    await api(`/doctor-statement/doctors/${doctorId}/shares`, { defaultPercent: def, services }, { method: 'PUT', idempotencyKey: newKey() });
    toast.success('تم حفظ النسب. تسري على الفواتير الجديدة.');
    await data.reload();
  });
  const set = (id: number, k: 't' | 'v', val: string) => setEdits((all) => ({ ...all, [id]: { ...(all[id] || { t: '', v: '' }), [k]: val } }));

  return (
    <section className="panel">
      <div className="filters">
        <label>الطبيب <select value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>{docs.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>نسبة افتراضية للطبيب % <input type="number" min={0} max={100} step="0.01" placeholder="بدون" value={def} onChange={(e) => setDef(e.target.value)} /></label>
        <div className="actions"><button className="btn btn-primary" type="button" disabled={busy || !sh} onClick={() => void save()}>حفظ</button></div>
      </div>
      {data.error && <p className="message error" role="alert">{data.error.message}</p>}
      <p className="muted">الأولوية: إعداد الطبيب للخدمة ← نسبته الافتراضية (لا تشمل المعمل والأشعة والصيدلية) ← نصيب الطبيب المسجل على الخدمة نفسها ← نسبة الطبيب العامة من الإعدادات. إن لم يوجد شيء لا يُستحق للطبيب شيء.</p>
      <div className="wrap"><table>
        <thead><tr><th>الخدمة</th><th>السعر</th><th>نصيب الخدمة العام</th><th>النوع</th><th>القيمة</th><th>حصة الطبيب</th></tr></thead>
        <tbody>{(sh?.services || []).map((s) => {
          const e = edits[s.serviceId] || { t: '', v: '' };
          const v = Number(e.v);
          return (
            <tr key={s.serviceId}>
              <td>{s.nameAr}</td><td className="num">{money(s.price)}</td><td>{shareText(s.serviceShareType, s.serviceShareValue) || '—'}</td>
              <td><select aria-label="النوع" value={e.t} onChange={(ev) => set(s.serviceId, 't', ev.target.value)}><option value="">(افتراضي)</option><option value="percent">نسبة %</option><option value="fixed">مبلغ ثابت</option></select></td>
              <td><input aria-label="القيمة" type="number" min={0} step="0.01" value={e.v} onChange={(ev) => set(s.serviceId, 'v', ev.target.value)} /></td>
              <td className="num">{!e.t || !v ? '' : money(e.t === 'percent' ? (s.price * v) / 100 : v)}</td>
            </tr>
          );
        })}</tbody>
      </table></div>
    </section>
  );
}

function AllTab({ open }: { open(id: number): void }) {
  const { data, error } = useLoad(() => api<Doc[]>('/doctor-statement/doctors'));
  return (
    <section className="panel">
      {error && <p className="message error" role="alert">{error.message}</p>}
      <div className="wrap"><table>
        <thead><tr><th>الطبيب</th><th>التخصص</th><th>الرصيد المستحق</th><th>معلّق</th><th /></tr></thead>
        <tbody>{(data || []).map((d) => (
          <tr key={d.id}><td>{d.name}</td><td>{d.jobTitle || ''}</td><td className="num">{money(d.balance)}</td><td className="num">{money(d.pending)}</td>
            <td><button className="btn btn-sm" type="button" onClick={() => open(d.id)}>عرض الكشف</button></td></tr>
        ))}</tbody>
      </table></div>
    </section>
  );
}

function CostTab() {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState(false);
  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const data = useLoad(() => Promise.all([
    api<Provider[]>('/external-costs/providers'),
    api<CostItem[]>(`/external-costs/items?all=1&pending=${pending ? 1 : 0}&q=${encodeURIComponent(query)}`)
  ]), `${pending}|${query}`);
  const { run } = useAction();
  const [providers, items] = data.data || [[], []];

  const edit = (r: CostItem) => run(async () => {
    const vals = await ask({ title: `${r.description} · ${r.invoiceNumber}`, saveLabel: 'حفظ', fields: [
      { name: 'provider', label: 'المورد', type: 'select', value: r.providerId || '', options: [['', 'بدون تغيير'], ...r.options.map((o): [string, string] => [String(o.providerId), `${o.name} · ${money(o.cost)}`])] },
      { name: 'cost', label: 'تكلفة هذا البند (ج.م)', type: 'number', step: '0.01', min: 0, value: r.cost ?? '' },
      { name: 'type', label: 'نصيب الطبيب لهذا البند', type: 'select', value: '', options: [['', 'بدون تغيير'], ['percent', 'نسبة %'], ['fixed', 'مبلغ ثابت']] },
      { name: 'value', label: 'قيمة النصيب', type: 'number', step: '0.01', min: 0, value: '' },
      reasonField('السبب')
    ] });
    if (!vals) return;
    const body: Record<string, unknown> = { reason: vals.reason };
    if (vals.provider) body.providerId = Number(vals.provider);
    if (vals.cost !== '' && Number(vals.cost) !== Number(r.cost)) body.cost = String(vals.cost);
    if (vals.type) { body.shareType = vals.type; body.shareValue = Number(vals.value || 0); }
    await api(`/external-costs/items/${r.itemId}`, body, { method: 'PUT' });
    toast.success('تم تعديل البند');
    await data.reload();
  });

  return (
    <section className="panel">
      <div className="filters noprint">
        <label>بحث <input type="search" placeholder="فاتورة أو مريض أو خدمة" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={pending} onChange={(e) => setPending(e.target.checked)} /> بانتظار تحديد المورد فقط</label>
      </div>
      {data.error && <p className="message error" role="alert">{data.error.message}</p>}
      <h3>موردون</h3>
      <div className="wrap"><table data-no-search>
        <thead><tr><th>المورد</th><th>المستحق</th><th>المدفوع</th><th>المتبقي</th></tr></thead>
        <tbody>{providers.map((p, i) => <tr key={i}><td>{p.name}</td><td className="num">{money(p.due)}</td><td className="num">{money(p.paid)}</td><td className="num">{money(p.remaining)}</td></tr>)}</tbody>
      </table></div>
      <h3>بنود الفواتير</h3>
      <div className="wrap"><table data-no-search>
        <thead><tr><th>الفاتورة</th><th>المريض</th><th>الخدمة</th><th>المورد</th><th>التكلفة</th><th>الطبيب</th><th>نصيبه</th><th /></tr></thead>
        <tbody>{items.map((r) => (
          <tr key={r.itemId}>
            <td className="num">{r.invoiceNumber}</td><td>{r.patientName}</td><td>{r.description}</td>
            <td>{r.needsProvider ? 'بانتظار التحديد' : r.providerName || ''}</td><td className="num">{r.cost != null ? money(r.cost) : ''}</td>
            <td>{r.doctorWaived ? 'متنازل' : r.doctorName || ''}</td><td className="num">{r.doctorShare != null ? money(r.doctorShare) : ''}</td>
            <td className="noprint"><button className="btn btn-sm" type="button" onClick={() => void edit(r)}>تعديل</button></td>
          </tr>
        ))}</tbody>
      </table></div>
    </section>
  );
}

export function Screen() {
  const [tab, setTab] = useState<Tab>('stmt');
  const docs = useLoad(() => api<Doc[]>('/doctor-statement/doctors'));
  const [doctorId, setDoctorId] = useState('');
  const list = docs.data || [];
  const current = doctorId || String(list[0]?.id ?? '');

  return (
    <div className="ds">
      <div className="page-header page-header-row noprint">
        <h1 className="page-title">كشف حساب الطبيب</h1>
        <Segmented label="الأقسام" value={tab} onChange={setTab}
          options={[['stmt', 'كشف الحساب'], ['shares', 'نسب الطبيب لكل خدمة'], ['all', 'مستحقات كل الأطباء'], ['cost', 'تكلفة الموردين']]} />
      </div>
      {docs.error && <p className="message error" role="alert">{docs.error.message}</p>}
      {docs.data && tab === 'stmt' && <StatementTab docs={list} doctorId={current} setDoctorId={setDoctorId} />}
      {docs.data && tab === 'shares' && <SharesTab docs={list} />}
      {tab === 'all' && <AllTab open={(id) => { setDoctorId(String(id)); setTab('stmt'); }} />}
      {tab === 'cost' && <CostTab />}
    </div>
  );
}
