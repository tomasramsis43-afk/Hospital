import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../../lib/legacy';
import { useLive, useLoad } from '../../lib/hooks';
import { ExportButtons } from '../../components/ExportButtons';

type Num = number | string | null | undefined;
type Kpis = {
  newPatients?: number; visitsToday?: number; occupancyRate?: Num; todayRevenue?: Num; bedsTotal?: number; bedsOccupied?: number; bedsAvailable?: number;
  pendingOrders?: number; activeAdmissions?: number; erOpen?: number; surgeriesToday?: number; unpaidInvoices?: number; unpaidAmount?: Num; lowStockItems?: number;
};
type Item = { title: string; level?: string; source?: string; note?: string; at?: string | null };
type Dash = { trends: { newPatients: number | null; visits: number | null; revenue: number | null }; patientFlow: Array<{ day: string; visits: number }>; revenueByHour: number[]; alerts: Item[]; approvals: Item[] };

const SOURCE: Record<string, [string, string, string]> = {
  'blood-bank': ['بنك الدم', '../blood-bank/', 'drop'],
  lab: ['المعمل', '../lab-verify/', 'flask'],
  inventory: ['المخزون', '../inventory/', 'box'],
  equipment: ['الأجهزة', '../equipment/', 'tool'],
  cashier: ['الخزينة', '../cashier/', 'receipt']
};
const DAYS = ['أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];
const num = (v: Num) => (v == null || v === '' ? null : Number(v));
const fmt = (v: Num, d = 0) => (num(v) ?? 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const clock = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
const cairoHour = () => Number(new Date().toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Africa/Cairo' }));

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 2.5, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}
function short(v: number) {
  if (v >= 1e6) return `${+(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${+(v / 1e3).toFixed(1)}K`;
  return String(v);
}
function ago(iso?: string | null) {
  if (!iso) return '';
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'الآن';
  if (mins < 60) return `منذ ${mins} دقيقة`;
  const h = Math.round(mins / 60);
  return h < 24 ? `منذ ${h} ساعة` : `منذ ${Math.round(h / 24)} يوم`;
}

const PATHS: Record<string, ReactNode> = {
  people: <><path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75" /></>,
  visits: <><path d="M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2" /><rect x="8" y="2" width="8" height="4" rx="1" /><path d="M9 14l2 2 4-4" /></>,
  money: <><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 12h.01M18 12h.01" /></>,
  bed: <><path d="M2 4v16M2 8h18a2 2 0 012 2v10M2 17h20" /><path d="M6 8v9" /></>,
  pulse: <path d="M22 12h-4l-3 9L9 3l-3 9H2" />,
  scalpel: <><circle cx="12" cy="12" r="9" /><path d="M12 7v10M7 12h10" /></>,
  admit: <><path d="M3 21h18M5 21V7l7-4 7 4v14" /><path d="M10 9h4M12 7v4M9 21v-5h6v5" /></>,
  flask: <><path d="M9 2h6M10 2v6L4.5 18A2 2 0 006.3 21h11.4a2 2 0 001.8-3L14 8V2" /><path d="M7 15h10" /></>,
  receipt: <><path d="M5 2h14v20l-3-2-2 2-2-2-2 2-2-2-3 2z" /><path d="M9 7h6M9 11h6M9 15h4" /></>,
  box: <><path d="M21 8l-9-5-9 5v8l9 5 9-5z" /><path d="M3 8l9 5 9-5M12 13v8" /></>,
  drop: <path d="M12 2.7l5.7 5.6a8 8 0 11-11.4 0z" />,
  tool: <path d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.8-3.8a6 6 0 01-7.9 7.9l-6.9 6.9a2.1 2.1 0 01-3-3l6.9-6.9a6 6 0 017.9-7.9z" />,
  check: <><circle cx="12" cy="12" r="9" /><path d="M8 12l3 3 5-6" /></>,
  refresh: <><path d="M21 12a9 9 0 01-15.5 6.2L3 16" /><path d="M3 12a9 9 0 0115.5-6.2L21 8" /><path d="M21 3v5h-5M3 21v-5h5" /></>,
  chevron: <path d="M9 6l6 6-6 6" />,
  up: <path d="M12 19V5M5 12l7-7 7 7" />,
  down: <path d="M12 5v14M5 12l7 7 7-7" />
};
const Icon = ({ name, size = 20, className }: { name: string; size?: number; className?: string }) => (
  <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>
);

/** A value that shows a skeleton bar while its source is still loading. */
const V = ({ v, loading, children }: { v: unknown; loading: boolean; children?: ReactNode }) =>
  v == null || v === '' ? (loading ? <span className="dash-skel" aria-hidden="true" /> : <>—</>) : <>{children ?? String(v)}</>;

function Trend({ value }: { value: number | null | undefined }) {
  if (value === undefined) return null;
  if (value === null) return <span className="dash-trend-note">لا توجد بيانات للمقارنة</span>;
  const tone = value > 0 ? 'up' : value < 0 ? 'down' : 'flat';
  return (
    <span className="dash-trend-row">
      <span className={`dash-trend ${tone}`}>{tone !== 'flat' && <Icon name={tone} size={12} />}<bdi className="num">{Math.abs(value)}%</bdi></span>
      <span className="dash-trend-note">آخر 7 أيام مقابل السابقة</span>
    </span>
  );
}

function Kpi({ href, icon, label, loading, value, unit, children }: { href: string; icon: string; label: string; loading: boolean; value: Num; unit?: string; children?: ReactNode }) {
  return (
    <a className="metric-card dash-kpi" href={href}>
      <div className="metric-card-header">
        <span className="metric-label">{label}</span>
        <span className="metric-icon"><Icon name={icon} /></span>
      </div>
      <div className="metric-value num"><V v={value} loading={loading}>{value}</V>{unit && value != null && <small className="dash-unit">{unit}</small>}</div>
      <div className="dash-kpi-foot">{children}</div>
    </a>
  );
}

function RevenueChart({ hours, loading }: { hours: number[]; loading: boolean }) {
  const now = cairoHour();
  const top = niceMax(Math.max(0, ...hours));
  const ticks = [top, top / 2, 0];
  return (
    <div className="dash-hours" aria-hidden={loading}>
      <div className="dash-hours-grid">
        {ticks.map((t) => <div className="dash-gridline" key={t} style={{ insetBlockStart: `${100 - (t / top) * 100}%` }}><span className="num">{short(t)}</span></div>)}
      </div>
      <div className="dash-hours-bars" role="list">
        {Array.from({ length: 24 }, (_, h) => {
          const v = hours[h] || 0;
          const future = h > now;
          return (
            <div role="listitem" key={h} className={`dash-hour${future ? ' is-future' : ''}${h === now ? ' is-now' : ''}`}>
              <div className="dash-hour-track">
                {!future && <i style={{ blockSize: `${v ? Math.max(2, (v / top) * 100) : 0}%` }} />}
                <span className="dash-tip"><bdi className="num">{hh(h)}</bdi><strong className="num">{fmt(v)}</strong></span>
              </div>
              <span className="dash-hour-label num">{h % 3 === 0 ? String(h).padStart(2, '0') : ''}</span>
              <span className="sr-only">{`${hh(h)}: ${fmt(v)}`}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FlowChart({ flow }: { flow: Dash['patientFlow'] }) {
  const max = niceMax(Math.max(1, ...flow.map((f) => f.visits)));
  const avg = flow.length ? flow.reduce((s, f) => s + f.visits, 0) / flow.length : 0;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  return (
    <div className="dash-flow">
      {avg > 0 && <div className="dash-avg" style={{ insetBlockEnd: `calc(26px + (100% - 48px) * ${avg / max})` }} />}
      {flow.map((f) => {
        const isToday = f.day === today;
        return (
          <div className={`dash-flow-col${isToday ? ' is-today' : ''}`} key={f.day}>
            <div className="dash-flow-track">
              <span className="dash-flow-value num">{fmt(f.visits)}</span>
              <i style={{ blockSize: `${f.visits ? Math.max(3, (f.visits / max) * 100) : 0}%` }} />
            </div>
            <span className="dash-flow-label">{isToday ? 'اليوم' : DAYS[new Date(f.day + 'T12:00:00').getDay()]}</span>
          </div>
        );
      })}
    </div>
  );
}

function BedGauge({ k, loading }: { k: Kpis; loading: boolean }) {
  const total = k.bedsTotal ?? 0, occ = k.bedsOccupied ?? 0, free = k.bedsAvailable ?? 0;
  const rate = num(k.occupancyRate);
  const other = Math.max(0, total - occ - free);
  const tone = rate == null ? '' : rate >= 90 ? 'danger' : rate >= 80 ? 'warning' : '';
  const C = 2 * Math.PI * 52;
  return (
    <div className="dash-beds">
      <div className={`dash-ring ${tone}`}>
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle className="track" cx="60" cy="60" r="52" />
          <circle className="fill" cx="60" cy="60" r="52" strokeDasharray={`${((rate ?? 0) / 100) * C} ${C}`} />
        </svg>
        <div className="dash-ring-center">
          <strong className="num"><V v={rate} loading={loading}>{`${rate}%`}</V></strong>
          <span>إشغال</span>
        </div>
      </div>
      <dl className="dash-legend">
        <div><dt><i className="sw occ" />مشغول</dt><dd className="num"><V v={k.bedsOccupied} loading={loading} /></dd></div>
        <div><dt><i className="sw free" />متاح</dt><dd className="num"><V v={k.bedsAvailable} loading={loading} /></dd></div>
        <div><dt><i className="sw other" />غير جاهز</dt><dd className="num"><V v={k.bedsTotal == null ? undefined : other} loading={loading} /></dd></div>
        <div className="total"><dt>إجمالي الأسرّة</dt><dd className="num"><V v={k.bedsTotal} loading={loading} /></dd></div>
      </dl>
    </div>
  );
}

function Attention({ alerts, approvals, loading }: { alerts: Item[]; approvals: Item[]; loading: boolean }) {
  const [tab, setTab] = useState<'alerts' | 'approvals' | null>(null);
  const view = tab ?? (alerts.length || !approvals.length ? 'alerts' : 'approvals');
  const items = view === 'alerts' ? alerts : approvals;
  const critical = alerts.filter((a) => a.level === 'critical').length;
  return (
    <section className="list-card dash-attn" aria-labelledby="dash-attn-title">
      <div className="dash-panel-head">
        <h2 className="panel-title" id="dash-attn-title">يحتاج انتباهك</h2>
        {critical > 0 && <span className="badge danger"><bdi className="num">{critical}</bdi> حرج</span>}
      </div>
      <div className="seg dash-seg" role="tablist" aria-label="يحتاج انتباهك">
        {([['alerts', 'التنبيهات', alerts.length], ['approvals', 'الموافقات', approvals.length]] as const).map(([id, label, n]) => (
          <button key={id} type="button" role="tab" aria-selected={view === id} aria-pressed={view === id} onClick={() => setTab(id)}>
            {label}<span className="dash-count num">{n}</span>
          </button>
        ))}
      </div>
      <div className="dash-attn-list" role="tabpanel">
        {loading && !items.length ? [0, 1, 2].map((i) => <div className="dash-item is-skel" key={i}><span className="dash-skel wide" /></div>)
          : items.length ? items.map((a, i) => {
            const [src, href, icon] = SOURCE[a.source || ''] || ['', '', 'pulse'];
            const level = a.level === 'critical' ? 'critical' : 'warning';
            const body = (
              <>
                <span className={`dash-item-icon ${level}`}><Icon name={icon} size={18} /></span>
                <span className="dash-item-text">
                  <span className="dash-item-title">{a.title}</span>
                  <span className="dash-item-meta">{[src, a.note, ago(a.at)].filter(Boolean).join(' • ')}</span>
                </span>
                {href && <Icon name="chevron" size={16} className="dash-chevron" />}
              </>
            );
            return href ? <a className="dash-item" href={href} key={i}>{body}</a> : <div className="dash-item" key={i}>{body}</div>;
          }) : (
            <div className="dash-empty">
              <Icon name="check" size={28} />
              <span>{view === 'alerts' ? 'لا توجد تنبيهات حالياً' : 'لا توجد موافقات معلقة'}</span>
            </div>
          )}
      </div>
    </section>
  );
}

function Op({ href, icon, label, value, sub, tone, loading }: { href?: string; icon: string; label: string; value: Num; sub?: ReactNode; tone?: string; loading: boolean }) {
  const body = (
    <>
      <span className={`dash-op-icon${tone ? ' ' + tone : ''}`}><Icon name={icon} size={18} /></span>
      <span className="dash-op-label">{label}</span>
      <strong className="dash-op-value num"><V v={value} loading={loading} /></strong>
      {sub && <span className="dash-op-sub">{sub}</span>}
    </>
  );
  return href ? <a className="dash-op" href={href}>{body}</a> : <div className="dash-op">{body}</div>;
}

export function Screen() {
  const [updated, setUpdated] = useState<Date | null>(null);
  const k = useLoad(async () => { const r = await api<Kpis>('/reports/kpis'); setUpdated(new Date()); return r; });
  const d = useLoad(async () => { const r = await api<Dash>('/reports/dashboard'); setUpdated(new Date()); return r; });
  const { reload: rk } = k, { reload: rd } = d;
  const refresh = () => { void Promise.all([rk(), rd()]); };

  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) { void rk(); void rd(); } }, 60000);
    return () => clearInterval(t);
  }, [rk, rd]);
  useLive(['queue', 'billing', 'beds', 'er', 'lab', 'stock', 'orders'], refresh);

  const kp = k.data || {};
  const dash = d.data;
  const kl = k.loading && !k.data, dl = d.loading && !d.data;
  const busy = k.loading || d.loading;
  const hours = dash?.revenueByHour || [];
  const nowH = cairoHour();
  const revenue = num(kp.todayRevenue);
  const peak = hours.reduce((best, v, h) => (v > (hours[best] || 0) ? h : best), 0);
  const hasRevenue = hours.some((v) => v > 0);
  const flow = dash?.patientFlow || [];
  const weekTotal = flow.reduce((s, f) => s + f.visits, 0);
  const rate = num(kp.occupancyRate);

  const kpiRows: Array<[string, unknown]> = [
    ['مرضى جدد اليوم', kp.newPatients ?? ''], ['زيارات اليوم', kp.visitsToday ?? ''], ['إيراد اليوم', fmt(kp.todayRevenue, 2)], ['إشغال الأسرّة', rate == null ? '' : `${rate}%`],
    ['أسرّة متاحة', kp.bedsAvailable ?? ''], ['حالات طوارئ مفتوحة', kp.erOpen ?? ''], ['عمليات اليوم', kp.surgeriesToday ?? ''], ['مرضى منوَّمون', kp.activeAdmissions ?? ''],
    ['طلبات معلقة', kp.pendingOrders ?? ''], ['فواتير غير مسددة', kp.unpaidInvoices ?? ''], ['مبالغ غير مسددة', fmt(kp.unpaidAmount, 2)], ['أصناف تحت الحد الأدنى', kp.lowStockItems ?? '']
  ];

  return (
    <div className="dash">
      <div className="page-header page-header-row">
        <div>
          <h1 className="page-title">لوحة قيادة المستشفى</h1>
          <p className="page-subtitle">نبض المستشفى اليوم: المرضى، الأسرّة، الطلبات والتنبيهات.</p>
        </div>
        <div className="dash-actions">
          <span className={`dash-live${k.error || d.error ? ' is-off' : ''}`} role="status">
            <i aria-hidden="true" />
            {updated ? <>آخر تحديث <bdi className="num">{clock(updated)}</bdi></> : 'جارٍ التحميل…'}
          </span>
          <button type="button" className="btn btn-ghost dash-refresh" onClick={refresh} disabled={busy} aria-label="تحديث" title="تحديث">
            <Icon name="refresh" size={16} className={busy ? 'spin' : ''} />
          </button>
          <ExportButtons title="لوحة القيادة — ملخص يومي" meta={[['التاريخ', new Date().toLocaleDateString('en-CA')]]} rows={kpiRows} columns={[
            { label: 'المؤشر', value: (x) => x[0] }, { label: 'القيمة', value: (x) => x[1] }
          ]} />
        </div>
      </div>
      {(k.error || d.error) && <p className="message error" role="alert">{(k.error || d.error)!.message}</p>}

      <div className="dash-kpis">
        <Kpi href="../reception/" icon="people" label="مرضى جدد اليوم" loading={kl} value={kp.newPatients}>
          <Trend value={dash?.trends.newPatients} />
        </Kpi>
        <Kpi href="../doctor/" icon="visits" label="زيارات اليوم" loading={kl} value={kp.visitsToday}>
          <Trend value={dash?.trends.visits} />
        </Kpi>
        <Kpi href="../cashier/" icon="money" label="إيراد اليوم" loading={kl} value={k.data ? fmt(revenue) : undefined} unit="ج.م">
          <Trend value={dash?.trends.revenue} />
        </Kpi>
        <Kpi href="../ward/" icon="bed" label="إشغال الأسرّة" loading={kl} value={rate == null ? undefined : `${rate}%`}>
          <div className={`dash-meter${rate != null && rate >= 90 ? ' danger' : rate != null && rate >= 80 ? ' warning' : ''}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={rate ?? 0} aria-label="إشغال الأسرّة"><i style={{ inlineSize: `${Math.min(100, rate ?? 0)}%` }} /></div>
          {!!kp.bedsTotal && <span className="dash-trend-note"><bdi className="num">{kp.bedsOccupied}</bdi> من <bdi className="num">{kp.bedsTotal}</bdi> سرير مشغول</span>}
        </Kpi>
      </div>

      <div className="dash-row dash-row-main">
        <section className="chart-card dash-revenue" aria-labelledby="dash-rev-title">
          <div className="dash-panel-head">
            <h2 className="panel-title" id="dash-rev-title">الإيراد بالساعة — اليوم</h2>
            <span className="dash-head-note">بتوقيت القاهرة</span>
          </div>
          <div className="dash-rev-summary">
            <div className="dash-rev-total">
              <strong className="num"><V v={k.data ? revenue : undefined} loading={kl}>{fmt(revenue, 2)}</V></strong>
              <span>ج.م — إجمالي اليوم</span>
            </div>
            <dl className="dash-rev-stats">
              <div><dt>ساعة الذروة</dt><dd className="num"><V v={dash ? (hasRevenue ? hh(peak) : '') : undefined} loading={dl} /></dd></div>
              <div><dt>متوسط الساعة</dt><dd className="num"><V v={k.data ? fmt((revenue ?? 0) / (nowH + 1)) : undefined} loading={kl} /></dd></div>
              <div><dt>غير مسدد</dt><dd className="num"><V v={k.data ? fmt(kp.unpaidAmount) : undefined} loading={kl} /></dd></div>
            </dl>
          </div>
          {dash && !hasRevenue
            ? <div className="dash-empty dash-empty-chart"><Icon name="receipt" size={28} /><span>لم تُعتمد فواتير اليوم بعد. يظهر الإيراد هنا مع أول فاتورة معتمدة.</span></div>
            : <RevenueChart hours={hours} loading={dl} />}
        </section>
        <Attention alerts={dash?.alerts || []} approvals={dash?.approvals || []} loading={dl} />
      </div>

      <section className="panel dash-ops" aria-labelledby="dash-ops-title">
        <div className="dash-panel-head"><h2 className="panel-title" id="dash-ops-title">العمليات الآن</h2></div>
        <div className="dash-ops-grid">
          <Op href="../er/" icon="pulse" label="حالات طوارئ مفتوحة" value={kp.erOpen} loading={kl} tone={(kp.erOpen ?? 0) > 0 ? 'accent' : ''} />
          <Op href="../or/" icon="scalpel" label="عمليات اليوم" value={kp.surgeriesToday} loading={kl} />
          <Op href="../ward/" icon="admit" label="مرضى منوَّمون" value={kp.activeAdmissions} loading={kl} />
          <Op icon="flask" label="طلبات معلقة" value={kp.pendingOrders} loading={kl} sub="معمل وأشعة وإجراءات" />
          <Op href="../cashier/" icon="receipt" label="فواتير غير مسددة" value={kp.unpaidInvoices} loading={kl}
            sub={k.data ? <><bdi className="num">{fmt(kp.unpaidAmount)}</bdi> ج.م</> : undefined} />
          <Op href="../inventory/" icon="box" label="أصناف تحت الحد الأدنى" value={kp.lowStockItems} loading={kl} tone={(kp.lowStockItems ?? 0) > 0 ? 'warning' : ''} />
        </div>
      </section>

      <div className="dash-row dash-row-bottom">
        <section className="chart-card" aria-labelledby="dash-flow-title">
          <div className="dash-panel-head">
            <h2 className="panel-title" id="dash-flow-title">تدفق المرضى — آخر 7 أيام</h2>
            {dash && weekTotal > 0 && <span className="dash-head-note dash-flow-note">
              <span><bdi className="num">{fmt(weekTotal)}</bdi> زيارة</span>
              <span><i className="dash-avg-key" aria-hidden="true" />المتوسط اليومي <bdi className="num">{fmt(weekTotal / (flow.length || 1))}</bdi></span>
            </span>}
          </div>
          {dl ? <div className="dash-flow is-skel"><span className="dash-skel block" /></div>
            : weekTotal ? <FlowChart flow={flow} />
              : <div className="dash-empty dash-empty-chart"><Icon name="visits" size={28} /><span>لا توجد زيارات مسجلة في آخر 7 أيام.</span></div>}
        </section>
        <section className="chart-card" aria-labelledby="dash-beds-title">
          <div className="dash-panel-head">
            <h2 className="panel-title" id="dash-beds-title">الأسرّة</h2>
            <a className="dash-link" href="../ward/">الأقسام الداخلية<Icon name="chevron" size={14} className="dash-chevron" /></a>
          </div>
          {k.data && !kp.bedsTotal
            ? <div className="dash-empty dash-empty-chart"><Icon name="bed" size={28} /><span>لم تُعرَّف أسرّة لهذا الفرع بعد.</span></div>
            : <BedGauge k={kp} loading={kl} />}
        </section>
      </div>
    </div>
  );
}
