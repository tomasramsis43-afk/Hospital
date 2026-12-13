import { useState } from 'react';
import { can, api, ask, confirmDialog, newKey, print, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { money, type Ctx } from './shared';

type Ot = { locked: boolean; rules: { dayRate: number; nightRate: number; restDayRate: number; nightStart: string; nightEnd: string; monthlyHours: number }; employees: Array<{
  employeeId: number; fullName: string; employeeCode?: string; dayMin: number; nightMin: number; restMin: number; hourly: number | null; amount: number; applied?: { amount: number } | null; missingCheckout: string[]; manualOvertime?: number;
  days: Array<{ date: string; restDay?: boolean; shift?: { name: string; start: string; end: string }; workedMin: number; overtimeMin: number }> }> };
const mins = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
const OT_FIELDS: Array<[string, string, string, Record<string, number | string>]> = [
  ['dayRate', 'معامل النهار', 'number', { step: 0.05, min: 1, max: 5 }], ['nightRate', 'معامل الليل', 'number', { step: 0.05, min: 1, max: 5 }], ['restDayRate', 'معامل يوم الراحة', 'number', { step: 0.05, min: 1, max: 5 }],
  ['nightStart', 'بداية الليل', 'time', {}], ['nightEnd', 'نهاية الليل', 'time', {}], ['monthlyHours', 'ساعات الشهر', 'number', { min: 1, max: 400 }],
  ['defaultDayHours', 'ساعات اليوم بلا جدول', 'number', { step: 0.5, min: 1, max: 24 }], ['minMinutes', 'أقل مدة تُحتسب (دقيقة)', 'number', { min: 0, max: 240 }]
];
const isChanged = (e: Ot['employees'][number]) => !e.applied || Math.abs(e.applied.amount - e.amount) > 0.001;

function Overtime({ year, month, onApplied }: { year: number; month: number; onApplied(): void }) {
  const { busy, run } = useAction();
  const [data, setData] = useState<Ot | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [rules, setRules] = useState<Record<string, string | number | boolean> | null>(null);
  const [showRules, setShowRules] = useState(false);
  const load = async () => {
    if (!year || !month) throw new Error('اختر السنة والشهر أولًا');
    const d = await api<Ot>(`/hr/overtime?year=${year}&month=${month}`);
    setData(d); setPicked(new Set(d.locked ? [] : d.employees.filter((e) => isChanged(e) && (e.amount > 0 || e.applied)).map((e) => e.employeeId)));
  };
  const apply = () => void run(async () => {
    const ids = [...picked];
    const r = await api<{ results: Array<{ amount: number }> }>('/hr/overtime/apply', { year, month, employeeIds: ids });
    toast.success(`اعتُمدت الساعات الإضافية لـ ${ids.length} موظف بإجمالي ${money(r.results.reduce((s, x) => s + x.amount, 0))} ج.م`);
    await load(); onApplied();
  });
  const toggleRules = () => void run(async () => { if (!showRules && !rules) setRules(await api('/hr/overtime/rules')); setShowRules(!showRules); });
  const saveRules = () => void run(async () => {
    const body: Record<string, unknown> = { countEarlyArrival: !!rules!.countEarlyArrival };
    for (const [k, , type] of OT_FIELDS) body[k] = type === 'time' ? rules![k] : Number(rules![k]);
    await api('/hr/overtime/rules', body, { method: 'PUT' });
    toast.success('تم حفظ قواعد الساعات الإضافية');
    if (data) await load();
  });
  const pickable = data?.employees.filter(() => !data.locked) || [];
  return (
    <>
      <h3>الساعات الإضافية من الحضور</h3>
      <p className="muted">تُحسب من البصمة مقارنةً بجدول النوبات: الدقائق بعد نهاية النوبة، ويوم بلا نوبة في شهر له جدول يُحسب يوم راحة. راجعها ثم اعتمدها لتدخل المسير كبند ساعات إضافية.</p>
      <div className="row">
        <button className="btn" type="button" disabled={busy} onClick={() => void run(load)}>حساب للفترة</button>
        {can('hr:manage') && <button className="btn btn-primary" type="button" disabled={busy || !data || data.locked || !picked.size} onClick={apply}>اعتماد المحدد</button>}
        <button className="btn btn-ghost" type="button" aria-expanded={showRules} onClick={toggleRules}>قواعد الحساب</button>
      </div>
      {showRules && rules && (
        <form className="row ot-rules" onSubmit={(e) => { e.preventDefault(); saveRules(); }}>
          {OT_FIELDS.map(([k, label, type, attrs]) => <div className="field" key={k}><label htmlFor={`ot-${k}`}>{label}</label><input id={`ot-${k}`} type={type} {...attrs} value={String(rules[k] ?? '')} onChange={(e) => setRules({ ...rules, [k]: e.target.value })} /></div>)}
          <label className="check"><input type="checkbox" checked={!!rules.countEarlyArrival} onChange={(e) => setRules({ ...rules, countEarlyArrival: e.target.checked })} /> احتساب الحضور قبل بداية النوبة</label>
          {can('hr:manage') && <button className="btn" type="submit" disabled={busy}>حفظ القواعد</button>}
        </form>
      )}
      {!data ? <p className="muted">اختر السنة والشهر ثم اضغط حساب للفترة.</p> : !data.employees.length ? <p className="muted">لا ساعات إضافية مسجلة بالحضور في هذه الفترة</p> : (
        <>
          <div className="x-scroll"><table data-no-search>
            <thead><tr><th><input type="checkbox" aria-label="تحديد الكل" disabled={data.locked} checked={!!pickable.length && pickable.every((e) => picked.has(e.employeeId))} onChange={(e) => setPicked(new Set(e.target.checked ? pickable.map((x) => x.employeeId) : []))} /></th>
              <th>الموظف</th><th className="num">نهار</th><th className="num">ليل</th><th className="num">يوم راحة</th><th className="num">أجر الساعة</th><th className="num">المبلغ المحسوب</th><th className="num">المعتمد</th></tr></thead>
            <tbody>{data.employees.map((e) => (
              <tr key={e.employeeId}>
                <td><input type="checkbox" aria-label={e.fullName} disabled={data.locked} checked={picked.has(e.employeeId)} onChange={(x) => setPicked((p) => { const n = new Set(p); if (x.target.checked) n.add(e.employeeId); else n.delete(e.employeeId); return n; })} /></td>
                <td><strong translate="no">{e.fullName}</strong> <span className="muted">{e.employeeCode || ''}</span>
                  {!!e.missingCheckout.length && <span className="ot-flag warn">{`بدون انصراف: ${e.missingCheckout.length} يوم`}</span>}
                  {!!e.manualOvertime && <span className="ot-flag warn">{`ساعات إضافية يدوية ${money(e.manualOvertime)}`}</span>}
                  {e.applied && !isChanged(e) && <span className="ot-flag ok">معتمد</span>}
                  {!!e.days.length && <details className="ot-days"><summary>{`أيام إضافي: ${e.days.length}`}</summary><ul>{e.days.map((x) => (
                    <li key={x.date}><bdi>{x.date}</bdi> · {x.restDay ? 'يوم راحة' : x.shift ? <><span translate="no">{x.shift.name}</span> <bdi dir="ltr">{`${x.shift.start}–${x.shift.end}`}</bdi></> : 'بدون جدول'} · <span>عمل</span> <bdi>{mins(x.workedMin)}</bdi> · <span>إضافي</span> <bdi>{mins(x.overtimeMin)}</bdi></li>
                  ))}</ul></details>}
                </td>
                <td className="num">{mins(e.dayMin)}</td><td className="num">{mins(e.nightMin)}</td><td className="num">{mins(e.restMin)}</td>
                <td className="num">{e.hourly != null ? money(e.hourly) : '—'}</td><td className="num"><strong>{money(e.amount)}</strong></td><td className="num">{e.applied ? money(e.applied.amount) : '—'}</td>
              </tr>
            ))}</tbody></table></div>
          <p className="muted">{data.locked ? 'مسير هذه الفترة معتمد، لا يمكن تعديل الساعات الإضافية.' : `النهار ×${data.rules.dayRate} · الليل (${data.rules.nightStart}–${data.rules.nightEnd}) ×${data.rules.nightRate} · يوم الراحة ×${data.rules.restDayRate} · أجر الساعة = الأساسي ÷ ${data.rules.monthlyHours}`}</p>
        </>
      )}
    </>
  );
}

function Adjustments({ year, month, ctx, rev }: { year: number; month: number; ctx: Ctx; rev: number }) {
  const { busy, run } = useAction();
  const kinds = useLoad(() => api<Array<{ id: string; name: string; isDeduction: boolean }>>('/hr/payroll-adjustments/kinds'));
  const adj = useLoad(() => (year && month ? api<{ locked: boolean; items: Array<{ id: number; fullName: string; kindLabel: string; source?: string; isDeduction: boolean; amount: number; note?: string }> }>(`/hr/payroll-adjustments?year=${year}&month=${month}`) : Promise.resolve(null)), `${year}|${month}|${rev}`);
  const [f, setF] = useState({ emp: '', kind: '', amount: '', note: '' });
  const emps = ctx.employees.filter((e) => e.isActive);
  const add = () => void run(async () => {
    if (!year || year < 2020 || year > 2100) throw new Error('اكتب السنة أولًا');
    if (!month || month < 1 || month > 12) throw new Error('اكتب الشهر أولًا');
    await api('/hr/payroll-adjustments', { employeeId: Number(f.emp || emps[0]?.id), year, month, kind: f.kind || kinds.data?.[0]?.id, amount: f.amount, note: f.note.trim() || undefined });
    toast.success('تم إضافة البند'); setF({ ...f, amount: '', note: '' }); await adj.reload();
  });
  const d = adj.data;
  return (
    <>
      <h3>بنود الأجر المتغير للفترة</h3>
      <p className="muted">بدل وحافز وساعات إضافية تُضاف للراتب، والجزاء يُخصم منه. التأمينات تُحسب على الأساسي فقط، والضريبة على الصافي المستحق. تُغلق البنود عند اعتماد المسير.</p>
      {can('hr:manage') && <form className="row" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <div className="field"><label htmlFor="adj-emp">الموظف</label><select id="adj-emp" required value={f.emp} onChange={(e) => setF({ ...f, emp: e.target.value })}>{emps.map((e) => <option key={e.id} value={e.id}>{`${e.fullName} · ${e.employeeCode}`}</option>)}</select></div>
        <div className="field"><label htmlFor="adj-kind">النوع</label><select id="adj-kind" data-no-search value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{kinds.data?.map((k) => <option key={k.id} value={k.id}>{k.name + (k.isDeduction ? ' (خصم)' : '')}</option>)}</select></div>
        <div className="field"><label htmlFor="adj-amt">المبلغ (ج.م)</label><input id="adj-amt" type="number" min={0.01} step="0.01" required value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
        <div className="field"><label htmlFor="adj-note">ملاحظة</label><input id="adj-note" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
        <button className="btn" type="submit" disabled={busy || !!d?.locked}>إضافة بند</button>
      </form>}
      {!d ? <p className="muted">اختر السنة والشهر لعرض البنود</p> : !d.items.length ? <p className="muted">{d.locked ? 'مسير هذه الفترة معتمد، لا بنود.' : 'لا بنود لهذه الفترة'}</p> : (
        <table className="top"><thead><tr><th>الموظف</th><th>النوع</th><th>المبلغ</th><th>ملاحظة</th><th><span className="sr-only">حذف</span></th></tr></thead>
          <tbody>{d.items.map((a) => (
            <tr key={a.id}><td translate="no">{a.fullName}</td><td>{a.kindLabel}{a.source === 'attendance' && <span className="ot-flag ok">من الحضور</span>}</td><td className="num">{`${a.isDeduction ? '−' : '+'}${money(a.amount)}`}</td><td>{a.note || ''}</td>
              <td>{can('hr:manage') && !d.locked && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void run(async () => { await api(`/hr/payroll-adjustments/${a.id}`, undefined, { method: 'DELETE' }); toast.success('تم حذف البند'); await adj.reload(); })}>حذف</button>}</td></tr>
          ))}</tbody></table>
      )}
    </>
  );
}

type Run = { id: number; year: number; month: number; totalNet: number; status: string; paymentEntry?: string; accrualEntry?: string };
type Line = Record<'fullName' | 'baseSalary' | 'presentDays' | 'absentDays' | 'variablePay' | 'absenceDeduction' | 'penaltyDeduction' | 'insuranceEmployee' | 'incomeTax' | 'loanDeduction' | 'net', string | number>;
const LINE_COLS: Array<[keyof Line, string]> = [['fullName', 'الموظف'], ['baseSalary', 'أساسي'], ['presentDays', 'حضور'], ['absentDays', 'غياب'], ['variablePay', 'أجر متغير'], ['absenceDeduction', 'خصم غياب'], ['penaltyDeduction', 'جزاءات'], ['insuranceEmployee', 'تأمينات'], ['incomeTax', 'ضريبة'], ['loanDeduction', 'سلف وقروض'], ['net', 'صافي']];

type Remit = { id: number; accountCode: string; amount: number; method: string; reference: string; periodYear?: number; periodMonth?: number; journal: string; createdBy?: string; createdAt: string };
const WITHHELD: Record<string, string> = { '2420': 'ضريبة كسب العمل المستقطعة', '2430': 'التأمينات الاجتماعية المستحقة' };
const AUTHORITY: Record<string, string> = { '2420': 'مصلحة الضرائب', '2430': 'هيئة التأمينات الاجتماعية' };

/** Withheld tax and social insurance owed to the authorities, and paying it (Dr 2420/2430 / Cr bank or main safe). */
function Remittances({ year, month }: { year: number; month: number }) {
  const { busy, run } = useAction();
  const data = useLoad(() => api<{ outstanding: Record<string, number>; items: Remit[] }>('/hr/remittances'));
  if (data.error?.status === 403) return null;
  const remit = (code: string) => void run(async () => {
    const owed = data.data?.outstanding[code] || 0;
    const v = await ask({ title: `سداد ${WITHHELD[code]} إلى ${AUTHORITY[code]}`, saveLabel: 'سداد وترحيل القيد', message: `المستحق في الدفاتر ${money(owed)} ج.م. لا يُقبل مبلغ أكبر منه ولا أكبر من رصيد مصدر الصرف.`, fields: [
      { name: 'amount', label: 'المبلغ', type: 'number', step: '0.01', min: 0, required: true, value: money(owed) },
      { name: 'method', label: 'مصدر الصرف', type: 'select', value: 'bank', options: [['bank', 'البنك'], ['cash', 'الخزينة الرئيسية']] },
      { name: 'reference', label: 'رقم إيصال السداد من الجهة', required: true, maxLength: 100 },
      { name: 'periodYear', label: 'عن سنة', type: 'number', min: 2000, max: 2100, value: String(year) },
      { name: 'periodMonth', label: 'عن شهر', type: 'number', min: 1, max: 12, value: String(month) }
    ] });
    if (!v) return;
    const r = await api<{ journal?: string; amount?: number }>('/hr/remittances', {
      accountCode: code, amount: v.amount, method: v.method, reference: v.reference,
      periodYear: v.periodYear ? Number(v.periodYear) : undefined, periodMonth: v.periodMonth ? Number(v.periodMonth) : undefined
    }, { idempotencyKey: newKey() });
    toast.success(`تم السداد${r.journal ? ` · قيد ${r.journal}` : ''}`, { duration: 7000 });
    await data.reload();
  });
  const printRemit = (r: Remit) => print('printSlip', {
    title: 'سند سداد مستقطعات', big: `${money(r.amount)} ج.م`,
    rows: [['البند', WITHHELD[r.accountCode] || r.accountCode], ['الجهة', AUTHORITY[r.accountCode] || null], ['عن الفترة', r.periodYear ? `${r.periodYear}-${String(r.periodMonth || '').padStart(2, '0')}` : null],
      ['مصدر الصرف', r.method === 'cash' ? 'الخزينة الرئيسية' : 'البنك'], ['إيصال الجهة', r.reference], ['القيد', r.journal], ['بواسطة', r.createdBy || null]].filter(([, x]) => x)
  });
  return (
    <div className="top">
      <h3>المستقطعات المستحقة للجهات</h3>
      {data.error && <p className="message error" role="alert">{data.error.message}</p>}
      {data.data && (
        <table><thead><tr><th>البند</th><th>الجهة</th><th>المستحق في الدفاتر</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
          <tbody>{Object.keys(WITHHELD).map((code) => (
            <tr key={code}><td>{WITHHELD[code]} <bdi className="muted">{code}</bdi></td><td>{AUTHORITY[code]}</td><td className="num">{money(data.data!.outstanding[code])}</td>
              <td className="nowrap">{can('accounting:manage') && <button className="btn btn-sm btn-primary" type="button" disabled={busy || !(data.data!.outstanding[code] > 0)} onClick={() => remit(code)}>سداد</button>}</td></tr>
          ))}</tbody></table>
      )}
      {!!data.data?.items.length && (
        <table><thead><tr><th>التاريخ</th><th>البند</th><th>المبلغ</th><th>المصدر</th><th>إيصال الجهة</th><th>القيد</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
          <tbody>{data.data.items.map((r) => (
            <tr key={r.id}><td>{String(r.createdAt).slice(0, 10)}</td><td>{WITHHELD[r.accountCode] || r.accountCode}</td><td className="num">{money(r.amount)}</td><td>{r.method === 'cash' ? 'الخزينة الرئيسية' : 'البنك'}</td>
              <td><bdi>{r.reference}</bdi></td><td><bdi>{r.journal}</bdi></td><td><button className="btn btn-sm" type="button" onClick={() => printRemit(r)}>طباعة</button></td></tr>
          ))}</tbody></table>
      )}
    </div>
  );
}

export function Payroll({ ctx }: { ctx: Ctx }) {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [days, setDays] = useState(30);
  const [rev, setRev] = useState(0);
  const [detail, setDetail] = useState<{ year: number; month: number; lines: Line[] } | null>(null);
  const { busy, run } = useAction();
  const runs = useLoad(() => api<Run[]>('/hr/payroll'));
  const generate = () => void run(async () => {
    if (!year || year < 2020 || year > 2100) throw new Error('سنة غير صحيحة');
    if (!month || month < 1 || month > 12) throw new Error('شهر غير صحيح');
    if (!days || days < 1 || days > 31) throw new Error('أيام العمل غير صحيحة');
    const r = await api<{ year: number; month: number; totalNet: number }>('/hr/payroll/generate', { year, month, workingDays: days });
    toast.success(`تم توليد مسير ${r.year}-${r.month} · صافي ${money(r.totalNet)}`);
    setRev((x) => x + 1); await runs.reload();
  });
  const approve = (r: Run) => void run(async () => { const res = await api<{ journal?: string }>(`/hr/payroll/${r.id}/approve`, {}); toast.success(`تم اعتماد المسير${res.journal ? ` · قيد ${res.journal}` : ''}`); setRev((x) => x + 1); await runs.reload(); });
  const pay = (r: Run, method: 'bank' | 'cash') => void run(async () => {
    if (!(await confirmDialog('صرف المسير', `تأكيد صرف المسير من ${method === 'cash' ? 'الخزينة الرئيسية' : 'البنك'} وترحيل القيد؟`, 'صرف'))) return;
    const res = await api<{ journal?: string }>(`/hr/payroll/${r.id}/pay`, { method });
    toast.success(`تم الصرف${res.journal ? ` · قيد ${res.journal}` : ''}`); await runs.reload();
  });
  return (
    <section className="panel">
      <h2>مسير الرواتب</h2>
      <div className="row">
        <div className="field"><label htmlFor="py">سنة</label><input id="py" type="number" min={2020} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} /></div>
        <div className="field"><label htmlFor="pm">شهر</label><input id="pm" type="number" min={1} max={12} value={month} onChange={(e) => setMonth(Number(e.target.value))} /></div>
        <div className="field"><label htmlFor="pwd">أيام العمل</label><input id="pwd" type="number" min={1} max={31} value={days} onChange={(e) => setDays(Number(e.target.value))} /></div>
        {can('hr:manage') && <button className="btn btn-primary" type="button" disabled={busy} onClick={generate}>توليد مسير</button>}
      </div>
      <Overtime year={year} month={month} onApplied={() => setRev((x) => x + 1)} />
      <Adjustments year={year} month={month} ctx={ctx} rev={rev} />
      <h3>المسيرات</h3>
      {runs.data && !runs.data.length && <p className="muted">لا مسيرات بعد</p>}
      {!!runs.data?.length && (
        <table><thead><tr><th>الفترة</th><th>الصافي</th><th>الحالة</th><th>القيد</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
          <tbody>{runs.data.map((r) => (
            <tr key={r.id}><td><bdi>{`${r.year}-${String(r.month).padStart(2, '0')}`}</bdi></td><td className="num">{money(r.totalNet)}</td><td>{r.status === 'paid' ? 'مصروف' : r.status === 'approved' ? 'معتمد' : 'مسودة'}</td><td><bdi>{(r.status === 'paid' ? r.paymentEntry : r.accrualEntry) || '—'}</bdi></td>
              <td className="nowrap">
                <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void run(async () => setDetail(await api(`/hr/payroll/${r.id}`)))}>عرض</button>
                {can('payroll:approve') && r.status === 'draft' && <button className="btn btn-sm btn-primary" type="button" disabled={busy} onClick={() => approve(r)}>اعتماد</button>}
                {can('accounting:manage') && r.status === 'approved' && <><button className="btn btn-sm btn-primary" type="button" disabled={busy} onClick={() => pay(r, 'bank')}>صرف بنك</button><button className="btn btn-sm" type="button" disabled={busy} onClick={() => pay(r, 'cash')}>صرف من الخزينة الرئيسية</button></>}
              </td></tr>
          ))}</tbody></table>
      )}
      <Remittances year={year} month={month} />
      {detail && (
        <div className="top">
          <h3>{`تفاصيل ${detail.year}-${detail.month}`}</h3>
          <div className="x-scroll"><table><thead><tr>{LINE_COLS.map(([k, l]) => <th key={k}>{l}</th>)}</tr></thead>
            <tbody>{detail.lines.map((l, i) => <tr key={i}>{LINE_COLS.map(([k]) => (k === 'fullName' ? <td key={k} translate="no">{l[k]}</td> : <td key={k} className="num">{l[k]}</td>))}</tr>)}</tbody></table></div>
        </div>
      )}
    </section>
  );
}
