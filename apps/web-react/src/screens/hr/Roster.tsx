import { useState, type FormEvent } from 'react';
import { can, api, confirmDialog, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { byText, today, type Ctx } from './shared';

type Tpl = { id: number; name: string; startTime: string; endTime: string; overnight?: boolean; isActive: boolean };
type RosterData = { dates: string[]; shifts: Tpl[]; rows: Array<{ employeeId: number; fullName: string; department?: string; jobTitle?: string; cells: Record<string, { leave?: boolean; shiftId?: number }> }>; coverage: Record<string, Record<string, number>> };
const pad2 = (n: number) => String(n).padStart(2, '0');
const isoOf = (d: Date) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
const addIso = (iso: string, n: number) => isoOf(new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000));
/** Weeks start on Saturday. */
const weekStartOf = (iso: string) => addIso(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 1) % 7));
const dayName = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('ar-EG', { weekday: 'long', timeZone: 'UTC' });
const daySub = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'numeric', timeZone: 'UTC' });

export function Roster({ ctx }: { ctx: Ctx }) {
  const { busy, run } = useAction();
  const [week, setWeek] = useState(() => weekStartOf(today()));
  const [dept, setDept] = useState('');
  const [manage, setManage] = useState(false);
  const [err, setErr] = useState('');
  const tpls = useLoad(() => api<Tpl[]>('/hr/shifts/templates?all=1'));
  const roster = useLoad(() => { const q = new URLSearchParams({ from: week, days: '7' }); if (dept) q.set('department', dept); return api<RosterData>(`/hr/shifts/roster?${q}`); }, `${week}|${dept}`);
  const depts = [...new Set(ctx.employees.filter((e) => e.isActive).map((e) => (e.department || '').trim() || 'عام'))].sort(byText);
  const guard = (fn: () => Promise<void>) => void run(async () => { setErr(''); try { await fn(); } catch (x) { setErr((x as Error).message); await roster.reload(); } });
  const assign = (employeeId: number, d: string, shiftId: string) => guard(async () => {
    if (!shiftId) await api('/hr/shifts/clear', { employeeId, from: d, to: d });
    else await api('/hr/shifts/assign', { employeeId, shiftId: Number(shiftId), from: d, to: d });
    await roster.reload();
  });
  const copy = () => guard(async () => {
    if (!(await confirmDialog('نسخ الجدول', 'نسخ جدول هذا الأسبوع للأسبوع القادم؟ الأيام اللي فيها ورديات موجودة أو إجازات معتمدة ما بتتغيرش.', 'نسخ'))) return;
    const r = await api<{ copied: number; targetWeekStart: string }>('/hr/shifts/copy-week', { weekStart: week });
    toast.success(`تم نسخ ${r.copied} وردية للأسبوع القادم`);
    setWeek(r.targetWeekStart);
  });
  const addTpl = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget; const f = new FormData(form);
    guard(async () => { await api('/hr/shifts/templates', { name: f.get('name'), startTime: f.get('start'), endTime: f.get('end') }); (form.elements.namedItem('name') as HTMLInputElement).value = ''; await tpls.reload(); await roster.reload(); });
  };
  const r = roster.data;
  return (
    <section className="panel">
      <div className="section-bar">
        <h2>جدول الورديات {r && <small className="muted"><bdi>{`${daySub(r.dates[0])} – ${daySub(r.dates[6])}`}</bdi></small>}</h2>
        <div className="row">
          <button className="btn" type="button" onClick={() => setWeek(addIso(week, -7))}>‹ الأسبوع السابق</button>
          <button className="btn" type="button" onClick={() => setWeek(weekStartOf(today()))}>هذا الأسبوع</button>
          <button className="btn" type="button" onClick={() => setWeek(addIso(week, 7))}>الأسبوع القادم ›</button>
        </div>
      </div>
      <p className="muted">اختر وردية لكل موظف في كل يوم (وردية واحدة يومياً). أيام الإجازة المعتمدة تظهر مقفولة. تحت الجدول عدد الموظفين في كل وردية.</p>
      {err && <p className="msg error" role="alert">{err}</p>}
      <div className="toolbar">
        <div className="field"><label htmlFor="sh-dept">القسم</label><select id="sh-dept" value={dept} onChange={(e) => setDept(e.target.value)}><option value="">كل الأقسام</option>{depts.map((d) => <option key={d} value={d}>{d}</option>)}</select></div>
        {can('hr:manage') && <button className="btn" type="button" disabled={busy} onClick={copy}>نسخ هذا الأسبوع للأسبوع القادم</button>}
        {can('hr:manage') && <button className="btn" type="button" aria-expanded={manage} onClick={() => setManage(!manage)}>إدارة الورديات</button>}
      </div>
      {manage && (
        <div className="pf-group">
          {tpls.data?.map((t) => (
            <div className="tpl-row" key={t.id}><strong>{t.name}</strong><span className="muted"><bdi>{`${t.startTime} – ${t.endTime}`}</bdi>{t.overnight && ' (تمتد لليوم التالي)'}</span>
              <button className="btn btn-sm" type="button" disabled={busy} onClick={() => guard(async () => { await api('/hr/shifts/templates', { ...t, isActive: !t.isActive }); await tpls.reload(); await roster.reload(); })}>{t.isActive ? 'إيقاف' : 'تفعيل'}</button></div>
          ))}
          <form className="pf-grid top" onSubmit={addTpl} noValidate>
            <div className="field"><label htmlFor="sh-name">اسم الوردية</label><input id="sh-name" name="name" maxLength={60} /></div>
            <div className="field"><label htmlFor="sh-start">من</label><input id="sh-start" name="start" type="time" defaultValue="08:00" /></div>
            <div className="field"><label htmlFor="sh-end">إلى</label><input id="sh-end" name="end" type="time" defaultValue="16:00" /></div>
            <div className="field end"><button className="btn btn-primary" type="submit" disabled={busy}>إضافة وردية</button></div>
          </form>
        </div>
      )}
      {!r ? <p className="muted">جارٍ التحميل…</p> : !r.rows.length ? <p className="muted">لا يوجد موظفون في هذا القسم</p> : (
        <div className="x-scroll">
          <table className="roster" data-no-search>
            <thead><tr><th>الموظف</th>{r.dates.map((d) => <th key={d}>{dayName(d)}<small>{daySub(d)}</small></th>)}</tr></thead>
            <tbody>
              {r.rows.map((row) => (
                <tr key={row.employeeId}>
                  <td className="who"><span translate="no">{row.fullName}</span><small>{[row.department, row.jobTitle].filter(Boolean).join(' · ')}</small></td>
                  {r.dates.map((d) => { const c = row.cells[d]; return c.leave ? <td key={d} className="leave">إجازة</td> : (
                    <td key={d}><select aria-label={`${row.fullName} ${dayName(d)}`} data-no-search value={c.shiftId ? String(c.shiftId) : ''} disabled={busy || !can('hr:manage')} onChange={(e) => assign(row.employeeId, d, e.target.value)}><option value="">—</option>{r.shifts.map((s) => <option key={s.id} value={s.id}>{`${s.name} ${s.startTime}`}</option>)}</select></td>
                  ); })}
                </tr>
              ))}
              {r.shifts.map((s) => (
                <tr className="cover" key={s.id}><td className="who">{`عدد ${s.name}`}</td>{r.dates.map((d) => { const n = r.coverage[d]?.[s.id] || 0; return <td key={d} className={n ? undefined : 'low'}>{n}</td>; })}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
