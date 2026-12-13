import { useState } from 'react';
import { can, api, ask, session, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';

type Row = Record<string, string | number | undefined>;
type Report = {
  from: string; to: string;
  summary?: { orderValue?: string; orderCount?: number; averageOrder?: string; supplierCount?: number };
  spendBySupplier?: Row[]; spendByCategory?: Row[]; monthly?: Row[]; orderStatuses?: Row[]; invoiceAging?: Row[]; evaluations?: Row[];
};

const LABELS: Record<string, string> = { pending_approval: 'بانتظار الاعتماد', approved: 'معتمد', sent: 'مرسل للمورد', confirmed: 'مؤكد', partially_received: 'استلام جزئي', completed: 'مكتمل', closed: 'مغلق', cancelled: 'ملغى', not_due: 'غير مستحق', d1_30: '1–30 يوم', d31_60: '31–60 يوم', d61_90: '61–90 يوم', over_90: 'أكثر من 90 يوم' };
const money = (x: unknown) => Number(x || 0).toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const iso = (d: Date) => d.toISOString().slice(0, 10);

function Bars({ items, label, value, format = money }: { items?: Row[]; label: string; value: string; format?: (v: unknown) => string }) {
  if (!items?.length) return <div className="empty">لا توجد بيانات في الفترة المحددة</div>;
  const max = Math.max(...items.map((x) => Number(x[value] || 0)), 1);
  return <>{items.map((x, i) => (
    <div className="bar-row" key={i}>
      <span title={String(x[label] || '')}>{String(x[label] || '—')}</span>
      <div className="bar"><i style={{ width: `${Math.max(2, (Number(x[value] || 0) / max) * 100)}%` }} /></div>
      <strong className="num">{format(x[value])}</strong>
    </div>
  ))}</>;
}

async function download(id: number) {
  const token = session().token;
  const res = await fetch('/api/report-exports/' + id + '/download', { headers: token ? { Authorization: 'Bearer ' + token } : {} });
  if (!res.ok) { const data = await res.json().catch(() => ({})); throw new Error(data.error?.message || 'تعذر تنزيل الملف'); }
  const blob = await res.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = res.headers.get('Content-Disposition')?.match(/filename="?([^"]+)/i)?.[1] || 'report-export';
  document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(link.href);
}

export function Screen() {
  const today = new Date();
  const [from, setFrom] = useState(iso(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(iso(today));
  const [supplier, setSupplier] = useState('');
  const [applied, setApplied] = useState({ from, to, supplier });
  const suppliers = useLoad(() => api<Array<{ id: number; tradeName: string }>>('/suppliers?status=active'));
  const { data: r, error } = useLoad(() => {
    const q = new URLSearchParams({ from: applied.from, to: applied.to });
    if (applied.supplier) q.set('supplierId', applied.supplier);
    return api<Report>('/supplier-reports?' + q);
  }, JSON.stringify(applied));
  const { busy, run } = useAction();
  const s = r?.summary || {};
  const total = Number(s.orderValue || 0);

  const exportAs = (format: 'pdf' | 'xlsx') => run(async () => {
    const filters: Record<string, unknown> = { from, to };
    if (supplier) filters.supplierId = Number(supplier);
    toast.info('جاري إنشاء الملف...');
    const job = await api<{ id: number }>('/reports/supplier-spend/exports', { format, filters, locale: document.documentElement.lang === 'en' ? 'en' : 'ar', orientation: 'landscape' }, { method: 'POST' });
    await download(job.id);
  });
  const schedule = () => run(async () => {
    const vals = await ask({ title: 'جدولة تلقائية', saveLabel: 'حفظ الجدولة', fields: [
      { name: 'name', label: 'اسم الجدولة', required: true, value: 'تقرير الموردين الشهري' },
      { name: 'frequency', label: 'التكرار', type: 'select', value: 'monthly', options: [['daily', 'يومي'], ['weekly', 'أسبوعي'], ['monthly', 'شهري']] }
    ] });
    if (!vals) return;
    await api('/reports/supplier-spend/schedules', { name: vals.name, frequency: vals.frequency, format: 'xlsx', filters: { from: 'previous_month', to: 'previous_month' } }, { method: 'POST' });
    toast.success('تم حفظ الجدولة وسيتم إنشاء التقرير تلقائيًا');
  });

  return (
    <>
      <div className="page-header">
        <h1 className="page-title">تقارير الموردين وتحليل المشتريات</h1>
        <p className="page-subtitle">تحليل الإنفاق، أداء الموردين، حالة أوامر الشراء وأعمار الفواتير.</p>
      </div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <section className="panel">
        <div className="toolbar-row">
          <div className="field"><label>من تاريخ</label><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="field"><label>إلى تاريخ</label><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          <div className="field"><label>المورد</label>
            <select value={supplier} onChange={(e) => { setSupplier(e.target.value); setApplied({ from, to, supplier: e.target.value }); }}>
              <option value="">كل الموردين</option>
              {(suppliers.data || []).map((x) => <option key={x.id} value={x.id}>{x.tradeName}</option>)}
            </select></div>
          <button className="btn btn-primary" type="button" onClick={() => setApplied({ from, to, supplier })}>تحديث التقرير</button>
          {can('supplier_report:export') && <button className="btn" type="button" disabled={busy} onClick={() => void exportAs('pdf')}>تصدير PDF</button>}
          {can('supplier_report:export') && <button className="btn" type="button" disabled={busy} onClick={() => void exportAs('xlsx')}>تصدير Excel</button>}
          {can('report:schedule') && <button className="btn" type="button" disabled={busy} onClick={() => void schedule()}>جدولة تلقائية</button>}
        </div>
      </section>
      <section className="stat-grid">
        {([['إجمالي المشتريات', money(s.orderValue) + ' ج.م'], ['عدد أوامر الشراء', s.orderCount], ['متوسط أمر الشراء', money(s.averageOrder) + ' ج.م'], ['عدد الموردين', s.supplierCount],
          ['الفواتير غير المسددة', money((r?.invoiceAging || []).reduce((a, x) => a + Number(x.outstanding || 0), 0)) + ' ج.م']] as Array<[string, unknown]>)
          .map(([l, v]) => <div className="stat" key={l}>{l}<b>{String(v ?? 0)}</b></div>)}
      </section>
      <section className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))' }}>
        <div className="panel"><div className="panel-title"><span>الإنفاق حسب المورد</span></div><Bars items={r?.spendBySupplier} label="supplier_name" value="totalValue" /></div>
        <div className="panel"><div className="panel-title"><span>الإنفاق حسب التصنيف</span></div><Bars items={r?.spendByCategory} label="category" value="value" /></div>
        <div className="panel"><div className="panel-title"><span>الاتجاه الشهري للمشتريات</span></div><Bars items={r?.monthly} label="month" value="value" /></div>
        <div className="panel"><div className="panel-title"><span>حالة أوامر الشراء</span></div><Bars items={(r?.orderStatuses || []).map((x) => ({ ...x, status: LABELS[String(x.status)] || x.status }))} label="status" value="value" /></div>
        <div className="panel"><div className="panel-title"><span>أعمار فواتير الموردين</span></div><Bars items={(r?.invoiceAging || []).map((x) => ({ ...x, bucket: LABELS[String(x.bucket)] || x.bucket }))} label="bucket" value="outstanding" /></div>
        <div className="panel"><div className="panel-title"><span>تقييم الموردين</span></div><Bars items={r?.evaluations} label="supplier_name" value="score" format={(x) => Number(x || 0).toFixed(1) + ' / 100'} /></div>
      </section>
      <section className="panel">
        <div className="panel-title"><span>تفصيل الإنفاق حسب المورد</span></div>
        <div className="table-wrap"><table className="plain-table">
          <thead><tr><th>المورد</th><th>عدد الأوامر</th><th>إجمالي الإنفاق</th><th>متوسط الأمر</th><th>النسبة من الإجمالي</th></tr></thead>
          <tbody>{(r?.spendBySupplier || []).length ? (r?.spendBySupplier || []).map((x, i) => (
            <tr key={i}><td>{x.supplier_name}</td><td className="num">{x.orderCount}</td><td className="num">{`${money(x.totalValue)} ج.م`}</td><td className="num">{`${money(x.averageValue)} ج.م`}</td><td className="num">{`${total ? ((Number(x.totalValue) / total) * 100).toFixed(1) : 0}%`}</td></tr>
          )) : <tr><td colSpan={5} className="empty">لا توجد بيانات</td></tr>}</tbody>
        </table></div>
      </section>
      <section className="panel">
        <div className="panel-title"><span>التفصيل الشهري</span></div>
        <div className="table-wrap"><table className="plain-table">
          <thead><tr><th>الشهر</th><th>عدد الأوامر</th><th>قيمة المشتريات</th><th>متوسط الأمر</th></tr></thead>
          <tbody>{(r?.monthly || []).length ? (r?.monthly || []).map((x, i) => (
            <tr key={i}><td className="num">{x.month}</td><td className="num">{x.orderCount}</td><td className="num">{`${money(x.value)} ج.م`}</td><td className="num">{`${money(x.orderCount ? Number(x.value) / Number(x.orderCount) : 0)} ج.م`}</td></tr>
          )) : <tr><td colSpan={4} className="empty">لا توجد بيانات</td></tr>}</tbody>
        </table></div>
      </section>
    </>
  );
}
