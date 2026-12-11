import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useAction, useLoad } from '../../lib/hooks';
import { api, ask, newKey, toast, user } from '../../lib/legacy';
import { printQueueTicket } from './Side';
import {
  cairoNow, clinicDoctor, clock, dayTitle, loadVisitDoctors, localDay, money, providerBody, shareLabel, splitShares, todayLocal,
  type Clinic, type ClinicDay, type ClinicDoc, type Contract, type Doctor, type OpenVisit, type Patient, type Service, type Slot
} from './shared';

export type ClinicHandle = { repeat(o: { specialty: string; doctorName?: string; visitKind?: string }): void };
type Props = {
  active: boolean; patient: Patient | null; services: Service[]; contract: Contract | null; unitPrice(s: Service): number; visits: OpenVisit[];
  onSent(): Promise<void>; onBooked(): Promise<void>;
};
type Mode = 'now' | 'book';

const COVER_ROLES = ['super_admin', 'general_manager', 'medical_director', 'reception', 'reception_supervisor'];
const norm = (arr: unknown[] | undefined) => (arr || []).map((x) => String(x).trim()).filter(Boolean);

export const ClinicForm = forwardRef<ClinicHandle, Props>(function ClinicForm({ active, patient, services, contract, unitPrice, visits, onSent, onBooked }, ref) {
  const { data: docData } = useLoad(loadVisitDoctors);
  const [extra, setExtra] = useState<Doctor[]>([]);
  const [mode, setModeState] = useState<Mode>('now');
  const [spec, setSpec] = useState('');
  const [doctor, setDoctorState] = useState('');
  const [date, setDate] = useState('');
  const [kind, setKind] = useState('exam');
  const [waived, setWaived] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [days, setDays] = useState<ClinicDay[]>([]);
  const [picked, setPicked] = useState<{ key: string; slot: Slot } | null>(null);
  const [slip, setSlipState] = useState(() => localStorage.getItem('hms.reception.printSlip') !== '0');
  const setSlip = (v: boolean) => { setSlipState(v); localStorage.setItem('hms.reception.printSlip', v ? '1' : '0'); };
  const act = useAction();
  const latest = useRef({ mode, doctor, active, spec });
  useEffect(() => { latest.current = { mode, doctor, active, spec }; });

  const catalog = docData?.catalog || [];
  // Cover doctors picked from a clinic are merged in with the specialty they cover today
  const doctors: Doctor[] = (docData?.doctors || []).map((d) => ({ ...d, specialties: [...d.specialties, ...extra.filter((x) => x.key === d.key).flatMap((x) => x.specialties)] }));
  for (const x of extra) if (!doctors.some((d) => d.key === x.key)) doctors.push(x);
  const official = catalog.map((c) => c.nameAr);
  const withDoctor = new Set(doctors.flatMap((d) => norm(d.specialties)));
  const specialties = [...official, ...[...withDoctor].filter((n) => !official.includes(n)).sort((x, y) => x.localeCompare(y, 'ar'))];

  // ---- waiting patients per doctor today, for the doctor list and clinic buttons ----
  function waitingFor(key: string) {
    const [type, id] = key.split(':');
    const today = localDay(Date.now());
    return visits.filter((v) => v.queueStatus === 'waiting' && localDay(v.openedAt) === today && (type === 'user' ? v.doctorId : v.doctorEmployeeId) === Number(id)).length;
  }
  const waitingText = (key: string) => (waitingFor(key) ? ` · ${waitingFor(key)} ينتظر` : '');

  const working = new Map<string, Clinic>();
  for (const c of days[0]?.clinics || []) { const d = clinicDoctor(c); if (d && !c.ended) working.set(d.id, c); }
  const specDocs = spec ? doctors.filter((d) => norm(d.specialties).includes(spec)) : [];
  specDocs.sort((x, y) => (Number(working.has(y.key)) - Number(working.has(x.key))) || x.fullName.localeCompare(y.fullName, 'ar'));
  const placeholder = !spec ? '— اختر التخصص أولاً —' : specDocs.length ? '— اختر الطبيب —' : 'لا أطباء في هذا التخصص';
  const doctorObj = doctors.find((d) => d.key === doctor);
  // Same patient already has an open visit today with this doctor: a second one is usually a mistake
  const sameDoctorVisit = patient && doctor ? visits.find((v) => {
    const [type, id] = doctor.split(':');
    return v.patientId === patient.id && localDay(v.openedAt) === localDay(Date.now()) && (type === 'user' ? v.doctorId : v.doctorEmployeeId) === Number(id);
  }) : undefined;

  // ---- price ----
  function visitService() {
    if (!spec) return null;
    const entry = catalog.find((c) => c.nameAr === spec);
    const same = (s: Service) => (entry && s.specialtyCode ? s.specialtyCode === entry.code : s.specialty === spec);
    const clinic = services.filter((s) => s.category === 'clinic' && same(s));
    // No special price for this specialty: the general outpatient price applies
    const general = kind === 'exam' ? 'CLINIC-ALL-EXAM' : 'CLINIC-ALL-CONS';
    return clinic.find((s) => s.visitKind === kind) || services.find((s) => s.code === general) || null;
  }
  const service = visitService();

  // ---- state changes ----
  function setDoctor(key: string, m: Mode = mode) {
    setDoctorState(key);
    if (!key) setDate('');
    else if (m === 'now' || !date) setDate(todayLocal());
  }
  function setMode(m: Mode) {
    setModeState(m);
    if (m === 'now' && doctor) setDate(todayLocal());
  }
  function pickClinic(doc: ClinicDoc, day: string, specialty: string, todayDate: string) {
    if (!doctors.some((d) => d.key === doc.id && norm(d.specialties).includes(specialty))) {
      // a cover doctor may not list this specialty on his profile
      const [doctorType, rawId] = doc.id.split(':');
      setExtra((xs) => [...xs, { key: doc.id, doctorType: doctorType as Doctor['doctorType'], userId: doctorType === 'user' ? Number(rawId) : null, employeeId: doctorType === 'employee' ? Number(rawId) : null, fullName: doc.name, specialties: [specialty] }]);
    }
    const m: Mode = day === todayDate ? 'now' : 'book';
    setModeState(m);
    setDoctorState(doc.id);
    setDate(day);
  }
  /** Whoever is on duty now in the chosen specialty; when several overlap, the one with fewer waiting. */
  function autoPick(list: ClinicDay[]) {
    const cur = latest.current;
    if (cur.doctor || cur.mode !== 'now' || !cur.active) return;
    const today = list[0];
    if (!today || !today.clinics.length) return;
    const live = today.clinics.filter((c) => !c.ended && clinicDoctor(c));
    if (!live.length) {
      setHint(today.clinics.some((c) => c.status === 'absent') ? 'الدكتور غائب اليوم — اختر بديلاً من "أطباء القسم"' : 'لا توجد عيادة تعمل الآن في هذا التخصص');
      return;
    }
    const now = cairoNow();
    let pool = live.filter((c) => c.startTime <= now && now < c.endTime);
    if (!pool.length) {
      const next = live.filter((c) => c.startTime > now).map((c) => c.startTime).sort()[0];
      pool = live.filter((c) => c.startTime === next);
    }
    if (!pool.length) pool = live;
    pool.sort((x, y) => waitingFor(clinicDoctor(x)!.id) - waitingFor(clinicDoctor(y)!.id));
    const c = pool[0];
    const doc = clinicDoctor(c)!;
    pickClinic(doc, today.date, c.specialty, today.date);
    setHint((doc.cover ? `بديل عن ${c.doctorName} · ` : '') + `اختير تلقائياً حسب الموعد (${c.startTime}–${c.endTime})`);
  }
  async function loadDays(s: string, auto = true) {
    if (!s) { setDays([]); return; }
    const list = await api<ClinicDay[]>(`/clinic-schedules/upcoming?specialty=${encodeURIComponent(s)}&days=7`).catch(() => []);
    if (latest.current.spec !== s) return; // the filter changed while loading
    setDays(list);
    if (auto) autoPick(list);
  }
  function changeSpec(s: string, after?: () => void) {
    setSpec(s); setHint(null); setDoctorState(''); setDate(''); setDays([]);
    latest.current = { ...latest.current, spec: s, doctor: '' };
    after?.();
    void loadDays(s);
  }

  useImperativeHandle(ref, () => ({
    repeat({ specialty, doctorName, visitKind }) {
      if (!specialties.includes(specialty)) throw new Error('تخصص آخر زيارة لم يعد متاحاً');
      setModeState('now');
      changeSpec(specialty, () => {
        const d = doctors.find((x) => x.fullName === doctorName && norm(x.specialties).includes(specialty));
        if (d) { setDoctorState(d.key); setDate(todayLocal()); latest.current = { ...latest.current, doctor: d.key }; }
        else toast.error('طبيب آخر زيارة غير متاح، اختر طبيباً');
        if (visitKind) setKind(visitKind);
      });
      document.getElementById('visitDoctor')?.focus();
    }
  }));

  // ---- slots (booking only) ----
  const slotKey = `${mode}|${doctor}|${date}|${spec}`;
  const slots = useLoad(async () => {
    if (mode !== 'book' || !doctor || !date) return null;
    const [type, rawId] = doctor.split(':');
    const sp = encodeURIComponent(spec || 'عام');
    const param = type === 'employee' ? `doctorEmployeeId=${encodeURIComponent(rawId)}` : `doctorId=${encodeURIComponent(rawId)}`;
    return api<Slot[]>(`/appointments/availability?${param}&specialty=${sp}&date=${encodeURIComponent(date)}`);
  }, slotKey);
  const slot = picked?.key === slotKey ? picked.slot : null;
  const free = slots.data ? slots.data.filter((x) => x.status === 'free').length : 0;

  // ---- substitute ----
  async function openSubstitute(clinic: Clinic | null) {
    if (!spec) return;
    const today = days[0];
    const clinics = (today?.clinics || []).filter((c) => !c.ended && c.status !== 'covered' && c.doctorType === 'user');
    const selected = doctor.split(':')[1];
    const target = clinic || clinics.find((c) => String(c.doctorId) === selected) || (clinics.length === 1 ? clinics[0] : null);
    const list = await api<{ doctors: Array<{ id: number; fullName: string; eligible: boolean; reason?: string; reasonCode?: string }> }>(
      `/clinic-schedules/substitutes?specialty=${encodeURIComponent(spec)}${target ? `&absentDoctorId=${target.doctorId}` : ''}`);
    const ok = list.doctors.filter((d) => d.eligible);
    const no = list.doctors.filter((d) => !d.eligible && d.reasonCode !== 'other_specialty' && d.reasonCode !== 'absent_doctor');
    if (!ok.length) { toast.error('لا يوجد طبيب متاح كبديل لهذا التخصص اليوم'); return; }
    const fields = [];
    if (!target) fields.push({ name: 'clinic', label: 'بديل عن', type: 'select', required: true, options: [['', 'اختر الدكتور'], ...clinics.map((c): [string, string] => [String(c.scheduleId), `${c.doctorName} (${c.startTime}–${c.endTime})`])] as Array<[string, string]> });
    fields.push({ name: 'doctor', label: 'الطبيب البديل', type: 'select', required: true, options: [['', 'اختر الطبيب'], ...ok.map((d): [string, string] => [String(d.id), d.fullName])] as Array<[string, string]> });
    const vals = await ask({
      title: 'أطباء القسم', saveLabel: 'اختيار',
      message: (target ? `بديل عن ${target.doctorName}. ` : '') + 'الأطباء المتاحون اليوم فقط (نفس التخصص وليس لهم عيادة اليوم).'
        + (no.length ? ` غير متاح: ${no.map((d) => `${d.fullName} (${d.reason})`).join('، ')}.` : ''),
      fields
    });
    if (!vals) return;
    if (!vals.doctor) throw new Error('اختر الطبيب البديل');
    const sched = target ? target.scheduleId : Number(vals.clinic);
    const absent = target || clinics.find((c) => c.scheduleId === sched);
    if (!sched || !absent || !today) throw new Error('اختر الدكتور الذي يُستبدل');
    const sub = ok.find((d) => String(d.id) === vals.doctor)!;
    // 1) this patient only: the visit goes to the substitute, nothing else changes
    pickClinic({ id: `user:${sub.id}`, name: sub.fullName, cover: true }, today.date, spec, today.date);
    setHint(`بديل عن ${absent.doctorName} لهذا المريض فقط`);
    if (!(user()?.roles || []).some((r) => COVER_ROLES.includes(r))) return;
    // 2) offer to treat the doctor as absent for the rest of today
    const apply = await ask({
      title: 'تطبيق على باقي المرضى؟', saveLabel: 'نعم، غائب اليوم — طبّق على الباقي',
      message: `تعتبر ${absent.doctorName} غائباً اليوم، وتطبّق ${sub.fullName} على كل المرضى القادمين والمحجوزين اليوم؟ الإلغاء = لهذا المريض فقط.`,
      fields: [{ name: 'reason', label: 'سبب الغياب', type: 'text', required: true, maxLength: 300 }]
    });
    if (!apply) return;
    const res = await api<{ movedAppointments?: number }>('/clinic-absences/cover-today', { scheduleId: sched, coveringDoctorId: sub.id, reason: apply.reason });
    toast.success(`تم تطبيق ${sub.fullName} اليوم` + (res.movedAppointments ? ` ونقل ${res.movedAppointments} موعد محجوز إليه` : ''));
    await loadDays(spec, false);
  }

  // ---- submit ----
  async function sendVisit() {
    if (!patient) throw new Error('اختر المريض أولاً');
    if (!doctor) throw new Error('اختر الطبيب');
    if (!service) throw new Error('لا يوجد سعر لهذا التخصص ونوع الخدمة، أضفه من إدارة الخدمات والأسعار');
    if (sameDoctorVisit) {
      const ok = await ask({ title: 'زيارة مفتوحة بالفعل', saveLabel: 'إرسال فاتورة جديدة على نفس الزيارة', fields: [],
        message: `${patient.fullName} له زيارة مفتوحة اليوم مع ${doctorObj?.fullName || 'نفس الطبيب'}${sameDoctorVisit.queueNumber ? ` (دور ${sameDoctorVisit.queueNumber})` : ''}. هل تريد إرسال فاتورة أخرى؟` });
      if (!ok) return;
    }
    const clinic = working.get(doctor);
    const inv = await api<{ id: number; invoiceNumber: string; total: number }>('/invoices', {
      patientId: patient.id, ...providerBody(doctor), specialty: spec, contractId: contract?.id ?? null, items: [{ serviceId: service.id, quantity: 1, ...(waived ? { doctorWaived: true } : {}) }]
    }, { idempotencyKey: newKey() });
    toast.success(`تم إرسال ${inv.invoiceNumber} للخزنة · ${patient.fullName} · ${doctorObj?.fullName || ''} · ${money(inv.total)}${waived ? ' · تنازل الطبيب عن نصيبه' : ''}`);
    if (slip && inv.id) {
      const full = await api<{ queueNumber?: number; visitNumber?: string; doctorName?: string; specialty?: string }>(`/invoices/${inv.id}`).catch(() => null);
      if (full) printQueueTicket({ patientName: patient.fullName, patientMrn: patient.mrn, specialty: full.specialty || spec, doctorName: full.doctorName || doctorObj?.fullName,
        queueNumber: full.queueNumber, visitNumber: full.visitNumber, room: clinic?.room || null, hours: clinic ? `${clinic.startTime}–${clinic.endTime}` : null });
    }
    setDoctor(''); setKind('exam'); setHint(null); setWaived(false);
    await onSent();
    document.getElementById('searchQ')?.focus();
  }
  async function bookVisit() {
    if (!patient) throw new Error('اختر المريض أولاً');
    if (!doctor) throw new Error('اختر الطبيب');
    if (!slot) throw new Error('اختر وقتاً متاحاً من الجدول');
    await api('/appointments', { patientId: patient.id, specialty: spec, ...providerBody(doctor), scheduledAt: slot.startsAt });
    toast.success(`تم حجز موعد ${patient.fullName}`);
    setPicked(null);
    await Promise.all([slots.reload(), onBooked()]);
  }

  // ---- summary ----
  const summary: Array<[string, string, string?]> = [];
  if (patient && doctorObj) {
    summary.push(['المريض', patient.fullName]);
    summary.push(['الطبيب', `${doctorObj.fullName}${spec ? ' · ' + spec : ''}${working.get(doctor)?.room ? ' · ' + working.get(doctor)!.room : ''}`]);
    if (mode === 'book') summary.push(['الموعد', slot ? `${date} · ${clock(slot.startsAt)}` : 'لم يُحدد بعد']);
    if (service) {
      const price = unitPrice(service) * (1 + Number(service.vatRate || 0) / 100);
      const sh = splitShares(contract, [{ amount: price, category: service.category }]);
      if (sh && contract) {
        summary.push([shareLabel('حصة جهة التعاقد', sh.companyPct), '−' + money(sh.company)]);
        if (sh.hospital) summary.push([shareLabel('حصة المستشفى', sh.hospitalPct), '−' + money(sh.hospital)]);
      }
      if (waived && mode === 'now') summary.push(['تنازل الطبيب', 'يُخصم نصيبه عند الإرسال']);
      summary.push([waived && mode === 'now' ? 'المستحق قبل خصم نصيب الطبيب' : 'المستحق على المريض', money(sh ? sh.patient : price), 'tot']);
    }
  }

  const todayDate = days[0]?.date || todayLocal();
  return (
    <form className="box-section" id="consultForm" hidden={!active}
      onSubmit={(e) => { e.preventDefault(); act.run(mode === 'book' ? bookVisit : sendVisit); }}
      onKeyDown={(e) => {
        // Selects do not submit on Enter by themselves; an Enter a searchable list used to pick an option is not a submit
        if (e.key === 'Enter' && !e.ctrlKey && !e.nativeEvent.defaultPrevented && (e.target as HTMLElement).tagName !== 'BUTTON') { e.preventDefault(); e.currentTarget.requestSubmit(); }
      }}>
      <div className="modebar" role="group" aria-label="طريقة الكشف">
        <button className="chip" type="button" aria-pressed={mode === 'now'} onClick={() => setMode('now')}>كشف الآن (بدون حجز)</button>
        <button className="chip" type="button" id="modeBook" aria-pressed={mode === 'book'} onClick={() => setMode('book')}>حجز موعد لاحق</button>
      </div>
      <div className="field-row">
        <div className="field"><label htmlFor="visitSpecFilter">التخصص</label>
          <select id="visitSpecFilter" value={spec} onChange={(e) => changeSpec(e.target.value)}>
            <option value="">— كل التخصصات —</option>
            {specialties.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div className="field"><label htmlFor="visitDoctor">الطبيب</label>
          <select id="visitDoctor" value={doctor} disabled={!specDocs.length} onChange={(e) => { setHint(null); setDoctor(e.target.value); }}>
            <option value="">{placeholder}</option>
            {specDocs.map((d) => {
              const c = working.get(d.key);
              return <option key={d.key} value={d.key} data-keywords={(d.specialties || []).join(' ')}>{(c ? `${d.fullName} — اليوم ${c.startTime}–${c.endTime}` : d.fullName) + waitingText(d.key)}</option>;
            })}
          </select>
          {hint && <div className="muted">{hint}</div>}
          {spec && <button className="chip" type="button" disabled={act.busy} onClick={() => act.run(() => openSubstitute(null))}>أطباء القسم</button>}
        </div>
      </div>
      <div className="field-row">
        <div className="field"><label htmlFor="visitDate">التاريخ</label>
          <input id="visitDate" type="date" readOnly={mode === 'now'} value={mode === 'now' ? (date || todayLocal()) : date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="field"><label htmlFor="visitKind">نوع الكشف</label>
          <select id="visitKind" value={kind} onChange={(e) => setKind(e.target.value)}><option value="exam">كشف</option><option value="consultation">استشارة</option></select>
        </div>
        <div className="field"><label htmlFor="visitPrice">القيمة</label>
          <input id="visitPrice" readOnly value={service ? money(service.price) : ''} placeholder={spec && !service ? 'لا يوجد سعر — أضِفه من إدارة الخدمات' : ''} />
        </div>
      </div>
      {sameDoctorVisit && mode === 'now' && (
        <div className="warn-box" role="status">
          {sameDoctorVisit.queueNumber ? `للمريض زيارة مفتوحة اليوم مع نفس الطبيب (دور ${sameDoctorVisit.queueNumber}). تأكد قبل الإرسال.` : 'للمريض زيارة مفتوحة اليوم مع نفس الطبيب. تأكد قبل الإرسال.'}
        </div>
      )}
      {mode === 'now' && (
        <label className="waiver-check">
          <input id="visitSlip" type="checkbox" checked={slip} onChange={(e) => setSlip(e.target.checked)} />
          <span>اطبع تذكرة الدور بعد الإرسال <span className="muted">(الطبيب والغرفة ورقم الدور)</span></span>
        </label>
      )}
      {mode === 'now' && (
        <label className="waiver-check">
          <input id="visitWaiver" type="checkbox" checked={waived} onChange={(e) => setWaived(e.target.checked)} />
          <span>تنازل الطبيب عن نصيبه في الكشف <span className="muted">(يدفع المريض نصيب المستشفى فقط)</span></span>
        </label>
      )}
      {spec && days.some((d) => d.clinics.length) && (
        <div className="cdays" aria-label="أطباء العيادة اليوم والأيام القادمة">
          {days.map((day, i) => {
            if (!day.clinics.length) return null;
            const t = dayTitle(day.date, i);
            return (
              <div className="cday" key={day.date}>
                <div className="cday-label">{t.name}<small>{t.sub}</small></div>
                <div className="cday-docs">
                  {day.clinics.map((c) => {
                    const doc = clinicDoctor(c);
                    const hours = `${c.startTime}–${c.endTime}${c.room ? ' · ' + c.room : ''}`;
                    const meta = (!doc ? `غائب · ${hours}` : doc.cover ? `بديل عن ${c.doctorName} · ${hours}` : c.ended ? `انتهت · ${hours}` : hours) + (doc && i === 0 ? waitingText(doc.id) : '');
                    const absentToday = !doc && i === 0 && !c.ended;
                    return (
                      <button key={c.scheduleId} type="button" className={`cdoc${doc?.cover ? ' cover' : ''}${!doc ? ' absent' : ''}`}
                        title={absentToday ? 'الدكتور غائب — اختر بديلاً' : undefined}
                        disabled={!absentToday && (!doc || c.ended)}
                        aria-pressed={doc && !c.ended ? doc.id === doctor && day.date === date : undefined}
                        onClick={() => {
                          if (absentToday) act.run(() => openSubstitute(c));
                          else if (doc) pickClinic(doc, day.date, c.specialty, todayDate);
                        }}>
                        <span translate="no">{doc ? doc.name : c.doctorName}</span><small>{meta}</small>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {mode === 'book' && (
        <div>
          <div className="muted">
            {!doctor || !date ? 'اختر الطبيب والتاريخ لعرض الأوقات المتاحة' : !slots.data ? '…' : free ? `${free} موعد متاح (الأخضر متاح، الرمادي محجوز أو فات)` : 'لا توجد مواعيد متاحة لهذا اليوم'}
          </div>
          <div className="slots" role="group" aria-label="الأوقات المتاحة">
            {slots.data?.map((sl) => (
              <button key={sl.startsAt} type="button" className="slot" disabled={sl.status !== 'free'} aria-pressed={slot?.startsAt === sl.startsAt}
                onClick={() => setPicked({ key: slotKey, slot: sl })}><bdi>{clock(sl.startsAt)}</bdi></button>
            ))}
          </div>
        </div>
      )}
      <div className="actions confirm-bar">
        {summary.length > 0 && (
          <div className="sumbox">
            {summary.map(([k, v, cls]) => <div key={k} className={cls}><span>{k}</span><span><bdi>{v}</bdi></span></div>)}
          </div>
        )}
        <button className="btn btn-primary" type="submit" disabled={act.busy}>{mode === 'now' ? 'إرسال للخزنة (Enter)' : 'تأكيد الحجز'}</button>
      </div>
    </form>
  );
});
