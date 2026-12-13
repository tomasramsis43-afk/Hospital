import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { can, api, apiOnce, ask, confirmDialog, editRecord, exportFromContainer, newKey, patch, reasonField, toast, tx } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { Segmented } from '../../components/Segmented';
import { ExportButtons } from '../../components/ExportButtons';

type Account = { code: string; nameAr: string; nameEn?: string; type: string; isPostable?: boolean; active?: boolean };
type Tx = { id: number; entryNumber: string; createdAt: string; referenceType?: string; paymentKind?: string; referenceLabel?: string; description?: string; patientName?: string; patientMrn?: string; invoiceNumber?: string; receiptNumber?: string; amount: number; createdByName?: string; status: string };
type TxDetail = {
  entryNumber: string; referenceLabel?: string; description?: string; entryDate: string; createdAt: string; createdByName?: string; status: string; referenceType?: string; referenceId?: number;
  totalDebit: number; totalCredit: number; lines: Array<{ accountCode: string; accountName: string; debit?: number; credit?: number }>;
  source?: { payment?: { kind: string; receiptNumber?: string; bookReceiptNumber?: string; method: string; amount: number; reason?: string; cashierName?: string; shiftId?: number; createdAt: string };
    invoice?: { invoiceNumber: string; patientName?: string; patientMrn?: string; total: number; paidAmount: number; status: string; createdByName?: string; createdAt: string; voidedAt?: string; voidReason?: string; items: Array<{ description: string; quantity: number; amount: number }> } };
};
type Line = { key: number; account: string; debit: string; credit: string };
type Rep = 'tb' | 'pl' | 'bs' | 'cf' | 'rev' | 'rec';
type Recon = { key: string; account: string; label: string; book: number; documents: number; difference: number; reconciled: boolean };
type Amount = { code: string; nameAr: string; amount: number };

const money = (v: unknown) => Number(v || 0).toFixed(2);
const fmtDT = (v?: string) => (v ? new Date(v).toLocaleString('ar-EG-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const ymd = (d: Date) => d.toLocaleDateString('en-CA');
const METHODS: Record<string, string> = { cash: 'نقدي', card: 'بطاقة', transfer: 'تحويل' };
const TX_TYPES: Array<[string, string]> = [['', 'كل العمليات'], ['payment', 'تحصيل / استرداد'], ['invoice_issue', 'إصدار فاتورة'], ['invoice_void', 'إلغاء فاتورة'], ['invoice_adjust', 'تعديل فاتورة'], ['insurance_claim', 'مطالبة تأمين'], ['pharmacy_sale', 'بيع صيدلية'], ['pharmacy_sale_void', 'إلغاء بيع صيدلية'], ['pharmacy_purchase', 'شراء صيدلية'], ['payroll_accrual', 'استحقاق مرتبات'], ['payroll_payment', 'صرف مرتبات'], ['surgery', 'عملية جراحية'], ['team_fee_payment', 'صرف أتعاب فريق طبي'], ['opening_float', 'عهدة افتتاحية'], ['patient_deposit', 'دفعة مقدمة من مريض'], ['patient_deposit_refund', 'رد دفعة مقدمة'], ['supplier_payment', 'سداد مورد'], ['payroll_remittance', 'توريد استقطاعات الرواتب'], ['journal_reversal', 'عكس قيد'], ['manual', 'قيد يدوي']];
const ACC_TYPES: Array<[string, string]> = [['asset', 'أصل'], ['liability', 'خصم'], ['equity', 'ملكية'], ['revenue', 'إيراد'], ['expense', 'مصروف']];
const REPS: Array<[Rep, string]> = [['tb', 'ميزان المراجعة'], ['pl', 'قائمة الدخل'], ['bs', 'الميزانية العمومية'], ['cf', 'التدفقات النقدية'], ['rev', 'الإيرادات حسب الطبيب'], ['rec', 'مطابقة الدفاتر']];
type JournalFull = { id: number; entryNumber: string; referenceType?: string | null; reversalOf?: number | null; reversedBy?: { id: number; entry_number: string } | null; lines: Array<{ accountCode: string; accountName: string; debit: number; credit: number }> };
let lineSeq = 0;
const blank = (account = ''): Line => ({ key: ++lineSeq, account, debit: '', credit: '' });

function KV({ pairs }: { pairs: Array<[string, unknown]> }) {
  return <dl className="tx-kv">{pairs.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => <div key={k} className="kv-row"><dt>{k}</dt><dd>{String(v)}</dd></div>)}</dl>;
}
function Simple({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return <table><thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table>;
}
type FinRow = { cells: Array<string | [string, string]>; cls?: string };
function FinTable({ head, rows }: { head: string[]; rows: FinRow[] }) {
  return (
    <table>
      <thead><tr>{head.map((h, i) => <th key={i} className={i ? 'num' : undefined}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, k) => <tr key={k} className={r.cls}>{r.cells.map((c, i) => <td key={i} className={i ? 'num' : undefined}>{Array.isArray(c) ? <>{c[0] && <><bdi>{c[0]}</bdi> </>}<span>{c[1]}</span></> : c}</td>)}</tr>)}</tbody>
    </table>
  );
}
const acctRows = (list: Amount[]): FinRow[] => list.map((a) => ({ cells: [[a.code, a.nameAr], money(a.amount)] }));
const FinSection = ({ title, list, label, total }: { title: string; list: Amount[]; label: string; total: number }) => (
  <div><h3>{title}</h3><FinTable head={['الحساب', 'المبلغ (ج.م)']} rows={[...acctRows(list), { cells: [label, money(total)], cls: 'sub' }]} /></div>
);
const State = ({ ok, yes, no }: { ok: boolean; yes: string; no: string }) => <span className={`fin-state ${ok ? 'ok' : 'bad'}`}>{ok ? yes : no}</span>;

function Transactions({ onError }: { onError(m: string): void }) {
  const [f, setF] = useState({ from: '', to: '', type: '', method: '', status: '', by: '', min: '', max: '', q: '' });
  const [query, setQuery] = useState(f);
  const [sel, setSel] = useState<number | null>(null);
  const list = useLoad(() => {
    const q = new URLSearchParams({ limit: '150' });
    const map: Record<string, string> = { from: 'from', to: 'to', type: 'type', method: 'method', status: 'status', by: 'by', min: 'minAmount', max: 'maxAmount', q: 'q' };
    for (const [k, v] of Object.entries(query)) if (v.trim()) q.set(map[k], v.trim());
    return api<Tx[]>(`/accounting/transactions?${q}`);
  }, JSON.stringify(query));
  const detail = useLoad(() => (sel ? api<TxDetail>(`/accounting/transactions/${sel}`) : Promise.resolve(null)), String(sel));
  const detailRef = useRef<HTMLDivElement>(null);
  useEffect(() => { const id = setTimeout(() => setQuery(f), 300); return () => clearTimeout(id); }, [f]);
  useEffect(() => { if (detail.data) detailRef.current?.scrollIntoView({ block: 'nearest' }); }, [detail.data]);
  useEffect(() => { if (list.error) onError(list.error.message); }, [list.error, onError]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const t = detail.data;
  return (
    <section className="panel tx-panel" aria-labelledby="tx-title">
      <div className="panel-title"><span id="tx-title">صندوق العمليات المالية</span>
        <ExportButtons title="صندوق العمليات المالية" rows={list.data} meta={[
          ['من', query.from], ['إلى', query.to], ['نوع العملية', TX_TYPES.find(([k]) => k && k === query.type)?.[1]], ['طريقة الدفع', METHODS[query.method]],
          ['الحالة', query.status], ['المستخدم', query.by], ['المبلغ من', query.min], ['المبلغ إلى', query.max], ['بحث', query.q]
        ]} columns={[
          { label: 'رقم القيد', value: (r) => r.entryNumber }, { label: 'التاريخ والوقت', value: (r) => fmtDT(r.createdAt) },
          { label: 'نوع العملية', value: (r) => (r.referenceType === 'payment' && r.paymentKind === 'refund' ? 'استرداد' : r.referenceLabel) },
          { label: 'البيان', value: (r) => r.description }, { label: 'المريض', value: (r) => r.patientName }, { label: 'الرقم الطبي', value: (r) => r.patientMrn },
          { label: 'المستند', value: (r) => [r.invoiceNumber && `فاتورة ${r.invoiceNumber}`, r.receiptNumber && `إيصال ${r.receiptNumber}`].filter(Boolean).join(' · ') },
          { label: 'المبلغ (ج.م)', type: 'money', total: true, value: (r) => r.amount }, { label: 'المستخدم', value: (r) => r.createdByName },
          { label: 'الحالة', tr: true, value: (r) => (r.status === 'voided' ? 'ملغاة' : '') }
        ]} /><button className="btn" type="button" onClick={() => void list.reload()}>تحديث</button></div>
      <div className="tx-filters">
        <div className="field"><label htmlFor="tx-from">من</label><input id="tx-from" type="date" value={f.from} onChange={set('from')} /></div>
        <div className="field"><label htmlFor="tx-to">إلى</label><input id="tx-to" type="date" value={f.to} onChange={set('to')} /></div>
        <div className="field"><label htmlFor="tx-type">نوع العملية</label><select id="tx-type" value={f.type} onChange={set('type')}>{TX_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="field"><label htmlFor="tx-method">طريقة الدفع</label><select id="tx-method" value={f.method} onChange={set('method')} data-no-search><option value="">الكل</option>{Object.entries(METHODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="field"><label htmlFor="tx-status">الحالة</label><select id="tx-status" value={f.status} onChange={set('status')} data-no-search><option value="">الكل</option><option value="posted">مرحّل</option><option value="voided">ملغي</option></select></div>
        <div className="field"><label htmlFor="tx-by">المستخدم</label><input id="tx-by" type="search" placeholder="اسم الموظف" value={f.by} onChange={set('by')} /></div>
        <div className="field"><label htmlFor="tx-min">المبلغ من</label><input id="tx-min" type="number" min={0} step="0.01" value={f.min} onChange={set('min')} /></div>
        <div className="field"><label htmlFor="tx-max">المبلغ إلى</label><input id="tx-max" type="number" min={0} step="0.01" value={f.max} onChange={set('max')} /></div>
        <div className="field"><label htmlFor="tx-q">بحث</label><input id="tx-q" type="search" placeholder="مريض، رقم طبي، فاتورة، إيصال، قيد" value={f.q} onChange={set('q')} /></div>
      </div>
      <div className="tx-table-wrap">
        <table className="tx-table" data-no-search data-no-export>
          <thead><tr><th>رقم القيد</th><th>التاريخ والوقت</th><th>نوع العملية</th><th>البيان</th><th>المريض</th><th>المستند</th><th>المبلغ (ج.م)</th><th>المستخدم</th></tr></thead>
          <tbody>
            {list.data && !list.data.length && <tr><td colSpan={8} className="tx-empty">لا توجد عمليات مالية مطابقة</td></tr>}
            {list.data?.map((r) => {
              const doc = [r.invoiceNumber && `فاتورة ${r.invoiceNumber}`, r.receiptNumber && `إيصال ${r.receiptNumber}`].filter(Boolean).join(' · ');
              const open = () => setSel(r.id);
              return (
                <tr key={r.id} className={r.status === 'voided' ? 'voided' : undefined} tabIndex={0} aria-selected={sel === r.id || undefined} onClick={open} onKeyDown={(e) => { if (e.key === 'Enter') open(); }}>
                  <td><bdi>{r.entryNumber}</bdi></td><td>{fmtDT(r.createdAt)}</td><td>{r.referenceType === 'payment' && r.paymentKind === 'refund' ? 'استرداد' : r.referenceLabel}</td>
                  <td>{r.description || ''}</td><td>{r.patientName ? <><bdi>{r.patientName}</bdi>{r.patientMrn && <> <bdi>{`(${r.patientMrn})`}</bdi></>}</> : '—'}</td><td>{doc || '—'}</td>
                  <td className="num">{money(r.amount)}</td><td>{r.createdByName || '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="list-meta">{list.data?.length ? `${list.data.length} عملية` : ''}</p>
      {t && (
        <div className="tx-detail" ref={detailRef}>
          <section><h3>بيانات القيد</h3><KV pairs={[['رقم القيد', t.entryNumber], ['نوع العملية', t.referenceLabel], ['البيان', t.description], ['تاريخ القيد', String(t.entryDate).slice(0, 10)], ['وقت التسجيل', fmtDT(t.createdAt)], ['المستخدم', t.createdByName], ['الحالة', t.status === 'posted' ? 'مرحّل' : t.status === 'voided' ? 'ملغي' : 'مسودة'], ['المرجع', t.referenceType ? `${t.referenceType} #${t.referenceId}` : 'قيد يدوي']]} /></section>
          {t.source?.payment && (() => { const p = t.source.payment; return (
            <section><h3>بيانات الدفع</h3><KV pairs={[['العملية', p.kind === 'refund' ? 'استرداد' : 'تحصيل'], ['رقم الإيصال', p.receiptNumber], ['إيصال الدفتر', p.bookReceiptNumber], ['طريقة الدفع', METHODS[p.method] || p.method], ['المبلغ', `${money(p.amount)} ج.م`], ['السبب', p.reason], ['أمين الخزينة', p.cashierName], ['وردية رقم', p.shiftId], ['وقت العملية', fmtDT(p.createdAt)]]} /></section>
          ); })()}
          {t.source?.invoice && (() => { const i = t.source.invoice; return (
            <section><h3>بيانات الفاتورة</h3>
              <KV pairs={[['رقم الفاتورة', i.invoiceNumber], ['المريض', i.patientName], ['الرقم الطبي', i.patientMrn], ['الإجمالي', `${money(i.total)} ج.م`], ['المدفوع', `${money(i.paidAmount)} ج.م`], ['المتبقي', `${money(i.total - i.paidAmount)} ج.م`], ['الحالة', i.status], ['أصدرها', i.createdByName], ['تاريخ الإصدار', fmtDT(i.createdAt)], ['تاريخ الإلغاء', i.voidedAt ? fmtDT(i.voidedAt) : null], ['سبب الإلغاء', i.voidReason]]} />
              {!!i.items.length && <Simple head={['البند', 'الكمية', 'السعر']} rows={i.items.map((x) => [x.description, x.quantity, money(x.amount)])} />}
            </section>
          ); })()}
          <section><h3>أسطر القيد</h3><Simple head={['الحساب', 'مدين', 'دائن']} rows={[...t.lines.map((l) => [`${l.accountCode} ${l.accountName}`, l.debit ? money(l.debit) : '', l.credit ? money(l.credit) : '']), ['الإجمالي', money(t.totalDebit), money(t.totalCredit)]]} /></section>
        </div>
      )}
    </section>
  );
}

function FinReports() {
  const now = new Date();
  const [rep, setRep] = useState<Rep>('tb');
  const [from, setFrom] = useState(ymd(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(ymd(now));
  const [by, setBy] = useState('doctor');
  const [out, setOut] = useState<ReactNode>(<p className="list-meta">اختر القائمة والفترة ثم اضغط عرض.</p>);
  const { busy, run } = useAction();
  const boxRef = useRef<HTMLDivElement>(null);
  const pick = (r: Rep) => { setRep(r); setOut(<p className="list-meta">اختر القائمة والفترة ثم اضغط عرض.</p>); };
  const show = () => void run(async () => {
    const q = new URLSearchParams();
    setOut(<p className="list-meta">…</p>);
    if (rep === 'tb') {
      if (from) q.set('from', from); if (to) q.set('to', to);
      const r = await api<{ balanced: boolean; accounts: Array<{ code: string; nameAr: string; debit: number; credit: number; balanceDebit: number; balanceCredit: number }>; totalDebit: number; totalCredit: number }>(`/accounting/trial-balance?${q}`);
      setOut(<><p>ميزان المراجعة <State ok={r.balanced} yes="متوازن" no="غير متوازن" /></p>
        <FinTable head={['الحساب', 'مدين', 'دائن', 'رصيد مدين', 'رصيد دائن']} rows={[...r.accounts.map((a): FinRow => ({ cells: [[a.code, a.nameAr], money(a.debit), money(a.credit), money(a.balanceDebit), money(a.balanceCredit)] })), { cells: ['الإجمالي', money(r.totalDebit), money(r.totalCredit), '', ''], cls: 'total' }]} /></>);
    } else if (rep === 'pl') {
      if (from) q.set('from', from); if (to) q.set('to', to);
      const r = await api<{ revenues: Amount[]; expenses: Amount[]; totalRevenue: number; totalExpense: number; netIncome: number }>(`/accounting/income-statement?${q}`);
      setOut(<><FinSection title="الإيرادات" list={r.revenues} label="إجمالي الإيرادات" total={r.totalRevenue} /><FinSection title="المصروفات" list={r.expenses} label="إجمالي المصروفات" total={r.totalExpense} />
        <FinTable head={['', '']} rows={[{ cells: ['صافي النتيجة', money(r.netIncome)], cls: 'total' }]} /></>);
    } else if (rep === 'bs') {
      if (to) q.set('asOf', to);
      const r = await api<{ asOf: string; balanced: boolean; assets: Amount[]; liabilities: Amount[]; equity: Amount[]; currentEarnings: number; totalAssets: number; totalLiabilities: number; totalEquity: number }>(`/accounting/balance-sheet?${q}`);
      setOut(<><p>الميزانية العمومية في <bdi>{r.asOf}</bdi> <State ok={r.balanced} yes="متوازنة" no="غير متوازنة" /></p>
        <div className="fin-cols">
          <div><FinSection title="الأصول" list={r.assets} label="إجمالي الأصول" total={r.totalAssets} /></div>
          <div><FinSection title="الخصوم" list={r.liabilities} label="إجمالي الخصوم" total={r.totalLiabilities} />
            <FinSection title="حقوق الملكية" list={[...r.equity, { code: '', nameAr: 'أرباح الفترة الجارية', amount: r.currentEarnings }]} label="إجمالي حقوق الملكية" total={r.totalEquity} />
            <FinTable head={['', '']} rows={[{ cells: ['الخصوم وحقوق الملكية', money(r.totalLiabilities + r.totalEquity)], cls: 'total' }]} /></div>
        </div></>);
    } else if (rep === 'cf') {
      if (!from) throw new Error('اختر تاريخ البداية');
      q.set('from', from); if (to) q.set('to', to);
      type Sec = { inflows: number; outflows: number; accounts: Amount[]; net: number };
      const r = await api<{ opening: number; operating: Sec; financing: Sec; netChange: number; closing: number }>(`/accounting/cash-flow?${q}`);
      const sec = (title: string, s: Sec) => <div><h3>{title}</h3><FinTable head={['البند', 'المبلغ (ج.م)']} rows={[{ cells: ['المقبوضات', money(s.inflows)] }, { cells: ['المدفوعات', money(-s.outflows)] }, ...acctRows(s.accounts), { cells: [`صافي ${title}`, money(s.net)], cls: 'sub' }]} /></div>;
      setOut(<><FinTable head={['', '']} rows={[{ cells: ['رصيد النقدية أول الفترة', money(r.opening)], cls: 'sub' }]} />{sec('الأنشطة التشغيلية', r.operating)}{sec('الأنشطة التمويلية', r.financing)}
        <FinTable head={['', '']} rows={[{ cells: ['صافي التغير في النقدية', money(r.netChange)], cls: 'sub' }, { cells: ['رصيد النقدية آخر الفترة', money(r.closing)], cls: 'total' }]} /></>);
    } else if (rep === 'rec') {
      const r = await api<{ asOf: string; reconciled: boolean; items: Recon[] }>('/accounting/reconciliation');
      setOut(<><p>كل حساب رقابي في الدفاتر أمام المستندات التي يلخّصها. الفرق يحتاج تفسيراً بقيد أو بتصحيح المستند. <State ok={r.reconciled} yes="الدفاتر مطابقة" no="توجد فروق" /></p>
        <FinTable head={['الحساب', 'الدفاتر', 'المستندات', 'الفرق', 'الحالة']} rows={r.items.map((i): FinRow => ({ cls: i.reconciled ? undefined : 'diff', cells: [[i.account, i.label], money(i.book), money(i.documents), money(i.difference), i.reconciled ? 'مطابق' : 'غير مطابق'] }))} /></>);
    } else {
      q.set('by', by); if (from) q.set('from', from); if (to) q.set('to', to);
      const r = await api<{ items: Array<{ name: string; invoices: number; invoiced: number; paid: number; companyShare: number; outstanding: number }>; totalInvoiced: number }>(`/accounting/revenue-breakdown?${q}`);
      if (!r.items.length) { setOut(<p className="list-meta">لا فواتير في هذه الفترة</p>); return; }
      const sum = (k: 'invoices' | 'paid' | 'companyShare' | 'outstanding') => r.items.reduce((s, i) => s + i[k], 0);
      setOut(<FinTable head={[by === 'doctor' ? 'الطبيب' : 'التخصص', 'الفواتير', 'المفوتر', 'المحصّل', 'حصة الجهات', 'المتبقي']} rows={[...r.items.map((i): FinRow => ({ cells: [i.name, String(i.invoices), money(i.invoiced), money(i.paid), money(i.companyShare), money(i.outstanding)] })), { cells: ['الإجمالي', String(sum('invoices')), money(r.totalInvoiced), money(sum('paid')), money(sum('companyShare')), money(sum('outstanding'))], cls: 'total' }]} />);
    }
  });
  const title = REPS.find(([k]) => k === rep)![1];
  return (
    <section className="panel fin-panel" aria-labelledby="fin-title">
      <div className="panel-title"><span id="fin-title">القوائم المالية</span>
        <ExportButtons title={title} meta={[[rep === 'bs' ? 'في تاريخ' : 'من', rep === 'bs' ? to : from], [rep === 'bs' ? '' : 'إلى', rep === 'bs' ? '' : to]]} source={() => exportFromContainer(boxRef.current)} /></div>
      <Segmented label="القوائم المالية" value={rep} options={REPS} onChange={pick} />
      <div className="fin-filters">
        {rep !== 'bs' && rep !== 'rec' && <div className="field"><label htmlFor="fin-from">من</label><input id="fin-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>}
        {rep !== 'rec' && <div className="field"><label htmlFor="fin-to">{rep === 'bs' ? 'في تاريخ' : 'إلى'}</label><input id="fin-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>}
        {rep === 'rev' && <div className="field"><label htmlFor="fin-by">التجميع</label><select id="fin-by" value={by} onChange={(e) => setBy(e.target.value)} data-no-search><option value="doctor">حسب الطبيب</option><option value="specialty">حسب التخصص</option></select></div>}
        <div className="field"><button className="btn btn-primary" type="button" disabled={busy} onClick={show}>عرض</button></div>
      </div>
      <div className="fin-report" data-no-search data-no-export ref={boxRef}>{out}</div>
    </section>
  );
}

export function Screen() {
  const canManage = can('accounting:manage');
  const [error, setError] = useState('');
  const seesIncome = can('cashbox:collect', 'accounting:manage');
  const seesExpenses = can('cashbox:expense_request', 'cashbox:expense_approve');
  const dash = useLoad(() => api<{ cashBalance: number; bankBalance: number; monthRevenue: number; monthExpense: number; monthNetIncome: number; journalsToday: number; trialBalanced: boolean }>('/accounting/dashboard'));
  const accounts = useLoad(() => api<Account[]>('/accounting/accounts'));
  const journals = useLoad(() => api<Array<{ id: number; entryNumber: string; entryDate: string; description?: string }>>('/accounting/journals?limit=30'));
  const income = useLoad(() => (seesIncome ? api<Array<{ id: number; nameAr: string; accountCode: string; accountName: string; active: boolean }>>('/cashbox/income-items?all=1') : Promise.resolve([])));
  const expenses = useLoad(() => (seesExpenses ? api<Array<{ id: number; amount: number; beneficiary: string; requestNumber: string; expenseAccount: string; expenseAccountName: string; doctorEmployeeId?: number; reason: string; requestedByName: string; requestedAt: string; attachmentName?: string }>>('/cashbox/expenses?status=pending') : Promise.resolve([])));
  const fees = useLoad(() => api<Array<{ userId: number; fullName: string; owed: number; paid: number; balance: number }>>('/accounting/team-fees').then((l) => l.filter((b) => b.balance > 0 || b.paid > 0)));
  const periods = useLoad(() => api<Array<{ year: number; month: number; status: string; closedBy?: string; reopenedBy?: string; reopenReason?: string }>>('/accounting/periods'));
  const { busy, run } = useAction();
  const postable = (accounts.data || []).filter((a) => a.isPostable);
  const [lines, setLines] = useState<Line[]>(() => [blank(), blank()]);
  const [desc, setDesc] = useState('');
  const [jDate, setJDate] = useState('');
  const [openJ, setOpenJ] = useState<JournalFull | null>(null);
  const [stmt, setStmt] = useState<{ code: string; rows: Array<{ entryDate: string; entryNumber: string; debit: number; credit: number; balance: number }> | null }>({ code: '', rows: null });
  const [month, setMonth] = useState(() => { const n = new Date(); return ymd(new Date(n.getFullYear(), n.getMonth() - 1, 1)).slice(0, 7); });
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [pay, setPay] = useState<Record<number, { amount?: string; method?: string }>>({});
  const revenue = postable.filter((a) => a.type === 'revenue' && a.active !== false);
  const [iiAccount, setIiAccount] = useState('');
  const iiAcc = iiAccount || (revenue.find((a) => a.code === '4300') ? '4300' : revenue[0]?.code || '');
  const dSum = lines.reduce((s, l) => s + Number(l.debit || 0), 0);
  const cSum = lines.reduce((s, l) => s + Number(l.credit || 0), 0);
  const fail = (e: string) => setError(e);
  const d = dash.data;

  const setLine = (key: number, k: keyof Line, v: string) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, [k]: v } : l)));
  const post = () => void run(async () => {
    const out = lines.map((l) => ({ accountCode: l.account || postable[0]?.code, debit: Number(l.debit || 0), credit: Number(l.credit || 0) })).filter((l) => l.debit || l.credit);
    const entry = await api<{ entryNumber: string }>('/accounting/journals', { description: desc.trim(), entryDate: jDate || undefined, lines: out });
    toast.success(`تم ترحيل القيد ${entry.entryNumber}`);
    setDesc(''); setLines([blank(), blank()]);
    await Promise.all([dash.reload(), journals.reload()]);
  });
  const addAccount = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => { await api('/accounting/accounts', { code: String(f.get('code')).trim(), nameAr: String(f.get('name')).trim(), type: f.get('type') }); toast.success('تم حفظ الحساب'); form.reset(); await accounts.reload(); });
  };
  const editAccount = (a: Account) => void run(async () => {
    const r = await editRecord({ title: `تعديل الحساب ${a.code}`, values: a, fields: [{ key: 'nameAr', label: 'الاسم بالعربية', required: true, maxLength: 200 }, { key: 'nameEn', label: 'الاسم بالإنجليزية', maxLength: 200 }, { key: 'active', label: 'الحساب فعّال', type: 'checkbox', wide: true }], save: (p) => patch(`/accounting/accounts/${encodeURIComponent(a.code)}`, p) });
    if (r) { toast.success('تم تعديل الحساب'); await accounts.reload(); }
  });
  const addIncome = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const name = String(new FormData(form).get('name')).trim();
    void run(async () => { await api('/cashbox/income-items', { nameAr: name, accountCode: iiAcc }, { idempotencyKey: newKey() }); toast.success('تمت إضافة البند'); form.reset(); await income.reload(); });
  };
  const decide = (id: number, decision: 'approve' | 'reject') => void run(async () => {
    const note = (notes[id] || '').trim();
    if (decision === 'reject' && !note) throw new Error('اكتب سبب الرفض');
    await api(`/cashbox/expenses/${id}/decision`, { decision, note: note || undefined }, { idempotencyKey: newKey() });
    toast.success(decision === 'approve' ? 'تم الاعتماد وخرج المبلغ من الدرج' : 'تم رفض الطلب');
    await Promise.all([expenses.reload(), dash.reload(), journals.reload()]);
  });
  const payFee = (b: { userId: number; fullName: string; balance: number }) => void run(async () => {
    const amount = pay[b.userId]?.amount ?? String(b.balance);
    if (!(await confirmDialog('صرف أتعاب', tx(`صرف ${money(amount)} ج.م إلى ${b.fullName}؟`), 'صرف'))) return;
    const r = await apiOnce<{ journal: string; remaining: number }>('/accounting/team-fees/pay', { userId: b.userId, amount, method: pay[b.userId]?.method || 'cash' });
    toast.success(`تم الصرف بالقيد ${r.journal}. المتبقي ${money(r.remaining)}`);
    await Promise.all([fees.reload(), journals.reload(), dash.reload()]);
  });
  const closeMonth = (year: number, m: number, label: string, confirmFirst: boolean) => void run(async () => {
    if (confirmFirst && !(await confirmDialog('إقفال الفترة', tx(`إقفال شهر ${label}؟ لن يُقبل أي قيد بتاريخه بعد الإقفال.`), 'إقفال'))) return;
    await api('/accounting/periods/close', { year, month: m });
    toast.success(`تم إقفال ${label}`);
    await periods.reload();
  });
  const reopen = (year: number, m: number) => void run(async () => {
    const v = await ask({ title: 'إعادة فتح الفترة', saveLabel: 'إعادة فتح', fields: [reasonField('سبب إعادة فتح الفترة')] });
    if (!v) return;
    await api('/accounting/periods/reopen', { year, month: m, reason: v.reason });
    await periods.reload();
  });
  const showStatement = () => void run(async () => {
    if (!stmt.code.trim()) throw new Error('أدخل كود الحساب');
    const r = await api<{ lines: Array<{ entryDate: string; entryNumber: string; debit: number; credit: number; balance: number }> }>(`/accounting/accounts/${encodeURIComponent(stmt.code.trim())}/statement`);
    setStmt({ ...stmt, rows: r.lines });
  });
  const openJournal = (id: number) => void run(async () => {
    if (openJ?.id === id) { setOpenJ(null); return; }
    setOpenJ({ ...(await api<JournalFull>(`/accounting/journals/${id}`)), id });
  });
  const reverseJournal = (j: JournalFull) => void run(async () => {
    const v = await ask({ title: tx(`عكس القيد ${j.entryNumber}`), saveLabel: 'عكس القيد',
      message: 'يُرحَّل قيد جديد بتاريخ اليوم بنفس السطور معكوسة، ويبقى القيد الأصلي كما هو. لا يُعكس القيد إلا مرة واحدة.',
      fields: [reasonField('سبب العكس')] });
    if (!v) return;
    const r = await api<JournalFull>(`/accounting/journals/${j.id}/reverse`, { reason: v.reason });
    toast.success(`تم عكس القيد بالقيد ${r.entryNumber}`);
    await Promise.all([journals.reload(), dash.reload()]);
    setOpenJ({ ...(await api<JournalFull>(`/accounting/journals/${j.id}`)), id: j.id });
  });

  return (
    <div className="accounting">
      {error && <p className="message error" role="alert">{error}</p>}
      <div className="metrics">
        {d && ([['الصندوق', money(d.cashBalance)], ['البنك', money(d.bankBalance)], ['إيراد الشهر', money(d.monthRevenue)], ['مصروف الشهر', money(d.monthExpense)], ['صافي الشهر', money(d.monthNetIncome)], ['قيود اليوم', d.journalsToday], ['ميزان متوازن', d.trialBalanced ? 'نعم' : 'لا']] as const)
          .map(([k, v]) => <div className="metric" key={k}><b>{v}</b>{k}</div>)}
      </div>
      <Transactions onError={fail} />
      <div className="layout">
        <div className="stack">
          <section className="panel">
            <h2>قيد يومية</h2>
            <div className="field"><label htmlFor="j-desc">الوصف</label><input id="j-desc" placeholder="مثلاً: مصروف تشغيل" value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
            <div className="field"><label htmlFor="j-date">التاريخ</label><input id="j-date" type="date" value={jDate} onChange={(e) => setJDate(e.target.value)} /></div>
            {lines.map((l) => (
              <div className="line-row" key={l.key}>
                <select aria-label="الحساب" value={l.account || postable[0]?.code || ''} onChange={(e) => setLine(l.key, 'account', e.target.value)}>{postable.map((a) => <option key={a.code} value={a.code}>{`${a.code} — ${a.nameAr}`}</option>)}</select>
                <input aria-label="مدين" placeholder="مدين" inputMode="decimal" value={l.debit} onChange={(e) => setLine(l.key, 'debit', e.target.value)} />
                <input aria-label="دائن" placeholder="دائن" inputMode="decimal" value={l.credit} onChange={(e) => setLine(l.key, 'credit', e.target.value)} />
                <button className="btn" type="button" aria-label="حذف السطر" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>×</button>
              </div>
            ))}
            <div className="actions">
              <button className="btn" type="button" onClick={() => setLines((ls) => [...ls, blank()])}>سطر إضافي</button>
              <button className="btn btn-primary" type="button" disabled={busy} onClick={post}>ترحيل القيد</button>
            </div>
            <p className={`list-meta ${Math.abs(dSum - cSum) < 0.01 ? 'balanced' : 'unbalanced'}`}>{`مدين ${money(dSum)} · دائن ${money(cSum)}${Math.abs(dSum - cSum) < 0.01 ? ' · متوازن' : ' (غير متوازن)'}`}</p>
          </section>
          <section className="panel">
            <h2>دليل الحسابات</h2>
            <form onSubmit={addAccount}>
              <div className="field-row">
                <div className="field"><label htmlFor="a-code">الكود *</label><input id="a-code" name="code" required /></div>
                <div className="field"><label htmlFor="a-name">الاسم *</label><input id="a-name" name="name" required /></div>
              </div>
              <div className="field-row">
                <div className="field"><label htmlFor="a-type">النوع</label><select id="a-type" name="type" data-no-search>{ACC_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
                <div className="field end"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ الحساب</button></div>
              </div>
            </form>
            <div className="scroll s220">
              <table><thead><tr><th>كود</th><th>اسم</th><th>نوع</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
                <tbody>{postable.map((a) => <tr key={a.code}><td><bdi>{a.code}</bdi></td><td>{a.nameAr}</td><td>{ACC_TYPES.find(([k]) => k === a.type)?.[1] || a.type}</td><td><button className="btn btn-sm" type="button" onClick={() => editAccount(a)}>تعديل</button></td></tr>)}</tbody></table>
            </div>
          </section>
          {seesIncome && (
          <section className="panel">
            <h2>بنود الإيرادات الأخرى</h2>
            <p className="list-meta">القائمة التي تختار منها الخزنة عند تحصيل إيراد غير فواتير المرضى (عمولة طبيب، إيجار، ...).</p>
            <form onSubmit={addIncome}>
              <div className="field-row">
                <div className="field"><label htmlFor="ii-name">اسم البند *</label><input id="ii-name" name="name" required maxLength={120} placeholder="مثلاً: عمولة طبيب" /></div>
                <div className="field"><label htmlFor="ii-acc">حساب الإيراد</label><select id="ii-acc" value={iiAcc} onChange={(e) => setIiAccount(e.target.value)}>{revenue.map((a) => <option key={a.code} value={a.code}>{`${a.code} — ${a.nameAr}`}</option>)}</select></div>
              </div>
              <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>إضافة بند</button></div>
            </form>
            <div className="scroll s220">
              <table><thead><tr><th>البند</th><th>الحساب</th><th>الحالة</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
                <tbody>
                  {income.data && !income.data.length && <tr><td colSpan={4}>لا توجد بنود بعد</td></tr>}
                  {income.data?.map((it) => <tr key={it.id}><td>{it.nameAr}</td><td>{`${it.accountCode} — ${it.accountName}`}</td><td>{it.active ? 'فعّال' : 'موقوف'}</td>
                    <td><button className="btn btn-sm" type="button" disabled={busy} onClick={() => void run(async () => { await api(`/cashbox/income-items/${it.id}`, { nameAr: it.nameAr, accountCode: it.accountCode, active: !it.active }, { method: 'PUT' }); await income.reload(); })}>{it.active ? 'إيقاف' : 'تفعيل'}</button></td></tr>)}
                </tbody></table>
            </div>
          </section>
          )}
          {seesExpenses && (
          <section className="panel">
            <div className="panel-title"><span>اعتماد مصروفات الخزنة {!!expenses.data?.length && <span className="list-meta">{`(${expenses.data.length} معلّق)`}</span>}</span>
              <ExportButtons title="طلبات صرف الخزنة بانتظار الاعتماد" rows={expenses.data} columns={[
                { label: 'رقم الطلب', value: (r) => r.requestNumber }, { label: 'المستفيد', value: (r) => r.beneficiary }, { label: 'بند المصروف', value: (r) => `${r.expenseAccount} ${r.expenseAccountName}` },
                { label: 'السبب', value: (r) => r.reason }, { label: 'طلب بواسطة', value: (r) => r.requestedByName }, { label: 'وقت الطلب', value: (r) => fmtDT(r.requestedAt) },
                { label: 'المبلغ', type: 'money', total: true, value: (r) => r.amount }
              ]} /><button className="btn" type="button" onClick={() => void expenses.reload()}>تحديث</button></div>
            <p className="list-meta">لا يخرج مبلغ من الدرج إلا بعد اعتمادك. لا يمكنك اعتماد طلب أنشأته بنفسك.</p>
            {expenses.data && !expenses.data.length && <div className="tx-empty">لا توجد طلبات صرف بانتظار الاعتماد</div>}
            {expenses.data?.map((r) => (
              <div className="exp-card" key={r.id}>
                <div><b>{`${money(r.amount)} ج.م`}</b>{` · ${r.beneficiary} `}<span className="list-meta">{`· ${r.requestNumber} · ${r.expenseAccount} ${r.expenseAccountName}`}</span></div>
                <div className="list-meta">{`${r.doctorEmployeeId ? 'صرف مستحقات طبيب — يُخصم من كشف حسابه بعد الاعتماد · ' : ''}${r.reason} — طلب: ${r.requestedByName} · ${new Date(r.requestedAt).toLocaleString('ar-EG-u-nu-latn')}`}</div>
                <input aria-label="ملاحظة" placeholder="ملاحظة (إجبارية عند الرفض)" maxLength={500} value={notes[r.id] || ''} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                <div className="actions">
                  <button className="btn btn-primary" type="button" disabled={busy} onClick={() => decide(r.id, 'approve')}>اعتماد وصرف</button>
                  <button className="btn" type="button" disabled={busy} onClick={() => decide(r.id, 'reject')}>رفض</button>
                  {r.attachmentName && <button className="btn" type="button" onClick={() => void run(() => (window as unknown as { Treasury: { openAttachment(id: number): Promise<unknown> } }).Treasury.openAttachment(r.id))}>تنزيل المرفق</button>}
                </div>
              </div>
            ))}
          </section>
          )}
        </div>
        <div className="stack">
          <section className="panel">
            <div className="panel-title"><span>أتعاب الفريق الطبي المستحقة</span>
              <ExportButtons title="أتعاب الفريق الطبي المستحقة" rows={fees.data} columns={[
                { label: 'الاسم', value: (b) => b.fullName }, { label: 'المستحق', type: 'money', total: true, value: (b) => b.owed },
                { label: 'المصروف', type: 'money', total: true, value: (b) => b.paid }, { label: 'المتبقي', type: 'money', total: true, value: (b) => b.balance }
              ]} /><button className="btn" type="button" onClick={() => void fees.reload()}>تحديث</button></div>
            <p className="list-meta">تُستحق عند إتمام العملية الجراحية (حساب 2400) وتُصرف من هنا بقيد آلي.</p>
            {fees.data && !fees.data.length && <p className="list-meta">لا أتعاب مستحقة للفريق الطبي</p>}
            {fees.data?.map((b) => (
              <div className="tf-row" key={b.userId}>
                <div><strong translate="no">{b.fullName}</strong><div className="list-meta amt">{`المستحق ${money(b.owed)} · المصروف ${money(b.paid)} · المتبقي ${money(b.balance)}`}</div></div>
                {canManage && b.balance > 0 && (
                  <div className="tf-pay">
                    <input type="number" min={0.01} step="0.01" max={b.balance} aria-label="المبلغ" value={pay[b.userId]?.amount ?? String(b.balance)} onChange={(e) => setPay({ ...pay, [b.userId]: { ...pay[b.userId], amount: e.target.value } })} />
                    <select aria-label="طريقة الدفع" data-no-search value={pay[b.userId]?.method || 'cash'} onChange={(e) => setPay({ ...pay, [b.userId]: { ...pay[b.userId], method: e.target.value } })}><option value="cash">نقدي</option><option value="bank">بنك</option></select>
                    <button className="btn btn-primary" type="button" disabled={busy} onClick={() => payFee(b)}>صرف</button>
                  </div>
                )}
              </div>
            ))}
          </section>
          <section className="panel">
            <div className="panel-title"><span>إقفال الفترات المحاسبية</span>
              <ExportButtons title="إقفال الفترات المحاسبية" rows={periods.data} columns={[
                { label: 'الفترة', value: (p) => `${p.year}/${String(p.month).padStart(2, '0')}` }, { label: 'الحالة', tr: true, value: (p) => (p.status === 'closed' ? 'مقفلة' : 'أعيد فتحها') },
                { label: 'أقفلها', value: (p) => p.closedBy }, { label: 'أعاد فتحها', value: (p) => p.reopenedBy }, { label: 'سبب إعادة الفتح', value: (p) => p.reopenReason }
              ]} /></div>
            <p className="list-meta">الشهر المقفل لا يقبل أي قيد بتاريخه حتى يُعاد فتحه بسبب مكتوب.</p>
            {canManage && (
              <div className="field-row">
                <div className="field"><label htmlFor="p-month">الشهر</label><input id="p-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></div>
                <div className="field end"><button className="btn btn-primary" type="button" disabled={busy} onClick={() => { if (!month) { setError('اختر الشهر'); return; } const [y, m] = month.split('-').map(Number); closeMonth(y, m, month, true); }}>إقفال الشهر</button></div>
              </div>
            )}
            {periods.data && !periods.data.length && <p className="list-meta">لم تُقفل أي فترة بعد</p>}
            {periods.data?.map((p) => {
              const label = `${p.year}/${String(p.month).padStart(2, '0')}`;
              const closed = p.status === 'closed';
              return (
                <div className="p-row" key={label}>
                  <div><strong><bdi>{label}</bdi></strong> <span className={`fin-state ${closed ? 'bad' : 'ok'}`}>{closed ? 'مقفلة' : 'أعيد فتحها'}</span>
                    <div className="list-meta">{closed ? `أقفلها ${p.closedBy || ''}` : `أعاد فتحها ${p.reopenedBy || ''}: ${p.reopenReason || ''}`}</div></div>
                  {canManage && <button className="btn" type="button" disabled={busy} onClick={() => (closed ? reopen(p.year, p.month) : closeMonth(p.year, p.month, label, false))}>{closed ? 'إعادة فتح' : 'إقفال مرة أخرى'}</button>}
                </div>
              );
            })}
          </section>
          <section className="panel">
            <h2>كشف حساب</h2>
            <form className="field-row" onSubmit={(e) => { e.preventDefault(); showStatement(); }}>
              <div className="field"><label htmlFor="st-code">كود الحساب</label><input id="st-code" placeholder="1100" value={stmt.code} onChange={(e) => setStmt({ ...stmt, code: e.target.value })} /></div>
              <div className="field end"><button className="btn" type="submit" disabled={busy}>عرض</button></div>
            </form>
            <div className="scroll s240">
              <table data-export-title={stmt.code ? `كشف حساب ${stmt.code}` : 'كشف حساب'}><thead><tr><th>تاريخ</th><th>قيد</th><th>مدين</th><th>دائن</th><th>رصيد</th></tr></thead>
                <tbody>
                  {stmt.rows && !stmt.rows.length && <tr><td colSpan={5}>لا حركات</td></tr>}
                  {stmt.rows?.map((l, i) => <tr key={i}><td>{String(l.entryDate).slice(0, 10)}</td><td><bdi>{l.entryNumber}</bdi></td><td className="num">{money(l.debit)}</td><td className="num">{money(l.credit)}</td><td className="num">{money(l.balance)}</td></tr>)}
                </tbody></table>
            </div>
          </section>
          <section className="panel">
            <div className="panel-title"><span>آخر القيود</span><button className="btn" type="button" onClick={() => void journals.reload()}>تحديث</button></div>
            <div className="scroll s200">
              <table><thead><tr><th>رقم</th><th>تاريخ</th><th>وصف</th></tr></thead>
                <tbody>{journals.data?.map((j) => (
                  <Fragment key={j.id}>
                    <tr className="clickable" tabIndex={0} aria-expanded={openJ?.id === j.id} onClick={() => openJournal(j.id)} onKeyDown={(e) => { if (e.key === 'Enter') openJournal(j.id); }}><td><bdi>{j.entryNumber}</bdi></td><td>{String(j.entryDate).slice(0, 10)}</td><td>{j.description || ''}</td></tr>
                    {openJ?.id === j.id && <tr className="j-lines"><td colSpan={3}>
                      {openJ.lines.map((l, i) => <div key={i}>{`${l.accountCode} ${l.accountName}: مدين ${l.debit} / دائن ${l.credit}`}</div>)}
                      {openJ.reversalOf && <div className="list-meta">{tx('هذا القيد يعكس قيداً سابقاً')}</div>}
                      {openJ.reversedBy && <div className="list-meta"><span>{tx('معكوس بالقيد')}</span> <bdi>{openJ.reversedBy.entry_number}</bdi></div>}
                      {canManage && !openJ.reversedBy && (!openJ.referenceType || openJ.referenceType === 'manual') && (
                        <div className="actions"><button className="btn btn-sm" type="button" disabled={busy} onClick={() => reverseJournal(openJ)}>عكس القيد</button></div>
                      )}
                    </td></tr>}
                  </Fragment>
                ))}</tbody></table>
            </div>
          </section>
        </div>
      </div>
      <FinReports />
    </div>
  );
}
