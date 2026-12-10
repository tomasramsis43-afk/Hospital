import { useState } from 'react';
import { api, user } from '../../lib/legacy';
import { useLoad } from '../../lib/hooks';
import { Segmented } from '../../components/Segmented';
import { ExportButtons } from '../../components/ExportButtons';

type Kpi = { value: number; delta: number | null };
type Doctor = { name: string; department: string; visits: number; revenue: number; share: number; categories: Record<string, { revenue: number; share: number }> };
type Mgmt = {
  kpis: { revenue: Kpi; cash: Kpi; credit: Kpi; newPatients: Kpi };
  departments: Array<{ category: string; amount: number }>;
  beds: { percent: number; occupied: number; total: number };
  waiting: { targetMinutes: number; bySpecialty: Array<{ specialty: string; avgMinutes: number }> };
  doctors: Doctor[];
  receivables: { total: number; d30: number; d60: number; d90: number; over90: number };
  alerts: Array<{ code: string; level: string; amount?: number; minutes?: number; target?: number; count?: number }>;
};
type Beds = { rate: number | null; occupied: number; total: number };
type Short = { amount: number; count: number };
type Branch = { name: string; code: string; revenue: Kpi; cash: Kpi; invoices: number; newPatients: Kpi; visits: number; avgWaitMin: number | null; beds: Beds; erOpen: number; lowStock: number; cashShortage: Short };
type Group = { totals: { revenue: number; cash: number; invoices: number; newPatients: number; visits: number; beds: Beds; erOpen: number; lowStock: number; cashShortage: Short }; branches: Branch[] };
type Period = 'day' | 'week' | 'month';

const CATEGORY: Record<string, string> = {
  clinic: 'العيادات', dental: 'الأسنان', lab: 'المعمل', radiology: 'الأشعة', pharmacy: 'الصيدلية', emergency: 'الطوارئ',
  inpatient: 'الداخلي', intermediate: 'الوسيط', icu: 'العناية المركزة', nursery: 'الحضانة', dialysis: 'الغسيل الكلوي',
  procedure: 'الإجراءات', room: 'الإقامة', nursing: 'التمريض', other: 'أخرى'
};
const PERIODS: Array<[Period, string]> = [['day', 'اليوم'], ['week', 'آخر 7 أيام'], ['month', 'آخر 30 يوماً']];
const catName = (c: string) => CATEGORY[c] || c;
const n0 = (n: unknown) => Number(n || 0).toLocaleString('ar-EG-u-nu-latn', { maximumFractionDigits: 0 });
const egp = (n: unknown) => `${n0(n)} ج.م`;
const stamp = () => new Date().toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

function Delta({ v }: { v: number | null | undefined }) {
  if (v == null) return <span className="delta none">لا مقارنة</span>;
  return <span className={`delta ${v >= 0 ? 'up' : 'down'}`}>{`${v >= 0 ? '▲' : '▼'} ${Math.abs(v)}%`}</span>;
}
function alertText(a: Mgmt['alerts'][number]) {
  switch (a.code) {
    case 'claims_over_90': return `مستحقات متأخرة أكثر من 90 يوماً بقيمة ${egp(a.amount)} — تحتاج متابعة مع الجهة المتعاقدة.`;
    case 'clinic_wait': return `متوسط انتظار العيادات ${n0(a.minutes)} دقيقة، أعلى من الهدف (${n0(a.target)} دقيقة).`;
    case 'cash_shortage': return `عجز في الخزنة بقيمة ${egp(a.amount)} في ${n0(a.count)} وردية خلال آخر 48 ساعة.`;
    case 'low_stock': return `${n0(a.count)} صنف وصل لحد الطلب أو أقل في المخازن.`;
    default: return a.code;
  }
}
const pctBeds = (b: Beds) => (b.rate == null ? '—' : `${b.rate}% (${n0(b.occupied)}/${n0(b.total)})`);
const wait = (m: number | null) => (m == null ? '—' : `${n0(m)} د`);
const short = (c: Short) => (c.count ? `${egp(c.amount)} في ${n0(c.count)} وردية` : '—');

function BranchView({ d, label }: { d: Mgmt; label: string }) {
  const [category, setCategory] = useState<string | null>(null);
  const k = d.kpis;
  const max = Math.max(...d.departments.map((x) => x.amount), 1);
  const target = d.waiting.targetMinutes;
  const rows = d.doctors
    .map((x) => (category ? (x.categories[category] ? { ...x, shown: x.categories[category] } : null) : { ...x, shown: { revenue: x.revenue, share: x.share } }))
    .filter((x): x is Doctor & { shown: { revenue: number; share: number } } => !!x)
    .sort((a, b) => b.shown.revenue - a.shown.revenue);
  const r = d.receivables;
  return (
    <>
      <section className="kpis" aria-label="المؤشرات الرئيسية">
        {([['الإيراد', egp(k.revenue.value), k.revenue.delta], ['المحصّل (بعد المرتجعات)', egp(k.cash.value), k.cash.delta], ['آجل على الجهات المتعاقدة', egp(k.credit.value), k.credit.delta], ['مرضى جدد', n0(k.newPatients.value), k.newPatients.delta]] as Array<[string, string, number | null]>)
          .map(([l, v, dl]) => <div className="panel kpi" key={l}><div className="label">{l}</div><div className="value">{v}</div><Delta v={dl} /></div>)}
      </section>
      <div className="cols">
        <section className="panel">
          <div className="h2-row"><h2>الإيراد حسب القسم <span className="muted">(اضغط على قسم لتصفية الأطباء)</span></h2>
            <ExportButtons title="الإيراد حسب القسم" subtitle={label} rows={d.departments} columns={[
              { label: 'القسم', tr: true, value: (x) => catName(x.category) }, { label: 'الإيراد', type: 'money', total: true, value: (x) => x.amount }
            ]} /></div>
          <div className="bars">{d.departments.length ? d.departments.map((x) => (
            <button type="button" className="bar-row" key={x.category} aria-pressed={category === x.category} onClick={() => setCategory(category === x.category ? null : x.category)}>
              <span>{catName(x.category)}</span><span className="track"><span className="fill" style={{ width: `${(x.amount / max) * 100}%` }} /></span><span className="num">{n0(x.amount)}</span>
            </button>
          )) : <div className="muted">لا توجد فواتير في هذه الفترة.</div>}</div>
        </section>
        <section className="panel">
          <h2>إشغال الأسرّة</h2>
          <div className="ring">
            <svg width="96" height="96" viewBox="0 0 36 36" role="img" aria-label="نسبة الإشغال">
              <circle cx="18" cy="18" r="15.9" fill="none" stroke="var(--color-surface-tint)" strokeWidth="4" />
              {d.beds.percent > 0 && <circle cx="18" cy="18" r="15.9" fill="none" stroke="var(--color-accent)" strokeWidth="4" strokeDasharray={`${d.beds.percent} ${100 - d.beds.percent}`} transform="rotate(-90 18 18)" strokeLinecap="round" />}
              <text x="18" y="20.5" textAnchor="middle" fontSize="7.5" fontWeight="700" fill="var(--color-text-primary)">{`${d.beds.percent}%`}</text>
            </svg>
            <div className="muted">{d.beds.total ? `${n0(d.beds.occupied)} سريراً مشغولاً من ${n0(d.beds.total)} (الحالة الحالية)` : 'لا توجد أسرّة مسجلة.'}</div>
          </div>
          <div className="h2-row"><h2>متوسط انتظار العيادات</h2>
            <ExportButtons title="متوسط انتظار العيادات" subtitle={label} meta={[['الهدف (دقيقة)', target], ['إشغال الأسرّة', `${d.beds.percent}% (${d.beds.occupied}/${d.beds.total})`]]} rows={d.waiting.bySpecialty} columns={[
              { label: 'التخصص', value: (w) => w.specialty }, { label: 'متوسط الانتظار (دقيقة)', type: 'number', value: (w) => w.avgMinutes },
              { label: 'الحالة', tr: true, value: (w) => (w.avgMinutes > target ? 'أعلى من الهدف' : 'ضمن الهدف') }
            ]} /></div>
          <div className="bars">{d.waiting.bySpecialty.length ? d.waiting.bySpecialty.map((w) => (
            <div className="bar-row" key={w.specialty}>
              <span>{w.specialty}</span>
              <span className="track"><span className={`fill ${w.avgMinutes > target ? 'warn' : 'ok'}`} style={{ width: `${Math.min((w.avgMinutes / (target * 1.5)) * 100, 100)}%` }} /></span>
              <span className="num">{`${n0(w.avgMinutes)} د`}</span>
            </div>
          )) : <div className="muted">لا توجد زيارات تم استدعاؤها في هذه الفترة.</div>}</div>
        </section>
      </div>
      <div className="cols">
        <section className="panel">
          <h2>{category ? `أداء الأطباء — ${catName(category)}` : 'أداء الأطباء'}</h2>
          <div className="scroll"><table>
            <thead><tr><th>الطبيب</th><th>القسم</th><th className="n">الكشوفات</th><th className="n">الإيراد</th><th className="n">نصيب الطبيب</th></tr></thead>
            <tbody>{rows.length ? rows.map((x, i) => (
              <tr key={i}><td>{x.name}</td><td>{x.department}</td><td className="n">{n0(x.visits)}</td><td className="n">{n0(x.shown.revenue)}</td><td className="n">{n0(x.shown.share)}</td></tr>
            )) : <tr><td colSpan={5}>لا يوجد أطباء بإيراد في هذا القسم.</td></tr>}</tbody>
          </table></div>
        </section>
        <section className="panel">
          <div className="h2-row"><h2>مستحقات شركات التأمين والتعاقدات</h2>
            <ExportButtons title="أعمار مستحقات شركات التأمين والتعاقدات" subtitle={label} rows={[['0–30 يوم', r.d30], ['31–60', r.d60], ['61–90', r.d90], ['أكثر من 90', r.over90]] as Array<[string, number]>} columns={[
              { label: 'العمر', value: (x) => x[0] }, { label: 'المستحق', type: 'money', total: true, value: (x) => x[1] }
            ]} /></div>
          <div className="muted">{`إجمالي المستحق على الجهات: ${egp(r.total)}`}</div>
          <div className="aging">
            {([['0–30 يوم', r.d30, ''], ['31–60', r.d60, ''], ['61–90', r.d90, ''], ['أكثر من 90', r.over90, 'late']] as Array<[string, number, string]>)
              .map(([l, v, cls]) => <div className={cls} key={l}><b>{n0(v)}</b>{l}</div>)}
          </div>
          <div className="h2-row"><h2>تنبيهات تحتاج قراراً</h2>
            <ExportButtons title="تنبيهات تحتاج قراراً" subtitle={label} rows={d.alerts} columns={[
              { label: 'المستوى', value: (a) => a.level }, { label: 'التنبيه', value: alertText }
            ]} /></div>
          {d.alerts.length ? d.alerts.map((a, i) => <div className={`alert ${a.level}`} key={i}>{alertText(a)}</div>) : <div className="muted">لا توجد تنبيهات الآن.</div>}
        </section>
      </div>
    </>
  );
}

function GroupView({ g }: { g: Group }) {
  const t = g.totals;
  return (
    <>
      <section className="kpis" aria-label="إجمالي المجموعة">
        {([['إيراد كل الفروع', egp(t.revenue)], ['المحصّل في كل الفروع', egp(t.cash)], ['مرضى جدد', n0(t.newPatients)], ['إشغال الأسرّة', t.beds.rate == null ? '—' : `${t.beds.rate}%`]] as Array<[string, string]>)
          .map(([l, v]) => <div className="panel kpi" key={l}><div className="label">{l}</div><div className="value">{v}</div></div>)}
      </section>
      <section className="panel group">
        <div className="h2-row"><h2>مقارنة الفروع</h2>
          <ExportButtons title="مقارنة الفروع" rows={g.branches} columns={[
            { label: 'الفرع', value: (b) => b.name }, { label: 'الإيراد', type: 'money', total: true, value: (b) => b.revenue.value }, { label: 'المحصّل', type: 'money', total: true, value: (b) => b.cash.value },
            { label: 'الفواتير', type: 'number', total: true, value: (b) => b.invoices }, { label: 'مرضى جدد', type: 'number', total: true, value: (b) => b.newPatients.value },
            { label: 'الزيارات', type: 'number', total: true, value: (b) => b.visits }, { label: 'متوسط الانتظار', value: (b) => wait(b.avgWaitMin) }, { label: 'إشغال الأسرّة', value: (b) => pctBeds(b.beds) },
            { label: 'طوارئ مفتوحة', type: 'number', total: true, value: (b) => b.erOpen }, { label: 'نواقص', type: 'number', total: true, value: (b) => b.lowStock }, { label: 'عجز الخزنة', value: (b) => short(b.cashShortage) }
          ]} /></div>
        <div className="scroll"><table data-no-search data-no-export>
          <thead><tr>
            <th>الفرع</th><th className="n">الإيراد</th><th className="n">المحصّل</th><th className="n">الفواتير</th>
            <th className="n">مرضى جدد</th><th className="n">الزيارات</th><th className="n">متوسط الانتظار</th>
            <th className="n">إشغال الأسرّة</th><th className="n">طوارئ مفتوحة</th><th className="n">أصناف تحت الحد</th><th className="n">عجز الخزنة (48 ساعة)</th>
          </tr></thead>
          <tbody>{g.branches.length ? g.branches.map((b) => (
            <tr key={b.code}>
              <td><b>{b.name}</b> <bdi className="muted">{b.code}</bdi></td>
              <td className="n">{egp(b.revenue.value)}<Delta v={b.revenue.delta} /></td>
              <td className="n">{egp(b.cash.value)}</td><td className="n">{n0(b.invoices)}</td>
              <td className="n">{n0(b.newPatients.value)}</td><td className="n">{n0(b.visits)}</td>
              <td className="n">{wait(b.avgWaitMin)}</td><td className="n">{pctBeds(b.beds)}</td>
              <td className={`n${b.erOpen ? ' warn' : ''}`}>{n0(b.erOpen)}</td>
              <td className={`n${b.lowStock ? ' warn' : ''}`}>{n0(b.lowStock)}</td>
              <td className={`n${b.cashShortage.count ? ' bad' : ''}`}>{short(b.cashShortage)}</td>
            </tr>
          )) : <tr><td colSpan={11}>لا توجد فروع مفعّلة.</td></tr>}</tbody>
          {g.branches.length > 1 && (
            <tfoot><tr>
              <td>الإجمالي</td><td className="n">{egp(t.revenue)}</td><td className="n">{egp(t.cash)}</td><td className="n">{n0(t.invoices)}</td>
              <td className="n">{n0(t.newPatients)}</td><td className="n">{n0(t.visits)}</td><td className="n">—</td><td className="n">{pctBeds(t.beds)}</td>
              <td className="n">{n0(t.erOpen)}</td><td className="n">{n0(t.lowStock)}</td><td className="n">{short(t.cashShortage)}</td>
            </tr></tfoot>
          )}
        </table></div>
      </section>
    </>
  );
}

export function Screen() {
  const [period, setPeriod] = useState<Period>('day');
  const [scope, setScope] = useState<'branch' | 'group'>('branch');
  const isAdmin = (user()?.roles || []).includes('super_admin');
  const { data, error } = useLoad(async () => ({
    scope,
    body: scope === 'group' ? await api<Group>(`/reports/group?period=${period}`) : await api<Mgmt>(`/reports/management?period=${period}`),
    at: stamp()
  }), `${scope}|${period}`);
  const label = PERIODS.find(([p]) => p === period)![1];

  return (
    <div className="mgmt">
      <div className="page-header">
        <h1 className="page-title">لوحة متابعة الإدارة</h1>
        <p className="page-subtitle">الإيراد والتحصيل والإشغال وأداء الأطباء ومستحقات التعاقدات في مكان واحد.</p>
      </div>
      <div className="toolbar">
        <div className="row-actions">
          <Segmented label="الفترة" value={period} options={PERIODS} onChange={setPeriod} />
          {isAdmin && <Segmented label="النطاق" value={scope} options={[['branch', 'هذا الفرع'], ['group', 'كل الفروع']]} onChange={setScope} />}
        </div>
        {data && <span className="muted">{`${label} · آخر تحديث ${data.at}`}</span>}
        {data?.scope === 'branch' && data.scope === scope && (() => {
          const k = (data.body as Mgmt).kpis;
          const list: Array<[string, Kpi]> = [['الإيراد', k.revenue], ['المحصّل (بعد المرتجعات)', k.cash], ['آجل على الجهات المتعاقدة', k.credit], ['مرضى جدد', k.newPatients]];
          return <ExportButtons title="ملخص مؤشرات الإدارة" subtitle={label} rows={list} columns={[
            { label: 'المؤشر', value: (x) => x[0] }, { label: 'القيمة', type: 'number', value: (x) => x[1].value }, { label: 'التغير %', type: 'number', value: (x) => x[1].delta ?? '' }
          ]} />;
        })()}
      </div>
      {error && <p className="message error" role="alert">{error.status === 403 ? 'هذه اللوحة متاحة للإدارة والمالية فقط.' : error.message}</p>}
      {data && data.scope === scope && (data.scope === 'group' ? <GroupView g={data.body as Group} /> : <BranchView d={data.body as Mgmt} label={label} />)}
    </div>
  );
}
