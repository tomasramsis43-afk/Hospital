import { useState } from 'react';
import { api, type ExportSpec } from '../../lib/legacy';
import { runExport } from '../../components/ExportButtons';
import { useLoad } from '../../lib/hooks';
import { date, money, SERVICE_CATEGORIES } from '../../lib/format';

type ContractRef = { id: number; companyName: string; contractNumber: string };
type Line = { date: string; invoiceNumber: string; description: string; category: string; quantity: number; total: string; companyShare: string; hospitalShare: string; patientShare: string };
type Sums = { total: string; company: string; hospital: string; patient: string };
type PatientBlock = Sums & { patientId: number; name: string; mrn?: string; membershipNumber?: string | null; invoices: number; lines: Line[] };
type Statement = {
  contract: ContractRef & { coveragePercent?: number; hospitalSharePercent?: number };
  from: string | null; to: string | null;
  summary: Sums & { invoices: number; patients: number; paid: string };
  byCategory: Array<Sums & { category: string; lines: number }>;
  patients: PatientBlock[];
};

const CAT = Object.fromEntries(SERVICE_CATEGORIES);
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
const monthStart = () => `${today().slice(0, 8)}01`;

/**
 * كشف حساب التعاقد: every patient billed under one contract in a period, each service with its department
 * and the company / hospital / patient shares, for sending to the contracted party (PDF or Excel).
 */
export function ContractStatement({ contracts }: { contracts: ContractRef[] }) {
  const [id, setId] = useState('');
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [query, setQuery] = useState('');
  const st = useLoad(() => {
    if (!query) return Promise.resolve(null);
    const [cid, f, t] = query.split('|');
    const q = new URLSearchParams(); if (f) q.set('from', f); if (t) q.set('to', t);
    return api<Statement>(`/contracts/${cid}/statement?${q}`);
  }, query);
  const s = st.data;
  const show = () => { const next = `${id}|${from}|${to}`; if (next === query) void st.reload(); else setQuery(next); };

  const spec = (): ExportSpec | null => (!s ? null : {
    title: `كشف حساب ${s.contract.companyName}`,
    subtitle: `من ${s.from || 'البداية'} إلى ${s.to || 'اليوم'}`,
    filename: `contract-statement-${s.contract.contractNumber}-${s.from || 'start'}-${s.to || 'today'}`,
    meta: [
      ['الجهة المتعاقدة', s.contract.companyName], ['رقم العقد', s.contract.contractNumber],
      ['عدد المرضى', s.summary.patients], ['عدد الفواتير', s.summary.invoices],
      ['إجمالي الخدمات', money(s.summary.total)], ['على الجهة', money(s.summary.company)],
      ['على المستشفى', money(s.summary.hospital)], ['على المرضى', money(s.summary.patient)],
      ...s.byCategory.map((c): [string, string] => [`${CAT[c.category] || c.category} — على الجهة`, money(c.company)])
    ],
    columns: [{ label: 'التاريخ' }, { label: 'الفاتورة' }, { label: 'الخدمة' }, { label: 'القسم' }, { label: 'الكمية', type: 'number' },
      { label: 'القيمة', type: 'money', total: true }, { label: 'على الجهة', type: 'money', total: true },
      { label: 'على المستشفى', type: 'money', total: true }, { label: 'على المريض', type: 'money', total: true }],
    rows: s.patients.flatMap((p) => [
      { section: `${p.name}${p.mrn ? ` — ملف ${p.mrn}` : ''}${p.membershipNumber ? ` — عضوية ${p.membershipNumber}` : ''} — على الجهة ${money(p.company)} من ${money(p.total)}` },
      ...p.lines.map((l) => [date(l.date), l.invoiceNumber, l.description, CAT[l.category] || l.category, l.quantity, l.total, l.companyShare, l.hospitalShare, l.patientShare])
    ])
  });
  const doExport = (kind: 'pdf' | 'excel') => { const x = spec(); if (x) runExport(kind, x); };

  return (
    <section className="panel statement-panel">
      <div className="panel-title"><span>كشف حساب التعاقد</span></div>
      <div className="filters noprint">
        <label>العقد <select value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">اختر العقد</option>
          {contracts.map((c) => <option key={c.id} value={c.id}>{`${c.companyName} — ${c.contractNumber}`}</option>)}
        </select></label>
        <label>من <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>إلى <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <div className="actions">
          <button className="btn btn-primary" type="button" disabled={!id} onClick={show}>عرض</button>
          <button className="btn" type="button" disabled={!s?.patients.length} onClick={() => doExport('pdf')}>طباعة PDF</button>
          <button className="btn" type="button" disabled={!s?.patients.length} onClick={() => doExport('excel')}>تصدير Excel</button>
        </div>
      </div>
      {st.error && <p className="message error" role="alert">{st.error.message}</p>}
      {!s && !st.error && <p className="hint">اختر العقد والفترة ثم «عرض». يشمل الكشف الفواتير التي اعتمدتها الخزنة فقط.</p>}
      {s && (
        <>
          <div className="metrics">
            {([['عدد المرضى', String(s.summary.patients)], ['عدد الفواتير', String(s.summary.invoices)], ['إجمالي الخدمات', money(s.summary.total)],
              ['على الجهة', money(s.summary.company)], ['على المستشفى', money(s.summary.hospital)], ['على المرضى', money(s.summary.patient)]] as Array<[string, string]>)
              .map(([k, v]) => <div className="metric" key={k}><b className="num">{v}</b>{k}</div>)}
          </div>
          {s.byCategory.length > 0 && (
            <>
              <h3>حسب القسم</h3>
              <div className="table-wrap"><table className="plain-table" data-no-search data-no-export>
                <thead><tr><th>القسم</th><th>عدد البنود</th><th>القيمة</th><th>على الجهة</th><th>على المستشفى</th><th>على المرضى</th></tr></thead>
                <tbody>{s.byCategory.map((c) => (
                  <tr key={c.category}><td>{CAT[c.category] || c.category}</td><td className="num">{c.lines}</td><td className="num">{money(c.total)}</td>
                    <td className="num">{money(c.company)}</td><td className="num">{money(c.hospital)}</td><td className="num">{money(c.patient)}</td></tr>
                ))}</tbody>
              </table></div>
            </>
          )}
          <h3>المرضى والخدمات</h3>
          <div className="table-wrap"><table className="plain-table statement-table" data-no-search data-no-export>
            <thead><tr><th>التاريخ</th><th>الفاتورة</th><th>الخدمة</th><th>القسم</th><th>الكمية</th><th>القيمة</th><th>على الجهة</th><th>على المستشفى</th><th>على المريض</th></tr></thead>
            {s.patients.length ? s.patients.map((p) => (
              <tbody key={p.patientId}>
                <tr className="group-row"><th colSpan={9} scope="colgroup">
                  <bdi>{p.name}</bdi>
                  {p.mrn ? <span className="muted"> · ملف <bdi>{p.mrn}</bdi></span> : null}
                  {p.membershipNumber ? <span className="muted"> · عضوية <bdi>{p.membershipNumber}</bdi></span> : null}
                  <span className="muted"> · <bdi>{p.invoices}</bdi> فاتورة</span>
                </th></tr>
                {p.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="num">{date(l.date)}</td><td className="num">{l.invoiceNumber}</td><td>{l.description}</td><td>{CAT[l.category] || l.category}</td>
                    <td className="num">{l.quantity}</td><td className="num">{money(l.total)}</td><td className="num">{money(l.companyShare)}</td>
                    <td className="num">{money(l.hospitalShare)}</td><td className="num">{money(l.patientShare)}</td>
                  </tr>
                ))}
                <tr className="subtotal-row"><td colSpan={5}>{`إجمالي ${p.name}`}</td><td className="num">{money(p.total)}</td><td className="num">{money(p.company)}</td>
                  <td className="num">{money(p.hospital)}</td><td className="num">{money(p.patient)}</td></tr>
              </tbody>
            )) : <tbody><tr><td colSpan={9} className="empty">لا توجد فواتير معتمدة لهذا العقد في الفترة</td></tr></tbody>}
            {s.patients.length > 0 && (
              <tfoot><tr className="subtotal-row"><td colSpan={5}>الإجمالي</td><td className="num">{money(s.summary.total)}</td><td className="num">{money(s.summary.company)}</td>
                <td className="num">{money(s.summary.hospital)}</td><td className="num">{money(s.summary.patient)}</td></tr></tfoot>
            )}
          </table></div>
        </>
      )}
    </section>
  );
}
