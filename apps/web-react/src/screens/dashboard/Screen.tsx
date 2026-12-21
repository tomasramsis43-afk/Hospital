import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Segmented } from '../../components/Segmented';
import { api, can } from '../../lib/legacy';
import { useLive, useLoad } from '../../lib/hooks';
import { ExportButtons } from '../../components/ExportButtons';

type Num = number | string | null | undefined;
type Kpis = {
  newPatients?: number; visitsToday?: number; occupancyRate?: Num; todayRevenue?: Num; bedsTotal?: number; bedsOccupied?: number; bedsAvailable?: number;
  pendingOrders?: number; activeAdmissions?: number; erOpen?: number; surgeriesToday?: number; unpaidInvoices?: number; unpaidAmount?: Num; lowStockItems?: number;
};
type Item = { title: string; level?: string; source?: string; note?: string; at?: string | null };
type Period = 'day' | 'week' | 'month';
type Unit = 'hour' | 'day';
type Pair = { now: Num; prev: Num; change: number | null };
type Dash = {
  period: Period; unit: Unit; alerts: Item[]; approvals: Item[];
  // revenue figures come only to report:financial
  summary: { newPatients: Pair; visits: Pair; revenue?: Pair };
  series: Array<{ at: string; revenue?: number; visits: number; prevRevenue?: number; prevVisits: number }>;
  waiting: { now: number; longestMinutes: number | null; avgMinutes: number | null; prevAvgMinutes: number | null; seen: number };
  er: Array<{ level: number | null; count: number; longestMinutes: number | null }>;
  wards: Array<{ ward: string; total: number; occupied: number; available: number }>;
};

/** What each period is called on the screen, and what it is compared with. */
const PERIOD_TEXT: Record<Period, { tab: string; suffix: string; compare: string; prev: string; wait: string; revenue: string; visits: string; per: string }> = {
  day: { tab: 'اليوم', suffix: 'اليوم', compare: 'مقابل نفس الوقت الأسبوع الماضي', prev: 'الأسبوع الماضي', wait: 'متوسط الانتظار اليوم', revenue: 'الإيراد بالساعة — اليوم', visits: 'الزيارات بالساعة — اليوم', per: 'متوسط الساعة' },
  week: { tab: '7 أيام', suffix: 'آخر 7 أيام', compare: 'مقابل الأيام السبعة السابقة', prev: 'الأسبوع السابق', wait: 'متوسط الانتظار — 7 أيام', revenue: 'الإيراد اليومي — آخر 7 أيام', visits: 'الزيارات اليومية — آخر 7 أيام', per: 'متوسط اليوم' },
  month: { tab: '30 يومًا', suffix: 'آخر 30 يومًا', compare: 'مقابل الثلاثين يومًا السابقة', prev: 'الفترة السابقة', wait: 'متوسط الانتظار — 30 يومًا', revenue: 'الإيراد اليومي — آخر 30 يومًا', visits: 'الزيارات اليومية — آخر 30 يومًا', per: 'متوسط اليوم' }
};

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

function Trend({ value, note }: { value: number | null | undefined; note: string }) {
  if (value === undefined) return null;
  if (value === null) return <span className="dash-trend-note">لا توجد بيانات للمقارنة</span>;
  const tone = value > 0 ? 'up' : value < 0 ? 'down' : 'flat';
  return (
    <span className="dash-trend-row">
      <span className={`dash-trend ${tone}`}>{tone !== 'flat' && <Icon name={tone} size={12} />}<bdi className="num">{Math.abs(value)}%</bdi></span>
      <span className="dash-trend-note">{note}</span>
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

type Bucket = { at: string; value: number; prev: number };

/** Cairo calendar date (YYYY-MM-DD) of an instant. */
const cairoDate = (iso: string | Date) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
const dayName = (d: string) => DAYS[new Date(d + 'T12:00:00').getDay()];
const ddmm = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}`;

function bucketLabels(unit: Unit, at: string, i: number, n: number) {
  if (unit === 'hour') return { axis: i % 3 === 0 ? String(i).padStart(2, '0') : '', tip: hh(i) };
  const d = cairoDate(at);
  if (n <= 7) return { axis: i === n - 1 ? 'اليوم' : dayName(d), tip: `${dayName(d)} ${ddmm(d)}` };
  return { axis: i === n - 1 ? 'اليوم' : (n - 1 - i) % 5 === 0 ? ddmm(d) : '', tip: `${dayName(d)} ${ddmm(d)}` };
}

/**
 * Bars for the current period with a tick at the same bucket of the comparison period. Columns
 * follow the page direction, so time runs right to left in Arabic. Buckets still to come (later
 * hours of today) stay empty instead of reading as zero.
 */
function SeriesChart({ points, unit, money, prevLabel, average }: { points: Bucket[]; unit: Unit; money?: boolean; prevLabel: string; average?: boolean }) {
  const last = unit === 'hour' ? cairoHour() : points.length - 1;
  const top = niceMax(Math.max(1, ...points.map((p) => Math.max(p.value, p.prev))));
  const done = points.slice(0, last + 1);
  const avg = done.length ? done.reduce((s, p) => s + p.value, 0) / done.length : 0;
  const n = points.length;
  return (
    <div className={`dash-series${n > 24 ? ' dense' : ''}`}>
      <div className="dash-series-grid" aria-hidden="true">
        {[top, top / 2, 0].map((t) => <div className="dash-gridline" key={t} style={{ insetBlockStart: `${100 - (t / top) * 100}%` }}><span className="num">{short(t)}</span></div>)}
        {average && avg > 0 && <div className="dash-avg" style={{ insetBlockEnd: `${(avg / top) * 100}%` }} />}
      </div>
      <div className="dash-series-bars" role="list">
        {points.map((p, i) => {
          const future = i > last;
          const { axis, tip } = bucketLabels(unit, p.at, i, n);
          const value = money ? fmt(p.value) : String(p.value);
          const prev = money ? fmt(p.prev) : String(p.prev);
          return (
            <div role="listitem" key={i} className={`dash-col${future ? ' is-future' : ''}${i === last ? ' is-now' : ''}`}>
              <div className="dash-col-track">
                {!future && <i style={{ blockSize: `${p.value ? Math.max(2, (p.value / top) * 100) : 0}%` }} />}
                {p.prev > 0 && <b style={{ insetBlockEnd: `${(p.prev / top) * 100}%` }} />}
                <span className="dash-tip" aria-hidden="true">
                  <span>{tip}</span>
                  {!future && <strong className="num">{value}</strong>}
                  <span className="dash-tip-prev">{prevLabel}: <bdi className="num">{prev}</bdi></span>
                </span>
              </div>
              <span className="dash-col-label">{axis}</span>
              <span className="sr-only">{`${tip}: ${future ? '—' : value} (${prevLabel}: ${prev})`}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const Legend = ({ prevLabel, average }: { prevLabel: string; average?: boolean }) => (
  <span className="dash-head-note dash-legend-inline" aria-hidden="true">
    <span><i className="key-bar" />الحالي</span>
    <span><i className="key-prev" />{prevLabel}</span>
    {average && <span><i className="key-avg" />المتوسط</span>}
  </span>
);

const TRIAGE: Array<[number | null, string]> = [[1, 'إنعاش'], [2, 'طارئ جدًا'], [3, 'طارئ'], [4, 'أقل إلحاحًا'], [5, 'غير طارئ'], [null, 'بانتظار الفرز']];

function WaitEr({ w, er, loading, period }: { w?: Dash['waiting']; er?: Dash['er']; loading: boolean; period: Period }) {
  const better = w?.avgMinutes != null && w.prevAvgMinutes != null ? w.avgMinutes - w.prevAvgMinutes : null;
  const erTotal = (er || []).reduce((s, r) => s + r.count, 0);
  const max = Math.max(1, ...(er || []).map((r) => r.count));
  return (
    <section className="chart-card dash-wait" aria-labelledby="dash-wait-title">
      <div className="dash-panel-head"><h2 className="panel-title" id="dash-wait-title">الانتظار والطوارئ</h2></div>
      <a className="dash-wait-clinic" href="../reception/">
        <div><span>ينتظرون الآن في العيادات</span><strong className="num"><V v={w?.now} loading={loading} /></strong></div>
        <div><span>أطول انتظار الآن</span><strong className="num"><V v={w ? (w.longestMinutes ?? '') : undefined} loading={loading}>{`${w?.longestMinutes} د`}</V></strong></div>
        <div>
          <span>{PERIOD_TEXT[period].wait}</span>
          <strong className="num"><V v={w ? (w.avgMinutes ?? '') : undefined} loading={loading}>{`${w?.avgMinutes} د`}</V></strong>
          {better != null && better !== 0 && (
            <span className={`dash-trend ${better < 0 ? 'up' : 'down'}`}><Icon name={better < 0 ? 'down' : 'up'} size={12} /><bdi className="num">{Math.abs(better)} د</bdi></span>
          )}
        </div>
      </a>
      <div className="dash-er-head">
        <h3>الطوارئ المفتوحة حسب الفرز</h3>
        <a className="dash-link" href="../er/"><bdi className="num">{erTotal}</bdi> حالة<Icon name="chevron" size={14} className="dash-chevron" /></a>
      </div>
      {loading && !er ? <span className="dash-skel wide" /> : erTotal === 0
        ? <div className="dash-empty dash-empty-small"><Icon name="check" size={22} /><span>لا توجد حالات طوارئ مفتوحة.</span></div>
        : <ul className="dash-er">
          {TRIAGE.map(([level, label]) => {
            const row = (er || []).find((r) => r.level === level);
            if (!row && level === null) return null;
            const n = row?.count ?? 0;
            return (
              <li key={String(level)} className={n ? '' : 'is-zero'}>
                <span className="dash-er-level" style={{ '--tri': `var(--triage-${level ?? 'none'})` } as CSSProperties}>{level ?? '—'}</span>
                <span className="dash-er-label">{label}</span>
                <span className="dash-er-bar"><i style={{ inlineSize: `${(n / max) * 100}%`, background: `var(--triage-${level ?? 'none'})` }} /></span>
                <strong className="num">{n}</strong>
                <span className="dash-er-wait num">{row?.longestMinutes != null ? `${row.longestMinutes} د` : ''}</span>
              </li>
            );
          })}
        </ul>}
    </section>
  );
}

function Wards({ wards }: { wards: Dash['wards'] }) {
  if (!wards.length) return null;
  return (
    <ul className="dash-wards">
      {wards.map((w) => {
        const rate = w.total ? Math.round((w.occupied / w.total) * 100) : 0;
        return (
          <li key={w.ward}>
            <span className="dash-ward-name">{w.ward}</span>
            <span className={`dash-meter${rate >= 90 ? ' danger' : rate >= 80 ? ' warning' : ''}`}><i style={{ inlineSize: `${rate}%` }} /></span>
            <span className="dash-ward-num num"><bdi>{w.occupied}/{w.total}</bdi></span>
            <span className="dash-ward-free"><bdi className="num">{w.available}</bdi> متاح</span>
          </li>
        );
      })}
    </ul>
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
  const [period, setPeriod] = useState<Period>(() => {
    const saved = localStorage.getItem('dashboard.period');
    return saved === 'week' || saved === 'month' ? saved : 'day';
  });
  const [updated, setUpdated] = useState<Date | null>(null);
  const k = useLoad(async () => { const r = await api<Kpis>('/reports/kpis'); setUpdated(new Date()); return r; });
  const d = useLoad(async () => { const r = await api<Dash>(`/reports/dashboard?period=${period}`); setUpdated(new Date()); return r; }, period);
  const { reload: rk } = k, { reload: rd } = d;
  const refresh = () => { void Promise.all([rk(), rd()]); };
  const choose = (p: Period) => { localStorage.setItem('dashboard.period', p); setPeriod(p); };

  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) { void rk(); void rd(); } }, 60000);
    return () => clearInterval(t);
  }, [rk, rd]);
  useLive(['queue', 'billing', 'beds', 'er', 'lab', 'stock', 'orders'], refresh);

  const kp = k.data || {};
  // A response for another period stays on screen until the new one arrives; don't mix it in.
  const dash = d.data?.period === period ? d.data : undefined;
  const P = PERIOD_TEXT[period];
  const kl = k.loading && !k.data, dl = !dash;
  const busy = k.loading || d.loading;
  const sum = dash?.summary;
  const series = dash?.series || [];
  const unit: Unit = dash?.unit || (period === 'day' ? 'hour' : 'day');
  const money = can('report:financial');
  const revenue = num(sum?.revenue?.now);
  const lastIdx = unit === 'hour' ? cairoHour() : series.length - 1;
  const peak = series.reduce((best, v, i) => ((v.revenue ?? 0) > (series[best]?.revenue || 0) ? i : best), 0);
  const hasRevenue = series.some((v) => (v.revenue ?? 0) > 0 || (v.prevRevenue ?? 0) > 0);
  const hasVisits = series.some((v) => v.visits > 0 || v.prevVisits > 0);
  const visitTotal = series.reduce((s, v) => s + v.visits, 0);
  const rate = num(kp.occupancyRate);
  const peakLabel = series[peak] ? bucketLabels(unit, series[peak].at, peak, series.length).tip : '';

  const kpiRows: Array<[string, unknown]> = [
    ['الفترة', P.suffix],
    ['مرضى جدد', sum?.newPatients.now ?? ''], ['الزيارات', sum?.visits.now ?? ''],
    ...(money ? [['الإيراد', fmt(sum?.revenue?.now, 2)], [`الإيراد — ${P.prev}`, fmt(sum?.revenue?.prev, 2)]] as Array<[string, unknown]> : []),
    ['متوسط الانتظار (دقيقة)', dash?.waiting.avgMinutes ?? ''],
    ['إشغال الأسرّة', rate == null ? '' : `${rate}%`], ['أسرّة متاحة', kp.bedsAvailable ?? ''], ['حالات طوارئ مفتوحة', kp.erOpen ?? ''],
    ['عمليات اليوم', kp.surgeriesToday ?? ''], ['مرضى منوَّمون', kp.activeAdmissions ?? ''], ['طلبات معلقة', kp.pendingOrders ?? ''],
    ['فواتير غير مسددة', kp.unpaidInvoices ?? ''], ...(money ? [['مبالغ غير مسددة', fmt(kp.unpaidAmount, 2)]] as Array<[string, unknown]> : []), ['أصناف تحت الحد الأدنى', kp.lowStockItems ?? ''],
    ...(dash?.wards || []).map((w): [string, unknown] => [`إشغال ${w.ward}`, `${w.occupied}/${w.total}`])
  ];

  return (
    <div className="dash">
      <div className="page-header page-header-row">
        <div>
          <h1 className="page-title">لوحة قيادة المستشفى</h1>
          <p className="page-subtitle">المستشفى في لمحة: المرضى، الإيراد، الأسرّة، الانتظار والتنبيهات.</p>
        </div>
        <div className="dash-actions">
          <Segmented label="الفترة" value={period} options={[['day', PERIOD_TEXT.day.tab], ['week', PERIOD_TEXT.week.tab], ['month', PERIOD_TEXT.month.tab]]} onChange={choose} />
          <span className={`dash-live${k.error || d.error ? ' is-off' : ''}`} role="status">
            <i aria-hidden="true" />
            {updated ? <>آخر تحديث <bdi className="num">{clock(updated)}</bdi></> : 'جارٍ التحميل…'}
          </span>
          <button type="button" className="btn btn-ghost dash-refresh" onClick={refresh} disabled={busy} aria-label="تحديث" title="تحديث">
            <Icon name="refresh" size={16} className={busy ? 'spin' : ''} />
          </button>
          <ExportButtons title={`لوحة القيادة — ${P.suffix}`} meta={[['التاريخ', new Date().toLocaleDateString('en-CA')]]} rows={kpiRows} columns={[
            { label: 'المؤشر', value: (x) => x[0] }, { label: 'القيمة', value: (x) => x[1] }
          ]} />
        </div>
      </div>
      {(k.error || d.error) && <p className="message error" role="alert">{(k.error || d.error)!.message}</p>}

      <div className="dash-kpis">
        <Kpi href="../reception/" icon="people" label={`مرضى جدد — ${P.suffix}`} loading={dl} value={sum ? fmt(sum.newPatients.now) : undefined}>
          <Trend value={sum?.newPatients.change} note={P.compare} />
        </Kpi>
        <Kpi href="../doctor/" icon="visits" label={`الزيارات — ${P.suffix}`} loading={dl} value={sum ? fmt(sum.visits.now) : undefined}>
          <Trend value={sum?.visits.change} note={P.compare} />
        </Kpi>
        {money && <Kpi href="../cashier/" icon="money" label={`الإيراد — ${P.suffix}`} loading={dl} value={sum ? fmt(revenue) : undefined} unit="ج.م">
          <Trend value={sum?.revenue?.change} note={P.compare} />
        </Kpi>}
        <Kpi href="../ward/" icon="bed" label="إشغال الأسرّة الآن" loading={kl} value={rate == null ? undefined : `${rate}%`}>
          <div className={`dash-meter${rate != null && rate >= 90 ? ' danger' : rate != null && rate >= 80 ? ' warning' : ''}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={rate ?? 0} aria-label="إشغال الأسرّة"><i style={{ inlineSize: `${Math.min(100, rate ?? 0)}%` }} /></div>
          {!!kp.bedsTotal && <span className="dash-trend-note"><bdi className="num">{kp.bedsOccupied}</bdi> من <bdi className="num">{kp.bedsTotal}</bdi> سرير مشغول</span>}
        </Kpi>
      </div>

      <div className="dash-row dash-row-main">
        {money && <section className="chart-card dash-revenue" aria-labelledby="dash-rev-title">
          <div className="dash-panel-head">
            <h2 className="panel-title" id="dash-rev-title">{P.revenue}</h2>
            {hasRevenue && <Legend prevLabel={P.prev} />}
          </div>
          <div className="dash-rev-summary">
            <div className="dash-rev-total">
              <strong className="num"><V v={sum ? revenue : undefined} loading={dl}>{fmt(revenue, 2)}</V></strong>
              <span>{`ج.م — ${P.suffix}`}</span>
            </div>
            <dl className="dash-rev-stats">
              <div><dt>{P.prev}</dt><dd className="num"><V v={sum ? fmt(sum.revenue?.prev) : undefined} loading={dl} /></dd></div>
              <div><dt>{unit === 'hour' ? 'ساعة الذروة' : 'أعلى يوم'}</dt><dd className="num"><V v={dash ? (series.some((v) => (v.revenue ?? 0) > 0) ? peakLabel : '') : undefined} loading={dl} /></dd></div>
              <div><dt>{P.per}</dt><dd className="num"><V v={sum ? fmt((revenue ?? 0) / (lastIdx + 1)) : undefined} loading={dl} /></dd></div>
              <div><dt>غير مسدد الآن</dt><dd className="num"><V v={k.data ? fmt(kp.unpaidAmount) : undefined} loading={kl} /></dd></div>
            </dl>
          </div>
          {dl ? <div className="dash-series"><span className="dash-skel block" /></div>
            : hasRevenue ? <SeriesChart points={series.map((v) => ({ at: v.at, value: v.revenue ?? 0, prev: v.prevRevenue ?? 0 }))} unit={unit} money prevLabel={P.prev} />
              : <div className="dash-empty dash-empty-chart"><Icon name="receipt" size={28} /><span>لا توجد فواتير معتمدة في هذه الفترة ولا في الفترة السابقة.</span></div>}
        </section>}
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
            sub={k.data && money ? <><bdi className="num">{fmt(kp.unpaidAmount)}</bdi> ج.م</> : undefined} />
          <Op href="../inventory/" icon="box" label="أصناف تحت الحد الأدنى" value={kp.lowStockItems} loading={kl} tone={(kp.lowStockItems ?? 0) > 0 ? 'warning' : ''} />
        </div>
      </section>

      <div className="dash-row dash-row-bottom">
        <section className="chart-card" aria-labelledby="dash-flow-title">
          <div className="dash-panel-head">
            <h2 className="panel-title" id="dash-flow-title">{P.visits}</h2>
            {dash && hasVisits && <Legend prevLabel={P.prev} average />}
          </div>
          {dash && hasVisits && <p className="dash-flow-total"><span><bdi className="num">{fmt(visitTotal)}</bdi> زيارة</span><span>{P.per} <bdi className="num">{fmt(visitTotal / (lastIdx + 1))}</bdi></span></p>}
          {dl ? <div className="dash-series"><span className="dash-skel block" /></div>
            : hasVisits ? <SeriesChart points={series.map((v) => ({ at: v.at, value: v.visits, prev: v.prevVisits }))} unit={unit} prevLabel={P.prev} average />
              : <div className="dash-empty dash-empty-chart"><Icon name="visits" size={28} /><span>لا توجد زيارات مسجلة في هذه الفترة.</span></div>}
        </section>
        <WaitEr w={dash?.waiting} er={dash?.er} loading={dl} period={period} />
      </div>

      <section className="chart-card dash-beds-panel" aria-labelledby="dash-beds-title">
        <div className="dash-panel-head">
          <h2 className="panel-title" id="dash-beds-title">الأسرّة حسب القسم</h2>
          <a className="dash-link" href="../ward/">الأقسام الداخلية<Icon name="chevron" size={14} className="dash-chevron" /></a>
        </div>
        {k.data && !kp.bedsTotal
          ? <div className="dash-empty dash-empty-chart"><Icon name="bed" size={28} /><span>لم تُعرَّف أسرّة لهذا الفرع بعد.</span></div>
          : <div className="dash-beds-body"><BedGauge k={kp} loading={kl} /><Wards wards={dash?.wards || []} /></div>}
      </section>
    </div>
  );
}
