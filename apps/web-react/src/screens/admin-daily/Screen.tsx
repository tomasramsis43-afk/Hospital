import { useEffect, useRef, useState } from 'react';
import { api, exportFromContainer, user } from '../../lib/legacy';
import { useLoad } from '../../lib/hooks';
import { ExportButtons } from '../../components/ExportButtons';
import { SCREENS } from '../../shell/nav-data';

type Shift = { id: number; name: string; start: string; end: string; started: boolean; assigned: number; present: number; absent: number; onLeave: number; shortage: number };
type Report = {
  date: string; isToday: boolean; liveOnly: string[]; generatedAt: string;
  summary: { activeStaff: number; attendancePct: number | null; shortage: number; bedsAvailable: number; faults: number; incidents: number; workOrders: number; complaints: number; urgentPending: number };
  staff: { active: number; shifts: Shift[]; absentees: Array<{ name: string; department: string; shift: string; recorded: boolean }> };
  faults: Array<{ code: string; name: string; location: string; reason: 'maintenance' | 'overdue'; since: string | null }>;
  workOrders: {
    open: Array<{ number: string; title: string; category: string; priority: string; status: string; location: string; department: string; assignee: string; reportedAt: string }>;
    openTotal: number; reported: number; completed: number;
  };
  complaints: { items: Array<{ number: string; kind: string; category: string; priority: string; status: string; department: string; receivedAt: string }>; overdue: number };
  alerts: {
    licenses: Array<{ name: string; authority: string; expiry: string; daysLeft: number; renewing: boolean }>;
    visitorsInside: number; pmOverdue: number; vehiclesOut: number; findingsOverdue: number;
  };
  beds: { total: number; byStatus: Record<string, number>; byWard: Array<{ ward: string; available: number; total: number }> };
  incidents: { items: Array<{ id: number; title: string; category: string; severity: string; status: string; createdAt: string }>; byCategory: Record<string, number>; complaints: number };
  pending: {
    purchase: Array<{ number: string; priority: string; status: string; department: string; requiredBy: string | null; since: string }>;
    expenses: Array<{ number: string; amount: number; beneficiary: string; since: string }>;
    supplierPayments: Array<{ id: number; supplier: string; amount: number; since: string }>;
    approvals: Array<{ id: number; workflow: string; entityType: string; amount: number | null; since: string }>;
  };
};

const CATEGORY: Record<string, string> = { clinical: 'سريري', medication: 'دوائي', fall: 'سقوط', infection: 'عدوى', complaint: 'شكوى', other: 'أخرى' };
const SEVERITY: Record<string, string> = { sentinel: 'جسيم', major: 'كبير', moderate: 'متوسط', minor: 'بسيط' };
const STATUS: Record<string, string> = { open: 'مفتوح', investigating: 'قيد التحقيق', resolved: 'تم الحل', closed: 'مغلق' };
const BED: Array<[string, string]> = [['available', 'متاح'], ['occupied', 'مشغول'], ['reserved', 'محجوز'], ['cleaning', 'تنظيف'], ['maintenance', 'صيانة']];
const PRIORITY: Record<string, string> = { urgent: 'عاجل', high: 'عالي', normal: 'عادي' };
const WO_STATUS: Record<string, string> = { open: 'مفتوح', assigned: 'مُسند لفني', in_progress: 'جاري التنفيذ', on_hold: 'معلق' };
const KIND: Record<string, string> = { complaint: 'شكوى', suggestion: 'مقترح', praise: 'شكر' };
const C_STATUS: Record<string, string> = { new: 'جديدة', assigned: 'محولة للمسؤول', resolved: 'تم الحل', closed: 'مغلق' };
const C_CATEGORY: Record<string, string> = {
  waiting: 'الانتظار', staff_behavior: 'تعامل الموظفين', medical: 'الرعاية الطبية', nursing: 'التمريض', cleanliness: 'النظافة', food: 'الطعام',
  billing: 'الحسابات والفواتير', facility: 'المبنى والمرافق', appointments: 'المواعيد', security: 'الأمن', other: 'أخرى'
};

const n0 = (n: unknown) => Number(n || 0).toLocaleString('ar-EG-u-nu-latn', { maximumFractionDigits: 0 });
const egp = (n: unknown) => `${n0(n)} ج.م`;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('ar-EG-u-nu-latn', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const day = (iso: string | null) => (iso ? String(iso).slice(0, 10) : '—');
const cairoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());

/** A link to a screen, shown only when this user may open it. */
function Open({ to }: { to: string }) {
  const roles = user()?.roles || [];
  const row = SCREENS.find((r) => r[0] === to);
  const ok = !!row && (roles.includes('super_admin') || row[3] === '*' || row[3].some((r) => roles.includes(r)));
  return ok ? <a className="open-link" href={`../${to}/`}>فتح</a> : null;
}

function Section({ id, title, live, open, children }: { id: string; title: string; live?: boolean; open?: string; children: React.ReactNode }) {
  return (
    <section className="panel ad-section" aria-labelledby={`h-${id}`}>
      <div className="h2-row">
        <h2 id={`h-${id}`}>{title}{live && <span className="live-tag">الوضع الحالي</span>}</h2>
        {open && <Open to={open} />}
      </div>
      {children}
    </section>
  );
}

const Empty = ({ text }: { text: string }) => <p className="muted empty">{text}</p>;

export function Screen() {
  const [date, setDate] = useState(cairoToday);
  const ref = useRef<HTMLDivElement>(null);
  const { data, error, loading, reload } = useLoad(() => api<Report>(`/reports/admin-daily?date=${date}`), date);

  // Today's report refreshes itself every 5 minutes.
  useEffect(() => {
    if (!data?.isToday) return undefined;
    const t = window.setInterval(() => { void reload(); }, 5 * 60 * 1000);
    return () => window.clearInterval(t);
  }, [data?.isToday, reload]);

  const d = data;
  const live = (k: string) => !!d?.liveOnly.includes(k);
  const pendingCount = d ? d.pending.purchase.length + d.pending.expenses.length + d.pending.supplierPayments.length + d.pending.approvals.length : 0;

  return (
    <div className="admin-daily">
      <div className="page-header">
        <h1 className="page-title">التقرير الإداري اليومي</h1>
        <p className="page-subtitle">الحضور وعجز الورديات، والأعطال، والأسرة الجاهزة، والشكاوى والأحداث، والطلبات العاجلة المعلقة.</p>
      </div>
      <div className="toolbar">
        <div className="row-actions">
          <label className="date-field">
            <span>التاريخ</span>
            <input type="date" value={date} max={cairoToday()} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </label>
          <button className="btn" type="button" onClick={() => void reload()} disabled={loading}>تحديث</button>
        </div>
        {d && <span className="muted">{`آخر تحديث ${when(d.generatedAt)}`}</span>}
        {d && <ExportButtons title="التقرير الإداري اليومي" subtitle={d.date} source={() => exportFromContainer(ref.current)} />}
      </div>

      {error && <p className="message error" role="alert">{error.status === 403 ? 'هذا التقرير متاح للمدير الإداري والمدير العام فقط.' : error.message}</p>}

      {d && (
        <div ref={ref}>
          <section className="kpis" aria-label="ملخص اليوم">
            {([
              ['نسبة الحضور', d.summary.attendancePct == null ? '—' : `${d.summary.attendancePct}%`, ''],
              ['عجز الورديات', n0(d.summary.shortage), d.summary.shortage ? 'warn' : ''],
              ['أسرّة جاهزة', n0(d.summary.bedsAvailable), ''],
              ['أوامر شغل مفتوحة', n0(d.summary.workOrders), d.summary.workOrders ? 'warn' : ''],
              ['أعطال الأجهزة', n0(d.summary.faults), d.summary.faults ? 'warn' : ''],
              ['الشكاوى والأحداث', n0(d.summary.incidents + d.summary.complaints), ''],
              ['طلبات معلقة', n0(d.summary.urgentPending), d.summary.urgentPending ? 'warn' : '']
            ] as Array<[string, string, string]>).map(([l, v, c]) => (
              <div className={`panel kpi ${c}`} key={l}><div className="label">{l}</div><div className="value">{v}</div></div>
            ))}
          </section>

          <Section id="staff" title="الحضور والغياب وعجز الورديات" open="hr">
            <p className="muted">{`الموظفون النشطون: ${n0(d.staff.active)}`}</p>
            {d.staff.shifts.length ? (
              <div className="scroll"><table>
                <thead><tr><th>الوردية</th><th>الوقت</th><th className="n">الموزعون</th><th className="n">حاضر</th><th className="n">غائب</th><th className="n">إجازة</th><th className="n">العجز</th></tr></thead>
                <tbody>{d.staff.shifts.map((s) => (
                  <tr key={s.id}>
                    <td>{s.name}{!s.started && <span className="muted"> (لم تبدأ)</span>}</td>
                    <td><bdi>{`${s.start}–${s.end}`}</bdi></td>
                    <td className="n">{n0(s.assigned)}</td><td className="n">{n0(s.present)}</td><td className="n">{n0(s.absent)}</td>
                    <td className="n">{n0(s.onLeave)}</td><td className={`n ${s.shortage ? 'bad' : ''}`}>{n0(s.shortage)}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : <Empty text="لا يوجد توزيع على الورديات لهذا اليوم." />}
            <h3>الغائبون</h3>
            {d.staff.absentees.length ? (
              <div className="scroll"><table>
                <thead><tr><th>الموظف</th><th>القسم</th><th>الوردية</th><th>الحالة</th></tr></thead>
                <tbody>{d.staff.absentees.map((a, i) => (
                  <tr key={i}><td>{a.name}</td><td>{a.department}</td><td>{a.shift}</td><td>{a.recorded ? 'مسجل غائب' : 'لم يسجل حضوراً'}</td></tr>
                ))}</tbody>
              </table></div>
            ) : <Empty text="لا يوجد غياب." />}
          </Section>

          <div className="cols">
            <Section id="faults" title="أعطال الأجهزة" live={live('faults')} open="equipment">
              <p className="muted">الأجهزة الطبية في الصيانة أو التي فات موعد صيانتها. أعطال المبنى والمرافق في أوامر الشغل.</p>
              {d.faults.length ? (
                <div className="scroll"><table>
                  <thead><tr><th>الكود</th><th>الجهاز</th><th>المكان</th><th>الحالة</th><th>منذ</th></tr></thead>
                  <tbody>{d.faults.map((f) => (
                    <tr key={f.code}><td><bdi>{f.code}</bdi></td><td>{f.name}</td><td>{f.location || '—'}</td>
                      <td className={f.reason === 'maintenance' ? 'bad' : 'warn'}>{f.reason === 'maintenance' ? 'في الصيانة' : 'فات موعد الصيانة'}</td>
                      <td>{f.reason === 'maintenance' ? when(f.since) : day(f.since)}</td></tr>
                  ))}</tbody>
                </table></div>
              ) : <Empty text="لا توجد أعطال أجهزة قائمة." />}
            </Section>

            <Section id="beds" title="الغرف والأسرّة الجاهزة للتسكين" live={live('beds')} open="ward">
              {d.beds.total ? (
                <>
                  <div className="bed-strip">{BED.map(([k, l]) => (
                    <div key={k} className={k}><b>{n0(d.beds.byStatus[k])}</b>{l}</div>
                  ))}</div>
                  <div className="scroll"><table>
                    <thead><tr><th>الجناح</th><th className="n">جاهز</th><th className="n">الإجمالي</th></tr></thead>
                    <tbody>{d.beds.byWard.map((w) => (
                      <tr key={w.ward}><td>{w.ward}</td><td className="n">{n0(w.available)}</td><td className="n">{n0(w.total)}</td></tr>
                    ))}</tbody>
                  </table></div>
                </>
              ) : <Empty text="لا توجد أسرّة مسجلة." />}
            </Section>
          </div>

          <Section id="work-orders" title="أعطال المرافق وأوامر الشغل" live={live('workOrders')} open="maintenance">
            <p className="muted">{`بلاغات اليوم: ${n0(d.workOrders.reported)} · تم إصلاحها اليوم: ${n0(d.workOrders.completed)} · المفتوحة الآن: ${n0(d.workOrders.openTotal)}`}</p>
            {d.workOrders.open.length ? (
              <div className="scroll"><table>
                <thead><tr><th>الرقم</th><th>العطل</th><th>المكان</th><th>الأولوية</th><th>الحالة</th><th>الفني</th><th>منذ</th></tr></thead>
                <tbody>{d.workOrders.open.map((w) => (
                  <tr key={w.number}><td><bdi>{w.number}</bdi></td><td>{w.title}</td><td>{[w.department, w.location].filter(Boolean).join(' — ') || '—'}</td>
                    <td className={w.priority === 'urgent' ? 'bad' : w.priority === 'high' ? 'warn' : ''}>{PRIORITY[w.priority] || w.priority}</td>
                    <td>{WO_STATUS[w.status] || w.status}</td><td>{w.assignee || '—'}</td><td>{when(w.reportedAt)}</td></tr>
                ))}</tbody>
              </table></div>
            ) : <Empty text="لا توجد أوامر شغل مفتوحة." />}
          </Section>

          <Section id="complaints" title={d.isToday ? 'الشكاوى والمقترحات — آخر 24 ساعة' : 'الشكاوى والمقترحات'} open="complaints">
            {!!d.complaints.overdue && <p className="bad-note">{`شكاوى مفتوحة منذ أكثر من 72 ساعة: ${n0(d.complaints.overdue)}`}</p>}
            {d.complaints.items.length ? (
              <div className="scroll"><table>
                <thead><tr><th>الرقم</th><th>النوع</th><th>التصنيف</th><th>القسم</th><th>الأولوية</th><th>الحالة</th><th>الوقت</th></tr></thead>
                <tbody>{d.complaints.items.map((c) => (
                  <tr key={c.number}><td><bdi>{c.number}</bdi></td><td>{KIND[c.kind] || c.kind}</td><td>{C_CATEGORY[c.category] || c.category}</td>
                    <td>{c.department || '—'}</td><td className={c.priority === 'urgent' ? 'bad' : ''}>{PRIORITY[c.priority] || c.priority}</td>
                    <td>{C_STATUS[c.status] || c.status}</td><td>{when(c.receivedAt)}</td></tr>
                ))}</tbody>
              </table></div>
            ) : <Empty text="لا توجد شكاوى أو مقترحات." />}
          </Section>

          <Section id="incidents" title={d.isToday ? 'أحداث الجودة — آخر 24 ساعة' : 'أحداث الجودة'} open="quality">
            <p className="muted">{`الشكاوى: ${n0(d.incidents.complaints)} · تظهر أيضاً البلاغات الجسيمة والكبيرة التي ما زالت مفتوحة.`}</p>
            {d.incidents.items.length ? (
              <div className="scroll"><table>
                <thead><tr><th>البلاغ</th><th>النوع</th><th>الخطورة</th><th>الحالة</th><th>الوقت</th></tr></thead>
                <tbody>{d.incidents.items.map((i) => (
                  <tr key={i.id}><td>{i.title}</td><td>{CATEGORY[i.category] || i.category}</td>
                    <td className={i.severity === 'sentinel' || i.severity === 'major' ? 'bad' : ''}>{SEVERITY[i.severity] || i.severity}</td>
                    <td>{STATUS[i.status] || i.status}</td><td>{when(i.createdAt)}</td></tr>
                ))}</tbody>
              </table></div>
            ) : <Empty text="لا توجد شكاوى أو أحداث." />}
          </Section>

          <Section id="alerts" title="تنبيهات إدارية" live={live('alerts')} open="compliance">
            <ul className="alert-counts">
              <li className={d.alerts.pmOverdue ? 'warn' : ''}><b>{n0(d.alerts.pmOverdue)}</b>صيانة وقائية متأخرة</li>
              <li className={d.alerts.findingsOverdue ? 'warn' : ''}><b>{n0(d.alerts.findingsOverdue)}</b>ملاحظات تفتيش متأخرة</li>
              <li><b>{n0(d.alerts.visitorsInside)}</b>زوار داخل المستشفى</li>
              <li><b>{n0(d.alerts.vehiclesOut)}</b>مركبات في الطريق</li>
            </ul>
            <h3>تراخيص منتهية أو تقترب من الانتهاء</h3>
            {d.alerts.licenses.length ? (
              <div className="scroll"><table>
                <thead><tr><th>الترخيص</th><th>الجهة</th><th>الانتهاء</th><th>المتبقي</th><th>التجديد</th></tr></thead>
                <tbody>{d.alerts.licenses.map((l, i) => (
                  <tr key={i}><td>{l.name}</td><td>{l.authority}</td><td>{l.expiry}</td>
                    <td className={l.daysLeft < 0 ? 'bad' : 'warn'}>{l.daysLeft < 0 ? `منتهي منذ ${n0(-l.daysLeft)} يوم` : `${n0(l.daysLeft)} يوم`}</td>
                    <td>{l.renewing ? 'جاري التجديد' : 'لم يبدأ'}</td></tr>
                ))}</tbody>
              </table></div>
            ) : <Empty text="كل التراخيص سارية." />}
          </Section>

          <Section id="pending" title="طلبات الشراء والصرف العاجلة المعلقة للاعتماد" open="suppliers">
            {pendingCount ? (
              <>
                {!!d.pending.purchase.length && (<>
                  <h3>طلبات الشراء العاجلة</h3>
                  <div className="scroll"><table>
                    <thead><tr><th>الطلب</th><th>الأولوية</th><th>القسم</th><th>مطلوب قبل</th><th>منذ</th></tr></thead>
                    <tbody>{d.pending.purchase.map((p) => (
                      <tr key={p.number}><td><bdi>{p.number}</bdi></td><td className={p.priority === 'urgent' ? 'bad' : 'warn'}>{PRIORITY[p.priority] || p.priority}</td>
                        <td>{p.department || '—'}</td><td>{day(p.requiredBy)}</td><td>{when(p.since)}</td></tr>
                    ))}</tbody>
                  </table></div>
                </>)}
                {!!d.pending.expenses.length && (<>
                  <h3>طلبات صرف من الخزنة</h3>
                  <div className="scroll"><table>
                    <thead><tr><th>الطلب</th><th>المستفيد</th><th className="n">المبلغ</th><th>منذ</th></tr></thead>
                    <tbody>{d.pending.expenses.map((x) => (
                      <tr key={x.number}><td><bdi>{x.number}</bdi></td><td>{x.beneficiary}</td><td className="n">{egp(x.amount)}</td><td>{when(x.since)}</td></tr>
                    ))}</tbody>
                  </table></div>
                </>)}
                {!!d.pending.supplierPayments.length && (<>
                  <h3>طلبات دفع للموردين</h3>
                  <div className="scroll"><table>
                    <thead><tr><th>المورد</th><th className="n">المبلغ</th><th>منذ</th></tr></thead>
                    <tbody>{d.pending.supplierPayments.map((x) => (
                      <tr key={x.id}><td>{x.supplier}</td><td className="n">{egp(x.amount)}</td><td>{when(x.since)}</td></tr>
                    ))}</tbody>
                  </table></div>
                </>)}
                {!!d.pending.approvals.length && (<>
                  <h3>اعتمادات معلقة</h3>
                  <div className="scroll"><table>
                    <thead><tr><th>نوع الاعتماد</th><th className="n">المبلغ</th><th>منذ</th></tr></thead>
                    <tbody>{d.pending.approvals.map((x) => (
                      <tr key={x.id}><td>{x.workflow}</td><td className="n">{x.amount == null ? '—' : egp(x.amount)}</td><td>{when(x.since)}</td></tr>
                    ))}</tbody>
                  </table></div>
                </>)}
              </>
            ) : <Empty text="لا توجد طلبات عاجلة معلقة." />}
          </Section>
        </div>
      )}
    </div>
  );
}
