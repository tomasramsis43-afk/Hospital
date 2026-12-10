import { useState, type FormEvent } from 'react';
import { api, ask, confirmDialog, hasRole, toast, type EditField } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';

type Row = { id: number; absenceId?: number; status: 'normal' | 'absent' | 'covered'; clinicName?: string; specialty: string; room?: string; startTime: string; endTime: string; slotMinutes: number; doctorId: number; doctorName: string; doctorType?: string; coveringDoctorId?: number; coveringDoctorName?: string; absenceReason?: string; needsAction?: number; bookedCount: number };
type Doctor = { id: number; fullName: string; specialties?: string[]; doctorType?: 'user' | 'employee'; userId?: number; employeeId?: number };
type Template = { id: number; weekday: number; doctorName: string; specialty: string; clinicName?: string; room?: string; startTime: string; endTime: string; slotMinutes: number; isActive: boolean };
type Clinic = { name: string; specialty?: string };

const WEEKDAYS: Record<number, string> = { 1: 'الاثنين', 2: 'الثلاثاء', 3: 'الأربعاء', 4: 'الخميس', 5: 'الجمعة', 6: 'السبت', 7: 'الأحد' };
const STATUS = { normal: 'تعمل', absent: 'غائب — بدون بديل', covered: 'غائب — بديل محدد' };
const FALLBACK_SPECS = ['عام', 'باطنة', 'أطفال', 'جراحة', 'عظام', 'نساء وتوليد', 'جلدية'];
const todayCairo = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
// ISO weekday (1 = Monday … 7 = Sunday) of today in Cairo, matching WEEKDAYS keys
const todayWeekday = () => String(new Date(`${todayCairo()}T12:00:00Z`).getUTCDay() || 7);
const shift = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const norm = (arr?: string[]) => (arr || []).map((x) => String(x).trim()).filter(Boolean);
// Tolerant Arabic compare: ignores spaces, hamza forms, taa marbuta and alif maqsura
const specKey = (s: string) => String(s).trim().replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, '').toLowerCase();
const hasSpec = (d: Doctor, spec: string) => norm(d.specialties).some((x) => specKey(x) === specKey(spec));

export function Screen() {
  const canOverride = hasRole('general_manager', 'medical_director', 'reception_supervisor');
  const canManage = hasRole('general_manager', 'medical_director');
  const [day, setDay] = useState(todayCairo());
  const [spec, setSpec] = useState('');
  const { busy, run } = useAction();

  const dayRows = useLoad(() => api<Row[]>(`/clinic-schedules/day?date=${encodeURIComponent(day)}`), day);
  const refs = useLoad(async () => {
    const [sys, hr, cat] = await Promise.all([
      api<Doctor[]>('/users/doctors').catch(() => [] as Doctor[]),
      api<Doctor[]>('/hr/doctors').catch(() => [] as Doctor[]),
      api<Clinic[] | { data?: Clinic[]; items?: Clinic[] }>('/clinics').catch(() => [] as Clinic[])
    ]);
    const users = Array.isArray(sys) ? sys : [];
    const ids = new Set(users.map((d) => d.id));
    const hrList = (Array.isArray(hr) ? hr : []).filter((d) => !(d.userId && ids.has(d.userId)));
    return {
      doctors: users,
      providers: [...users.map((d) => ({ ...d, doctorType: 'user' as const })), ...hrList.map((d) => ({ ...d, id: d.employeeId || d.id, doctorType: 'employee' as const }))],
      clinics: Array.isArray(cat) ? cat : cat.data || cat.items || []
    };
  });
  const templates = useLoad(() => (canManage ? api<Template[]>('/clinic-schedules?includeInactive=true') : Promise.resolve([] as Template[])));
  const rows = dayRows.data || [];
  const { doctors = [], providers = [], clinics = [] } = refs.data || {};

  const specs = [...new Set([...FALLBACK_SPECS, ...providers.flatMap((d) => d.specialties || []), ...clinics.map((c) => c.specialty || '')].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));
  const docList = spec ? providers.filter((d) => hasSpec(d, spec)) : [];
  const clinicNames = clinics.filter((c) => (c.specialty || '').trim() === spec).map((c) => c.name);

  const dialog = (kind: 'absent' | 'cover', row: Row) => run(async () => {
    const taken = new Set(rows.filter((r) => r.status === 'normal').map((r) => r.doctorId));
    rows.forEach((r) => { if (r.coveringDoctorId && r.id !== row.id) taken.add(r.coveringDoctorId); });
    taken.add(row.doctorId);
    const free = doctors.filter((d) => !taken.has(d.id));
    const employee = row.doctorType === 'employee';
    const fields: EditField[] = [];
    const hrNote = 'هذا الطبيب ليس لديه حساب دخول؛ لا يتوفر نقل مواعيده آليًا إلى بديل. سجّل الغياب بدون بديل ثم أعد جدولة المرضى يدويًا.';
    if (kind === 'absent') fields.push({ name: 'reason', label: 'سبب الغياب', maxLength: 300, hint: employee ? hrNote : 'اختياري' });
    if (!employee) fields.push({ name: 'cover', label: 'الدكتور البديل', type: 'select', required: kind === 'cover', options: [['', kind === 'absent' ? 'بدون بديل الآن' : 'اختر الدكتور'], ...free.map((d): [string, string] => [String(d.id), d.fullName + (norm(d.specialties).length ? ' — ' + norm(d.specialties).join('، ') : '')])],
      hint: 'يظهر هنا الأطباء المتاحون فقط (ليس لديهم عيادة أو تغطية في نفس اليوم). مواعيد المرضى تنتقل للبديل تلقائياً.' });
    const vals = await ask({ title: kind === 'absent' ? `تسجيل غياب ${row.doctorName}` : `البديل لعيادة ${row.doctorName}`, saveLabel: 'حفظ', fields });
    if (!vals) return;
    const cover = vals.cover ? Number(vals.cover) : undefined;
    const res = kind === 'absent'
      ? await api<{ movedAppointments?: number }>('/clinic-absences', { scheduleId: row.id, date: day, reason: vals.reason || undefined, coveringDoctorId: cover })
      : await api<{ movedAppointments?: number }>(`/clinic-absences/${row.absenceId}/cover`, { coveringDoctorId: cover });
    toast.success(res.movedAppointments ? `تم الحفظ ونُقل ${res.movedAppointments} موعد للبديل` : 'تم الحفظ');
    await dayRows.reload();
  });
  const restore = (row: Row) => run(async () => {
    if (!(await confirmDialog('إلغاء الغياب', `تأكيد: ${row.doctorName} حضر وتعود مواعيده له؟`, 'تأكيد'))) return;
    const res = await api<{ movedBack: number }>(`/clinic-absences/${row.absenceId}/restore`, {});
    toast.success(`تم إلغاء الغياب وإرجاع ${res.movedBack} موعد`);
    await dayRows.reload();
  });
  const toggle = (t: Template) => run(async () => {
    await api(`/clinic-schedules/${t.id}`, { isActive: !t.isActive }, { method: 'PATCH' });
    await Promise.all([templates.reload(), dayRows.reload()]);
  });
  const addTemplate = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const v = (k: string) => String(f.get(k) || '');
    void run(async () => {
      if (!spec || !v('doctor')) throw new Error('اختر التخصص ثم الدكتور');
      const [type, id] = v('doctor').split(':');
      const doctor = type === 'employee' ? { doctorEmployeeId: Number(id) } : { doctorId: Number(id) };
      await api('/clinic-schedules', { ...doctor, specialty: spec, clinicName: v('clinicName') || undefined, room: v('room') || undefined, weekday: Number(v('weekday')), startTime: v('startTime'), endTime: v('endTime'), slotMinutes: Number(v('slotMinutes')) });
      toast.success('تمت إضافة العيادة للجدول');
      await Promise.all([templates.reload(), dayRows.reload()]);
    });
  };

  return (
    <>
      <div className="cs-bar">
        <h1>عيادات اليوم والغياب</h1>
        <button className="btn" type="button" onClick={() => setDay(shift(day, -1))}>اليوم السابق</button>
        <input type="date" aria-label="التاريخ" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
        <button className="btn" type="button" onClick={() => setDay(shift(day, 1))}>اليوم التالي</button>
        <button className="btn" type="button" onClick={() => setDay(todayCairo())}>اليوم</button>
      </div>
      {dayRows.error && <p className="message error" role="alert">{dayRows.error.message}</p>}
      {refs.data && !providers.length && <p className="message error" role="alert">لا يوجد أطباء بعد. أضِف طبيباً من الإعدادات (دور doctor) أو من الموارد البشرية</p>}

      <div className="cs-grid">
        {!dayRows.data ? <div className="muted">جارٍ التحميل…</div> : rows.length ? rows.map((r) => (
          <article className={`cs-card ${r.status}`} key={r.id}>
            <header>
              <div><h3>{r.clinicName || r.specialty}</h3><small>{`${r.specialty}${r.room ? ' · غرفة ' + r.room : ''}`}</small></div>
              <span className="cs-badge">{STATUS[r.status]}</span>
            </header>
            <div className="num">{`${r.startTime} — ${r.endTime}`} <small>{`(كشف كل ${r.slotMinutes} د)`}</small></div>
            <div>الدكتور: <strong>{r.doctorName}</strong></div>
            {r.status !== 'normal' && <div>البديل: <strong>{r.coveringDoctorName || 'لم يُحدد بعد'}</strong>{r.absenceReason && <small>{` · ${r.absenceReason}`}</small>}</div>}
            {!!r.needsAction && <div className="cs-warn">{r.doctorType === 'employee'
              ? `${r.needsAction} مريضًا محجوزًا للطبيب الغائب؛ لا تُنقل المواعيد آليًا. أعد جدولتها يدويًا أو تواصل مع المرضى.`
              : `${r.needsAction} مريض محجوز لدى دكتور غائب ولا يوجد بديل — حدد بديلاً أو تواصل مع المرضى.`}</div>}
            <small>{`المحجوز اليوم: ${r.bookedCount}`}</small>
            {canOverride && (
              <div className="cs-actions">
                {r.status === 'normal'
                  ? <button className="btn" type="button" disabled={busy} onClick={() => void dialog('absent', r)}>تسجيل غياب</button>
                  : <>
                      {r.doctorType !== 'employee' && <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void dialog('cover', r)}>{r.status === 'absent' ? 'تحديد البديل' : 'تغيير البديل'}</button>}
                      <button className="btn" type="button" disabled={busy} onClick={() => void restore(r)}>الدكتور حضر</button>
                    </>}
              </div>
            )}
          </article>
        )) : <div className="muted">{`لا توجد عيادات خارجية في هذا اليوم (${WEEKDAYS[new Date(day + 'T12:00:00Z').getUTCDay() || 7]}).`}</div>}
      </div>

      {canManage && (
        <section className="panel">
          <div className="panel-title"><span>الجدول الأسبوعي للعيادات</span></div>
          <p className="muted">الدكتور يعمل في عيادة واحدة فقط في اليوم الواحد. أطباء الموارد البشرية يظهرون هنا بعد تفعيل صفة «طبيب» وإضافة التخصص من شاشة الموارد البشرية، ولا يحتاجون إلى حساب دخول.</p>
          <form className="cs-form" onSubmit={addTemplate}>
            <label>التخصص<select required value={spec} onChange={(e) => setSpec(e.target.value)}>
              <option value="">— اختر التخصص —</option>{specs.map((s) => <option key={s} value={s}>{s}</option>)}
            </select></label>
            <label>الدكتور<select name="doctor" required disabled={!spec || !docList.length} key={spec}>
              <option value="">{!spec ? 'اختر التخصص أولاً' : docList.length ? '— اختر الدكتور —' : 'لا يوجد أطباء بهذا التخصص — أضِف التخصص للطبيب من الإعدادات أو الموارد البشرية'}</option>
              {docList.map((d) => <option key={`${d.doctorType}:${d.id}`} value={`${d.doctorType}:${d.id}`}>{d.fullName}</option>)}
            </select></label>
            <label>اسم العيادة<select name="clinicName" key={`c-${spec}`} defaultValue={clinicNames.length === 1 ? clinicNames[0] : ''}>
              <option value="">{clinicNames.length ? '— اختر العيادة —' : 'بدون اسم'}</option>{clinicNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select></label>
            <label>الغرفة<input name="room" maxLength={40} /></label>
            <label>اليوم<select name="weekday" defaultValue={todayWeekday()}>{Object.entries(WEEKDAYS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label>من<input type="time" name="startTime" defaultValue="09:00" required /></label>
            <label>إلى<input type="time" name="endTime" defaultValue="14:00" required /></label>
            <label>مدة الكشف (دقيقة)<input type="number" name="slotMinutes" defaultValue={15} min={5} max={240} required /></label>
            <button className="cs-submit btn btn-primary" type="submit" disabled={busy}>إضافة للجدول</button>
          </form>
          <div className="table-wrap cs-table-wrap"><table className="cs-table">
            <thead><tr><th>اليوم</th><th>الدكتور</th><th>التخصص</th><th>العيادة</th><th>الوقت</th><th>مدة الكشف</th><th /></tr></thead>
            <tbody>{(templates.data || []).length ? templates.data!.map((s) => (
              <tr key={s.id} className={s.isActive ? '' : 'off'}>
                <td>{WEEKDAYS[s.weekday]}</td><td>{s.doctorName}</td><td>{s.specialty}</td>
                <td>{`${s.clinicName || ''}${s.room ? ' · ' + s.room : ''}`}</td><td className="num">{`${s.startTime} — ${s.endTime}`}</td><td className="num">{`${s.slotMinutes} د`}</td>
                <td><button className="btn btn-sm" type="button" disabled={busy} onClick={() => void toggle(s)}>{s.isActive ? 'إيقاف' : 'تفعيل'}</button></td>
              </tr>
            )) : <tr><td colSpan={7} className="muted">لا توجد جداول بعد</td></tr>}</tbody>
          </table></div>
        </section>
      )}
    </>
  );
}
