import { useEffect, type ReactNode } from 'react';
import { api, print, toast } from '../../lib/legacy';
import { useLoad } from '../../lib/hooks';

type Kpis = { newPatients?: number; visitsToday?: number; occupancyRate?: number | null; todayRevenue?: string | number; bedsAvailable?: number; pendingOrders?: number };
type Item = { title: string; level?: string; source?: string; note?: string; at?: string };
type Dash = { trends: { newPatients: number | null; visits: number | null; revenue: number | null }; patientFlow: Array<{ day: string; visits: number }>; revenueByHour: number[]; alerts: Item[]; approvals: Item[] };

const SOURCE: Record<string, string> = { 'blood-bank': 'بنك الدم', lab: 'المعمل', inventory: 'المخزون', equipment: 'الأجهزة', cashier: 'الخزينة' };
const DAYS = ['أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];
const pct = (v: number | null | undefined) => (v == null ? '—' : `${v}%`);
const fmt = (v: unknown, d = 0) => Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: d });

function ago(iso?: string) {
  if (!iso) return '';
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'الآن';
  if (mins < 60) return `منذ ${mins} دقيقة`;
  const h = Math.round(mins / 60);
  return h < 24 ? `منذ ${h} ساعة` : `منذ ${Math.round(h / 24)} يوم`;
}
function spark(values: number[], w = 560, h = 120) {
  if (values.length < 2) return '';
  const max = Math.max(...values, 1);
  const step = w / (values.length - 1);
  return values.map((v, i) => `${i ? 'L' : 'M'}${(i * step).toFixed(1)},${(h - 10 - (v / max) * (h - 30)).toFixed(1)}`).join(' ');
}

const ICON: Record<string, ReactNode> = {
  people: <><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 00-3-3.87" /><path d="M16 3.13a4 4 0 010 7.75" /></>,
  clip: <><path d="M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2" /><path d="M15 2H9a1 1 0 00-1 1v2a1 1 0 001 1h6a1 1 0 001-1V3a1 1 0 00-1-1z" /></>,
  bed: <path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z" />,
  money: <><path d="M12 1v22" /><path d="M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6" /></>
};

function Metric({ label, icon, value, trend }: { label: string; icon: string; value: string; trend?: number | null | 'none' }) {
  return (
    <div className="metric-card">
      <div className="metric-card-header">
        <span className="metric-label">{label}</span>
        <div className="metric-icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">{ICON[icon]}</svg></div>
      </div>
      <div className="metric-value num">{value}</div>
      {trend !== 'none' && (trend == null
        ? <span className="metric-trend">لا توجد بيانات للمقارنة</span>
        : <span className={`metric-trend ${trend >= 0 ? 'up' : 'down'}`}>{`${trend >= 0 ? '↑' : '↓'} ${Math.abs(trend)}% عن الأسبوع الماضي`}</span>)}
    </div>
  );
}

function List({ title, items, empty, tone }: { title: string; items: Item[]; empty: string; tone?: string }) {
  return (
    <div className="list-card">
      <div className="list-card-header"><h3 className="list-card-title">{title}</h3><span className={`badge${tone ? ' ' + tone : ''}`}>{items.length}</span></div>
      {items.length ? items.map((a, i) => (
        <div className="list-item" key={i}><div className="list-item-left">
          <span className={`status-dot${a.level === 'critical' ? '' : ' warning'}`} />
          <div><div className="list-item-title">{a.title}</div>
            <div className="list-item-sub">{[SOURCE[a.source || ''], a.note, ago(a.at)].filter(Boolean).join(' • ')}</div></div>
        </div></div>
      )) : <div className="list-item"><div className="list-item-sub">{empty}</div></div>}
    </div>
  );
}

export function Screen() {
  const k = useLoad(() => api<Kpis>('/reports/kpis'));
  const d = useLoad(() => api<Dash>('/reports/dashboard'));
  const { reload: rk } = k, { reload: rd } = d;
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) { void rk(); void rd(); } }, 60000);
    return () => clearInterval(t);
  }, [rk, rd]);

  const kp = k.data || {};
  const dash = d.data;
  const flow = dash?.patientFlow || [];
  const maxFlow = Math.max(...flow.map((f) => f.visits), 1);
  const line = spark(dash?.revenueByHour || []);

  const printIt = () => {
    try {
      print('printGenericReport', 'لوحة القيادة', 'ملخص يومي', [['التاريخ', new Date().toLocaleDateString('ar-EG-u-nu-latn'), '', '']], ['المؤشر', 'القيمة'], [
        ['مرضى جدد', String(kp.newPatients ?? '—')], ['الزيارات اليوم', String(kp.visitsToday ?? '—')], ['إيراد اليوم', fmt(kp.todayRevenue, 2)], ['إشغال الأسرة', pct(kp.occupancyRate)]
      ]);
    } catch (e) { toast.error((e as Error).message); }
  };

  return (
    <>
      <div className="page-header page-header-row">
        <div>
          <h1 className="page-title">لوحة قيادة المستشفى</h1>
          <p className="page-subtitle">نبض المستشفى اليوم: المرضى، الأسرّة، الطلبات والتنبيهات.</p>
        </div>
        <button className="btn" type="button" onClick={printIt}>طباعة</button>
      </div>
      {(k.error || d.error) && <p className="message error" role="alert">{(k.error || d.error)!.message}</p>}

      <div className="metrics-grid">
        <Metric label="إجمالي المرضى اليوم" icon="people" value={String(kp.newPatients ?? '—')} trend={dash ? dash.trends.newPatients : 'none'} />
        <Metric label="زيارات العيادات" icon="clip" value={String(kp.visitsToday ?? '—')} trend={dash ? dash.trends.visits : 'none'} />
        <Metric label="إشغال الأسرة" icon="bed" value={pct(kp.occupancyRate)} trend="none" />
        <Metric label="إيراد اليوم" icon="money" value={k.data ? fmt(kp.todayRevenue) : '—'} trend={dash ? dash.trends.revenue : 'none'} />
      </div>

      <div className="charts-grid">
        <div className="chart-card hero-card">
          <div className="hero-top"><h3 className="chart-title">اتجاه الإيرادات (آخر 24 ساعة)</h3></div>
          <div className="hero-amount"><span className="num">{k.data ? fmt(kp.todayRevenue, 2) : '—'}</span><small>ج.م — إجمالي اليوم</small></div>
          <svg className="hero-spark" viewBox="0 0 560 120" preserveAspectRatio="none" aria-hidden="true">
            <defs><linearGradient id="heroGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--color-accent)' }} stopOpacity="0.45" />
              <stop offset="100%" style={{ stopColor: 'var(--color-accent)' }} stopOpacity="0" />
            </linearGradient></defs>
            {line && <path className="area" d={`${line} L560,120 L0,120 Z`} />}
            {line && <path className="line" d={line} />}
          </svg>
          <div className="hero-stats">
            <div><span>المرضى اليوم</span><strong className="num">{kp.visitsToday ?? '—'}</strong></div>
            <div><span>إشغال الأسرّة</span><strong className="num">{pct(kp.occupancyRate)}</strong></div>
            <div><span>أسرّة متاحة</span><strong className="num">{kp.bedsAvailable ?? '—'}</strong></div>
            <div><span>طلبات معلقة</span><strong className="num">{kp.pendingOrders ?? '—'}</strong></div>
          </div>
        </div>
        <div className="chart-card">
          <div className="chart-header"><h3 className="chart-title">تدفق المرضى (آخر 7 أيام)</h3></div>
          <div className="chart-placeholder flow-chart">
            {flow.map((f) => (
              <div className="flow-col" key={f.day}>
                <div className="flow-track"><div className="chart-bar" style={{ height: `${Math.max(4, Math.round((f.visits / maxFlow) * 100))}%` }} title={`${f.day}: ${f.visits}`} /></div>
                <span className="flow-label">{DAYS[new Date(f.day + 'T12:00:00').getDay()]}</span>
                <span className="sr-only">{f.visits}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="bottom-grid">
        <List title="تنبيهات حرجة" items={dash?.alerts || []} empty="لا توجد تنبيهات حالياً" />
        <List title="موافقات معلقة" items={dash?.approvals || []} empty="لا توجد موافقات معلقة" tone="gold" />
      </div>
    </>
  );
}
