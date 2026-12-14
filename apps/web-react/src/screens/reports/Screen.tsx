import { Fragment, useRef, useState } from 'react';
import { can, api, toast } from '../../lib/legacy';
import { useLoad } from '../../lib/hooks';
import { money } from '../../lib/format';

type Totals = { cases: number; cash: number; bank: number; credit: number };
type MoveRow = Totals & { voucher: string; center: string; department: string; service: string };
type Movement = { date: string; rows: MoveRow[]; totals: Totals };
type Revenue = { gross: number; discounts: number; credits?: number; net: number; collected: number; refunds: number; invoicesCount: number; shiftVariance: number; byMethod: Record<string, number> };
type Flow = { newPatients: number; visits: number; admissions: number; discharges: number };
type Occupancy = { total: number; occupied: number; available: number; occupancyRate: string | number };

const METHODS: Record<string, string> = { cash: 'نقدي', card: 'بطاقة', transfer: 'تحويل' };
const today = () => new Date().toLocaleDateString('en-CA');
const sum = (list: Totals[]) => list.reduce((t, r) => ({ cases: t.cases + r.cases, cash: t.cash + r.cash, bank: t.bank + r.bank, credit: t.credit + r.credit }), { cases: 0, cash: 0, bank: 0, credit: 0 });
const plain = (v: unknown) => Number(v || 0).toFixed(2);

function Stats({ items }: { items: Array<[string, unknown]> }) {
  return <div className="stat-grid">{items.map(([l, v]) => <div className="stat" key={l}>{l}<b>{String(v ?? '—')}</b></div>)}</div>;
}
function Nums({ t }: { t: Totals }) {
  return <><td className="num">{t.cases}</td><td className="num">{plain(t.cash)}</td><td className="num">{plain(t.bank)}</td><td className="num">{plain(t.credit)}</td></>;
}

export function Screen() {
  const [dmDate, setDmDate] = useState(today());
  const [revDate, setRevDate] = useState(today());
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [flowKey, setFlowKey] = useState(`${from}|${to}`);
  const box = useRef<HTMLDivElement>(null);

  const financial = can('report:financial');
  const mv = useLoad(() => (financial ? api<Movement>('/reports/daily-movement?date=' + dmDate) : Promise.resolve(null)), dmDate);
  const rev = useLoad(() => (financial ? api<Revenue>('/reports/daily-revenue?date=' + encodeURIComponent(revDate)) : Promise.resolve(null)), revDate);
  const flow = useLoad(() => {
    const [f, t] = flowKey.split('|');
    return api<Flow>(`/reports/patient-flow?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`);
  }, flowKey);
  const occ = useLoad(() => (financial ? api<Occupancy>('/reports/occupancy') : Promise.resolve(null)));
  const err = mv.error || rev.error || flow.error || occ.error;

  const groups = new Map<string, MoveRow[]>();
  for (const r of mv.data?.rows || []) { const k = `${r.voucher} — ${r.center}`; groups.set(k, [...(groups.get(k) || []), r]); }

  function printMovement() {
    const w = window.open('', '_blank');
    if (!w) { toast.error('اسمح بالنوافذ المنبثقة للطباعة'); return; }
    const dir = document.documentElement.dir;
    w.document.write(`<html dir="${dir}"><head><meta charset="utf-8"><style>body{font-family:Tahoma}table{width:100%;border-collapse:collapse}td,th{border:1px solid #999;padding:4px;font-size:12px}</style></head><body></body></html>`);
    const h = w.document.createElement('h2');
    h.textContent = `${document.querySelector('#dm-title')?.textContent || ''} — ${dmDate}`;
    w.document.body.append(h, w.document.importNode(box.current!.cloneNode(true), true));
    w.print();
  }

  const r = rev.data, f = flow.data, o = occ.data;
  return (
    <>
      <div className="page-header"><h1 className="page-title">التقارير</h1></div>
      {err && <p className="message error" role="alert">{err.message}</p>}

      {financial && (
      <section className="panel">
        <div className="panel-title"><span id="dm-title">حركة النقدية والآجل خلال يوم</span><button className="btn" type="button" onClick={printMovement} disabled={!mv.data?.rows.length}>طباعة</button></div>
        <div className="toolbar-row"><div className="field"><label htmlFor="dm-date">التاريخ</label><input id="dm-date" type="date" value={dmDate} onChange={(e) => setDmDate(e.target.value)} /></div></div>
        <div className="table-wrap" ref={box}>
          {mv.data?.rows.length ? (
            <table className="plain-table" data-no-search>
              <thead><tr><th>نوع السند</th><th>مركز التكلفة</th><th>القسم</th><th>الإجراء</th><th>عدد الحالات</th><th>إيراد نقدي</th><th>بطاقة/تحويل</th><th>آجل</th></tr></thead>
              <tbody>
                {[...groups].map(([name, list]) => (
                  <Fragment key={name}>
                    {list.map((x, i) => <tr key={i}><td>{x.voucher}</td><td>{x.center}</td><td>{x.department}</td><td>{x.service}</td><Nums t={x} /></tr>)}
                    <tr className="subtotal"><td colSpan={4}>{`إجمالي ${name}`}</td><Nums t={sum(list)} /></tr>
                  </Fragment>
                ))}
                <tr className="grand-total"><td colSpan={4}>الإجمالي العام</td><Nums t={mv.data.totals} /></tr>
              </tbody>
            </table>
          ) : <div className="empty">لا توجد حركة في هذا اليوم</div>}
        </div>
      </section>
      )}

      {financial && (
      <section className="panel">
        <div className="panel-title"><span>الإيرادات اليومية</span></div>
        <div className="toolbar-row">
          <div className="field"><label htmlFor="rev-date">اليوم (القاهرة)</label><input id="rev-date" type="date" value={revDate} onChange={(e) => setRevDate(e.target.value)} /></div>
          <button className="btn btn-primary" type="button" onClick={() => void rev.reload()}>تحديث</button>
        </div>
        {r && <Stats items={[['إجمالي قبل الخصم', money(r.gross)], ['الخصومات', money(r.discounts)], ['المرتجع (إشعارات دائنة)', money(r.credits ?? 0)], ['صافي الفواتير', money(r.net)], ['المحصّل', money(r.collected)], ['المسترد', money(r.refunds)], ['عدد الفواتير', r.invoicesCount], ['فرق الورديات', money(r.shiftVariance)]]} />}
        <div className="table-wrap"><table className="plain-table" data-no-search>
          <thead><tr><th>طريقة الدفع</th><th>المحصّل</th></tr></thead>
          <tbody>{r && Object.keys(r.byMethod || {}).length ? Object.entries(r.byMethod).map(([m, a]) => <tr key={m}><td>{METHODS[m] || m}</td><td className="num">{money(a)}</td></tr>) : <tr><td colSpan={2}>—</td></tr>}</tbody>
        </table></div>
      </section>
      )}

      <section className="panel">
        <div className="panel-title"><span>تدفق المرضى</span></div>
        <div className="toolbar-row">
          <div className="field"><label htmlFor="fl-from">من</label><input id="fl-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="field"><label htmlFor="fl-to">إلى</label><input id="fl-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          <button className="btn" type="button" onClick={() => (flowKey === `${from}|${to}` ? void flow.reload() : setFlowKey(`${from}|${to}`))}>تحديث</button>
        </div>
        {f && <Stats items={[['مرضى جدد', f.newPatients], ['زيارات', f.visits], ['دخول المستشفى', f.admissions], ['خروج', f.discharges]]} />}
      </section>

      {financial && (
      <section className="panel">
        <div className="panel-title"><span>إشغال الأسرّة</span></div>
        {o && <Stats items={[['إجمالي الأسرّة', o.total], ['مشغولة', o.occupied], ['متاحة', o.available], ['نسبة الإشغال', o.occupancyRate]]} />}
      </section>
      )}
    </>
  );
}
