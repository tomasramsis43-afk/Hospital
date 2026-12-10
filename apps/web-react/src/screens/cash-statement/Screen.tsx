import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, editRecord, hasRole, lang, print, session } from '../../lib/legacy';
import { runExport } from '../../components/ExportButtons';
import { useT } from '../../lib/hooks';
import { html, raw } from '../../lib/html';
import { Segmented } from '../../components/Segmented';

type Line = {
  entryId: number; entryNumber?: string; entryDate: string; createdAt: string; category: string; method?: string; reference?: string; referenceId?: number;
  shiftId?: number; party?: string; description?: string; mrn?: string; item?: string; clinic?: string; doctor?: string; receiptNumber?: string;
  bookReceiptNumber?: string; actor?: string; approver?: string; debit?: string; credit?: string; balance: string; attachmentName?: string;
};
type Group = { name: string; count: number; total: number };
type Statement = {
  from?: string; to?: string; openingBalance: string; closingBalance: string; lines: Line[]; totals: Record<string, number>;
  reconciliation: { drawer: string; difference: number; ledger: string; firstFloat: string };
  variances: Array<{ name: string; shortages: number; surpluses: number; net: number }>; byMethod: Group[]; byClinic: Group[]; byCashier: Group[];
};
type Operation = { type: string; shiftId?: number; createdAt: string; reference?: string; counterparty?: string; mrn?: string; description?: string; method?: string; actorName?: string; approverName?: string; status: string; flow?: string; amount: string };
type Entry = { entryNumber: string; lines: Array<{ code: string; name: string; debit?: string; credit?: string }>; history: Array<{ at: string; action: string; actor?: string }> };
type Tab = 'statement' | 'analysis' | 'operations';
type Side = { title: string; body: ReactNode; buttons: Array<[string, () => unknown]> };
type Treasury = { money(v: unknown): string; printShiftReport(id: number): Promise<unknown>; openAttachment(id: number): Promise<unknown> };

const treasury = () => (window as unknown as { Treasury: Treasury }).Treasury;
const money = (v: unknown) => treasury().money(v);
const CATEGORIES = ['invoices', 'otherIncome', 'refunds', 'expenses', 'deposits', 'variances', 'other'];
const OPS = ['invoice_payment', 'other_income', 'cash_expense', 'cash_deposit', 'shift'];
const join = (...parts: unknown[]) => parts.filter(Boolean).join(' · ');
const amount = (v: unknown) => (Number(v) ? money(v) : '');
const locale = () => (lang() === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB');
const localDate = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const time = (d: string) => new Date(d).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
const dateTime = (d: string | Date) => new Date(d).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' });
type PrintParts = {
  letterhead(o: { title: string; titleEn?: string; number?: string; lines?: string[]; qr?: string }): string;
  docFooter(notes: string[], code?: string): string;
  signatures(list: Array<string | { label: string; stamp?: boolean }>): string;
};
/** Shared A4 document parts from print.js: letterhead (hospital profile from Settings), signatures, footer. */
const printParts = () => (window as unknown as { HospitalPrint: { parts: PrintParts } }).HospitalPrint.parts;
const flows = (d: Statement) => Object.values(d.totals).reduce((f, v) => { const n = Number(v) || 0; if (n > 0) f.in += n; else f.out -= n; f.net += n; return f; }, { in: 0, out: 0, net: 0 });
function range(name: string): [string, string] {
  const today = new Date();
  const day = new Date(today);
  if (name === 'yesterday') day.setDate(day.getDate() - 1);
  return [localDate(name === 'month' ? new Date(today.getFullYear(), today.getMonth(), 1) : day), localDate(day)];
}
function groupLines(lines: Line[], category: string, field: keyof Line, side: 'debit' | 'credit'): Group[] {
  const groups = new Map<string, Group>();
  for (const l of lines.filter((x) => x.category === category)) {
    const name = String(l[field] || '');
    const g = groups.get(name) || { name, count: 0, total: 0 };
    g.count += 1;
    g.total = Math.round((g.total + Number(l[side] || 0)) * 100) / 100;
    groups.set(name, g);
  }
  return [...groups.values()].sort((a, b) => b.total - a.total);
}

type T = (k: string) => string;
function Table({ t, head, empty, children }: { t: T; head: Array<[string, string?]>; empty: string; children: ReactNode[] }) {
  if (!children.length) return empty ? <p className="muted">{empty}</p> : null;
  return <table><thead><tr>{head.map(([k, cls]) => <th key={k} className={cls}>{t(k)}</th>)}</tr></thead><tbody>{children}</tbody></table>;
}
const Sub = ({ v }: { v?: unknown }) => (v ? <small>{String(v)}</small> : null);

function Summary({ t, data, from, to }: { t: T; data: Statement; from: string; to: string }) {
  const [before, setBefore] = useState<ReturnType<typeof flows> | null>(null);
  useEffect(() => {
    const a = Date.parse(from), b = Date.parse(to), day = 86400000;
    if (!a || !b) return;
    const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    let live = true;
    api<Statement>(`/cashbox/statement?${new URLSearchParams({ from: iso(a - (b - a) - day), to: iso(a - day) })}`).then(flows).catch(() => null).then((v) => { if (live) setBefore(v); });
    return () => { live = false; };
  }, [from, to]);
  const r = data.reconciliation;
  const now = flows(data);
  const ar = lang() === 'ar';
  return (
    <section className="panel" aria-live="polite">
      <div className="balance"><span>{t('drawerNow')}</span><strong>{money(r.drawer)}</strong>
        <span className={r.difference ? 'mismatch' : 'match'}>{r.difference ? `${t('mismatch')} ${money(r.difference)}` : t('match')}</span></div>
      <small className="muted">{t('ledger')} <bdi>{money(r.ledger)}</bdi> + {t('firstFloat')} <bdi>{money(r.firstFloat)}</bdi></small>
      <div className="flow-cards">
        {([['in', 'الداخل', 'Money in'], ['out', 'الخارج', 'Money out'], ['net', 'الصافي', 'Net']] as const).map(([k, a, e]) => (
          <div className="flow-card" key={k}><div className="muted">{ar ? a : e}</div><strong><bdi>{money(now[k])}</bdi></strong>
            <small className="muted">{before ? `${ar ? 'الفترة السابقة' : 'Previous period'}: ${money(before[k])}` : ''}</small></div>
        ))}
      </div>
      <div className="equation">
        <div className="term"><span>{t('opening')}</span><b>{money(data.openingBalance)}</b></div>
        {CATEGORIES.filter((k) => data.totals[k]).map((k) => {
          const v = data.totals[k];
          return <span className="eq-part" key={k}><span className="sign">{v > 0 ? '+' : '−'}</span><div className={`term ${v > 0 ? 'in' : 'out'}`}><span>{t(`cat.${k}`)}</span><b>{money(Math.abs(v))}</b></div></span>;
        })}
        <span className="sign">=</span>
        <div className="term total"><span>{t('closing')}</span><b>{money(data.closingBalance)}</b></div>
      </div>
    </section>
  );
}

function Bars({ list, label, t, title }: { list: Group[]; label(n: string): string; t: T; title: string }) {
  const max = Math.max(1, ...list.map((x) => Math.abs(x.total)));
  return (
    <section><h2>{title}</h2>
      <Table t={t} head={[['name'], ['count', 'num'], ['amount', 'num']]} empty={t('empty')}>
        {list.map((g) => <tr key={g.name}><td>{label(g.name)}<div className="bar" style={{ inlineSize: `${Math.round(Math.abs(g.total) / max * 100)}%` }} /></td><td className="num">{g.count}</td><td className="num">{money(g.total)}</td></tr>)}
      </Table>
    </section>
  );
}

function Analysis({ t, data }: { t: T; data: Statement }) {
  const ar = lang() === 'ar';
  const alerts: string[] = [];
  const r = data.reconciliation;
  if (r.difference) alerts.push(ar ? `نقدية الأدراج لا تطابق الدفاتر بفرق ${money(r.difference)}` : `Drawers differ from the books by ${money(r.difference)}`);
  for (const v of data.variances) if (v.shortages >= 2) alerts.push(ar ? `عجز متكرر: ${v.name} (${v.shortages} مرات، الصافي ${money(v.net)})` : `Repeated shortage: ${v.name} (${v.shortages}, net ${money(v.net)})`);
  for (const g of groupLines(data.lines, 'refunds', 'actor', 'credit')) if (g.count >= 3) alerts.push(ar ? `مرتجعات متكررة: ${g.name || '—'} (${g.count} بمبلغ ${money(g.total)})` : `Frequent refunds: ${g.name || '—'} (${g.count}, ${money(g.total)})`);
  return (
    <>
      <section><h2>{ar ? 'تنبيهات رقابية' : 'Control alerts'}</h2>
        {alerts.length ? <ul>{alerts.map((a) => <li key={a} className="out">{a}</li>)}</ul> : <p className="muted">{ar ? 'لا توجد تنبيهات في هذه الفترة.' : 'No alerts in this period.'}</p>}
      </section>
      <div className="breakdown">
        <Bars t={t} title={ar ? 'تحصيل الفواتير حسب الطبيب' : 'Invoice collections by doctor'} list={groupLines(data.lines, 'invoices', 'doctor', 'debit')} label={(n) => n || '—'} />
        <Bars t={t} title={ar ? 'المصروفات حسب البند' : 'Expenses by item'} list={groupLines(data.lines, 'expenses', 'item', 'credit')} label={(n) => n || '—'} />
        <Bars t={t} title={t('byMethod')} list={data.byMethod} label={(n) => t(`method.${n}`)} />
        <Bars t={t} title={t('byClinic')} list={data.byClinic} label={(n) => n || t('noClinic')} />
        <Bars t={t} title={t('byCashier')} list={data.byCashier} label={(n) => n || '—'} />
        <section><h2>{t('varianceByCashier')}</h2>
          <Table t={t} head={[['name'], ['shortages', 'num'], ['surpluses', 'num'], ['net', 'num']]} empty={t('noVariance')}>
            {data.variances.map((v) => <tr key={v.name}><td>{v.name}</td><td className="num">{v.shortages}</td><td className="num">{v.surpluses}</td><td className={`num ${v.net < 0 ? 'out' : 'in'}`}>{money(v.net)}</td></tr>)}
          </Table>
        </section>
      </div>
    </>
  );
}

const activate = (fn: () => void) => ({ tabIndex: 0, className: 'line', onClick: fn, onKeyDown: (e: { key: string }) => { if (e.key === 'Enter') fn(); } });

export function Screen() {
  const t0 = useT();
  const t: T = useCallback((k: string) => t0(`cs.${k}`), [t0]);
  const [tab, setTab] = useState<Tab>('statement');
  const [[from, to], setRange] = useState(() => range('month'));
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [method, setMethod] = useState('');
  const [data, setData] = useState<Statement | null>(null);
  const [ops, setOps] = useState<Operation[]>([]);
  const [canStatement, setCanStatement] = useState(true);
  const [error, setError] = useState('');
  const [side, setSide] = useState<Side | null>(null);
  const sideRef = useRef<HTMLDialogElement>(null);
  const canLimits = hasRole('accountant', 'financial_director');

  useEffect(() => { const id = setTimeout(() => setQuery(q.trim()), 250); return () => clearTimeout(id); }, [q]);
  useEffect(() => {
    let live = true;
    (async () => {
      setError('');
      if (canStatement) {
        try {
          const d = await api<Statement>(`/cashbox/statement?${new URLSearchParams({ from, to })}`);
          if (live) setData(d);
        } catch (err) {
          if ((err as { status?: number }).status !== 403) throw err;
          if (live) { setCanStatement(false); setData(null); setTab('operations'); }
          return;
        }
      }
      if (tab === 'operations') {
        const p = new URLSearchParams({ from, to, limit: '500' });
        if (kind) p.set('type', kind);
        if (method) p.set('method', method);
        if (query) p.set('q', query);
        const list = await api<Operation[]>(`/cashbox/operations?${p}`);
        if (live) setOps(list);
      }
    })().catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [from, to, tab, canStatement, ...(tab === 'operations' ? [kind, method, query] : ['', '', ''])]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (side) sideRef.current?.showModal(); else sideRef.current?.close(); }, [side]);

  const visible = (data?.lines || []).filter((l) => (!query || Object.values(l).some((v) => String(v ?? '').toLowerCase().includes(query.toLowerCase())))
    && (!kind || l.category === kind) && (!method || l.method === method));
  const fail = (e: unknown) => { setSide(null); setError((e as Error).message); };

  const printVoucher = (l: Line) => {
    const { letterhead, docFooter, signatures } = printParts();
    const row = (k: string, v: unknown) => (v ? html`<tr><th style="width:28%">${k}</th><td><bdi>${v}</bdi></td></tr>` : '');
    const no = l.reference || l.entryNumber;
    print('openPrintWindow', no,
      letterhead({ title: l.debit ? 'سند قبض' : 'سند صرف', titleEn: l.debit ? 'Receipt Voucher' : 'Payment Voucher', number: no,
        lines: [html`${dateTime(l.createdAt)}`, 'نسخة'], qr: [no, money(l.debit || l.credit)].filter(Boolean).join('|') })
      + html`<div class="sum" style="width:260px;margin-bottom:12px;margin-inline-start:auto"><div class="due"><span>المبلغ</span><b>${money(l.debit || l.credit)} <small>ج.م</small></b></div></div>`
      + html`<div class="box words" style="margin-bottom:12px"><h3>المبلغ بالحروف</h3><div>${String(print('amountInWords', l.debit || l.credit))}</div></div>`
      + '<table class="t">' + row('المرجع', l.reference) + row('رقم الإيصال', l.receiptNumber)
      + row('السند الدفتري', l.bookReceiptNumber) + row('الطرف', join(l.party, l.mrn)) + row('البيان', l.item || l.description)
      + row('العيادة / الطبيب', join(l.clinic, l.doctor)) + row('المنفذ', l.actor) + row('المعتمد', l.approver) + '</table>'
      + signatures([l.debit ? 'المستلم' : 'أمين الخزنة', { label: 'الختم', stamp: true }, l.debit ? 'المسدد' : 'المستلم'])
      + docFooter([html`طبعه ${session().user?.fullName || ''}`], no));
  };
  const printStatement = () => {
    if (!data) return;
    const { letterhead, docFooter, signatures } = printParts();
    const totalIn = visible.reduce((sum, l) => sum + Number(l.debit || 0), 0);
    const totalOut = visible.reduce((sum, l) => sum + Number(l.credit || 0), 0);
    const rows = visible.map((l) => html`<tr><td class="nowrap"><bdi>${l.entryDate}</bdi><br>${time(l.createdAt)}</td><td><bdi>${l.reference || l.entryNumber}</bdi></td>
      <td>${join(l.party, l.item) || l.description}</td><td>${l.actor || ''}</td><td class="num">${amount(l.debit)}</td><td class="num">${amount(l.credit)}</td><td class="num strong">${money(l.balance)}</td></tr>`).join('');
    const totals = CATEGORIES.filter((k) => data.totals[k]).map((k) => html`<span>${t(`cat.${k}`)}</span><span class="num">${money(data.totals[k])}</span>`).join('');
    const card = (label: string, value: unknown, strong = false) => html`<div class="box"${raw(strong ? ' style="background:#0A63D1;border-color:#0A63D1;color:#fff"' : '')}><div style="font-size:11.5px">${label}</div><div style="font-size:17px;font-weight:700"><bdi>${money(value)}</bdi> <small style="font-size:10px">ج.م</small></div></div>`;
    print('openPrintWindow', 'كشف حساب الخزنة',
      letterhead({ title: 'كشف حساب الخزنة', titleEn: 'Cash Statement · 1100', lines: [html`الفترة: <bdi>${data.from || ''}</bdi> إلى <bdi>${data.to || ''}</bdi>`] })
      + '<section style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:10px">'
      + card('رصيد أول المدة', data.openingBalance) + card('إجمالي الوارد', totalIn) + card('إجمالي الصادر', totalOut) + card('رصيد آخر المدة', data.closingBalance, true) + '</section>'
      + (totals ? `<div class="box" style="margin-bottom:10px"><h3>الحركة حسب النوع</h3><div class="kv" style="grid-template-columns:repeat(4,auto 1fr)">${totals}</div></div>` : '')
      + `<table class="t"><thead><tr><th style="width:12%">التاريخ</th><th style="width:13%">المرجع</th><th>الطرف والبيان</th><th style="width:12%">المنفذ</th><th style="width:11%" class="num">وارد</th><th style="width:11%" class="num">صادر</th><th style="width:12%" class="num">الرصيد</th></tr></thead><tbody>${rows}</tbody>`
      + html`<tfoot><tr><th colspan="4">الإجمالي</th><th class="num">${money(totalIn)}</th><th class="num">${money(totalOut)}</th><th class="num">${money(data.closingBalance)}</th></tr></tfoot></table>`
      + signatures(['أمين الخزنة', 'المحاسب', 'المدير المالي'])
      + docFooter([html`طبعه ${session().user?.fullName || ''}`, 'تقرير سري — للاستخدام الداخلي فقط']));
  };
  const exportExcel = () => {
    if (!data) return;
    const cols = ['date', 'time', 'type', 'reference', 'receipt', 'book', 'party', 'details', 'clinic', 'doctor', 'payMethod', 'by', 'approvedBy', 'shift'].map((k) => ({ label: t(k) }));
    const n = (label: string, total?: boolean) => ({ label: t(label), type: 'money' as const, total });
    runExport('excel', {
      title: t('title'), filename: `cash-statement-${data.from}-${data.to}`,
      meta: [[t('from'), data.from], [t('to'), data.to], ['رصيد أول المدة', money(data.openingBalance)], ['رصيد آخر المدة', money(data.closingBalance)]],
      columns: [...cols, n('debit', true), n('credit', true), n('balance')],
      rows: visible.map((l) => [l.entryDate, time(l.createdAt), t(`cat.${l.category}`), l.reference, l.receiptNumber, l.bookReceiptNumber,
        l.party, l.item || l.description, l.clinic, l.doctor, l.method && t(`method.${l.method}`), l.actor, l.approver, l.shiftId, l.debit, l.credit, l.balance])
    });
  };
  const editLimits = async () => {
    const current = await api<Record<string, number>>('/cashbox/settings');
    const field = (key: string, label: string) => ({ key, label: t(label), type: 'number', min: 0, required: true });
    await editRecord({ title: t('limits'), values: current, fields: [field('drawerMax', 'drawerMax'), field('directorApprovalAbove', 'directorAbove')], save: (v) => api('/cashbox/settings', v, { method: 'PUT' }) });
  };
  const openLine = async (l: Line) => {
    const entry = await api<Entry>(`/cashbox/statement/entries/${l.entryId}`);
    const pairs: Array<[string, unknown]> = [
      ['amount', money(l.debit || l.credit)], ['time', dateTime(l.createdAt)], ['reference', l.reference], ['receipt', l.receiptNumber],
      ['book', l.bookReceiptNumber], ['party', join(l.party, l.mrn)], ['details', l.item], ['clinic', join(l.clinic, l.doctor)],
      ['payMethod', l.method && t(`method.${l.method}`)], ['by', l.actor], ['approvedBy', l.approver], ['shift', l.shiftId]
    ];
    const buttons: Side['buttons'] = [[t('printVoucher'), () => printVoucher(l)]];
    if (l.shiftId) buttons.push([t('shiftReport'), () => treasury().printShiftReport(Number(l.shiftId))]);
    if (l.attachmentName) buttons.push([t('attachment'), () => treasury().openAttachment(Number(l.referenceId))]);
    setSide({
      title: t(`cat.${l.category}`), buttons,
      body: <>
        <dl>{pairs.filter(([, v]) => v).map(([k, v]) => <div key={k} className="dl-row"><dt>{t(k)}</dt><dd><bdi>{String(v)}</bdi></dd></div>)}</dl>
        <h3>{t('journal')} <bdi>{entry.entryNumber}</bdi></h3>
        <Table t={t} head={[['account'], ['debit', 'num'], ['credit', 'num']]} empty="">
          {entry.lines.map((x, i) => <tr key={i}><td>{`${x.code} ${x.name}`}</td><td className="num">{amount(x.debit)}</td><td className="num">{amount(x.credit)}</td></tr>)}
        </Table>
        <h3>{t('history')}</h3>
        <Table t={t} head={[['time'], ['action'], ['by']]} empty={t('empty')}>
          {entry.history.map((h, i) => <tr key={i}><td>{dateTime(h.at)}</td><td><bdi>{h.action}</bdi></td><td>{h.actor || ''}</td></tr>)}
        </Table>
      </>
    });
  };

  const statement = () => {
    if (!data) return <p className="muted">…</p>;
    const dayEnd = new Map(data.lines.map((l) => [l.entryDate, l.balance]));
    const daySum = (d: string, s: 'debit' | 'credit') => data.lines.reduce((sum, l) => (l.entryDate === d ? sum + (Number(l[s]) || 0) : sum), 0);
    const rows: ReactNode[] = [];
    let day = '';
    for (const l of visible) {
      if (l.entryDate !== day) {
        day = l.entryDate;
        rows.push(<tr className="day" key={`d-${day}`}><td colSpan={6}>{new Date(`${day}T00:00`).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })}</td>
          <td className="num"><span className="in">{`+${money(daySum(day, 'debit'))}`}</span> <span className="out">{`−${money(daySum(day, 'credit'))}`}</span></td><td className="num">{money(dayEnd.get(day))}</td></tr>);
      }
      rows.push(
        <tr key={l.entryId} {...activate(() => void openLine(l).catch(fail))}>
          <td>{time(l.createdAt)}</td>
          <td>{t(`cat.${l.category}`)}<Sub v={join(l.reference, l.shiftId && `${t('shift')} ${l.shiftId}`)} /></td>
          <td>{l.party || l.description}<Sub v={l.mrn} /></td>
          <td>{l.item || ''}<Sub v={join(l.clinic, l.doctor)} /></td>
          <td><bdi>{l.receiptNumber || ''}</bdi><Sub v={l.bookReceiptNumber && `${t('book')} ${l.bookReceiptNumber}`} /></td>
          <td>{l.actor || ''}<Sub v={l.approver && `${t('approvedBy')} ${l.approver}`} /></td>
          <td className={`num ${Number(l.debit) ? 'in' : 'out'}`}>{Number(l.debit) ? `+${money(l.debit)}` : `−${money(l.credit)}`}</td>
          <td className="num">{money(l.balance)}</td>
        </tr>
      );
    }
    return <Table t={t} head={[['time'], ['type'], ['party'], ['details'], ['receipt'], ['by'], ['amount', 'num'], ['balance', 'num']]} empty={t('empty')}>{rows}</Table>;
  };
  const operations = () => (
    <>
      <Table t={t} head={[['time'], ['type'], ['party'], ['details'], ['payMethod'], ['by'], ['statusHead'], ['amount', 'num']]} empty={t('empty')}>
        {ops.map((o, i) => (
          <tr key={i} {...(o.type === 'shift' ? activate(() => void treasury().printShiftReport(Number(o.shiftId)).catch(fail)) : {})}>
            <td>{dateTime(o.createdAt)}</td><td>{t(`op.${o.type}`)}<Sub v={o.reference} /></td>
            <td>{o.counterparty || ''}<Sub v={o.mrn} /></td><td>{o.description || ''}</td>
            <td>{o.method ? t(`method.${o.method}`) : ''}</td><td>{o.actorName || ''}<Sub v={o.approverName && `${t('approvedBy')} ${o.approverName}`} /></td>
            <td>{t(`status.${o.status}`)}</td>
            <td className={`num ${o.flow === 'in' ? 'in' : o.flow === 'out' ? 'out' : ''}`}>{`${o.flow === 'in' ? '+' : o.flow === 'out' ? '−' : ''}${amount(o.amount)}`}</td>
          </tr>
        ))}
      </Table>
      {ops.length === 500 && <p className="muted">{t('truncated')}</p>}
    </>
  );
  const pickTab = (v: Tab) => { setTab(v); setKind(''); setMethod(''); };
  const tabs: Array<[Tab, string]> = canStatement ? [['statement', t('tab.statement')], ['analysis', t('tab.analysis')], ['operations', t('tab.operations')]] : [['operations', t('tab.operations')]];

  return (
    <div className="cs">
      <div className="head-row">
        <h1>{t('title')}</h1>
        <div className="actions">
          {canLimits && <button className="btn" type="button" onClick={() => void editLimits().catch(fail)}>{t('limits')}</button>}
          {canStatement && <button className="btn" type="button" onClick={exportExcel}>{t('export')}</button>}
          {canStatement && <button className="btn btn-primary" type="button" onClick={printStatement}>{t('print')}</button>}
        </div>
      </div>
      {error && <p className="message error" role="alert">{error}</p>}
      {data && <Summary t={t} data={data} from={from} to={to} />}
      <section className="panel">
        <div className="tool-row">
          <Segmented label={t('title')} value={tab} options={tabs} onChange={pickTab} />
          <div className="actions">
            {['today', 'yesterday', 'month'].map((r) => <button key={r} className="btn" type="button" onClick={() => setRange(range(r))}>{t(r)}</button>)}
            <label htmlFor="cs-from">{t('from')}</label><input id="cs-from" type="date" value={from} onChange={(e) => setRange([e.target.value, to])} />
            <label htmlFor="cs-to">{t('to')}</label><input id="cs-to" type="date" value={to} onChange={(e) => setRange([from, e.target.value])} />
          </div>
        </div>
        {tab !== 'analysis' && (
          <div className="actions filters">
            <input type="search" aria-label={t('search')} placeholder={t('search')} value={q} onChange={(e) => setQ(e.target.value)} />
            <select aria-label={t('allKinds')} value={kind} onChange={(e) => setKind(e.target.value)} data-no-search>
              <option value="">{t('allKinds')}</option>
              {(tab === 'operations' ? OPS : CATEGORIES).map((k) => <option key={k} value={k}>{t(`${tab === 'operations' ? 'op' : 'cat'}.${k}`)}</option>)}
            </select>
            <select aria-label={t('allMethods')} value={method} onChange={(e) => setMethod(e.target.value)} data-no-search>
              <option value="">{t('allMethods')}</option>
              {['cash', 'card', 'transfer'].map((m) => <option key={m} value={m}>{t(`method.${m}`)}</option>)}
            </select>
          </div>
        )}
        <div className="scroll">{tab === 'operations' ? operations() : !data ? <p className="muted">…</p> : tab === 'analysis' ? <Analysis t={t} data={data} /> : statement()}</div>
      </section>
      <dialog className="side" ref={sideRef} onClose={() => setSide(null)} aria-labelledby="cs-side-title">
        {side && <>
          <div className="head-row"><h2 id="cs-side-title">{side.title}</h2><button className="btn" type="button" onClick={() => setSide(null)}>{t('close')}</button></div>
          {side.body}
          <div className="actions side-actions">{side.buttons.map(([label, fn]) => <button key={label} className="btn" type="button" onClick={() => Promise.resolve().then(fn).catch(fail)}>{label}</button>)}</div>
        </>}
      </dialog>
    </div>
  );
}
