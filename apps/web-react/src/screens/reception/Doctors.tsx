import { useEffect, useRef } from 'react';
import { useLoad } from '../../lib/hooks';
import { api } from '../../lib/legacy';
import { clinicDoctor, loadVisitDoctors, todayLocal, type Clinic, type ClinicDay, type Doctor } from './shared';

/** A doctor's HR shift running now. */
export type OnShift = { shiftName: string; startTime: string; endTime: string };
type ShiftRow = OnShift & { employeeId: number; userId: number | null };

/**
 * Every doctor, the specialty catalog, who holds a clinic today and who is on shift now (HR roster):
 * loaded once for the procedures and ER pickers; the shift list is refreshed every few minutes.
 */
export type DoctorBook = { doctors: Doctor[]; specialties: string[]; onDuty: Map<string, Clinic>; onShift: Map<string, OnShift> };

const norm = (arr: unknown[] | undefined) => (arr || []).map((x) => String(x).trim()).filter(Boolean);

export function useDoctorBook(): DoctorBook {
  const base = useLoad(loadVisitDoctors);
  const today = useLoad(() => api<ClinicDay[]>(`/clinic-schedules/upcoming?from=${todayLocal()}&days=1`).catch(() => []));
  const shifts = useLoad(() => api<ShiftRow[]>('/hr/doctors/on-shift').catch(() => []));
  const reloadShifts = useRef(shifts.reload);
  useEffect(() => { reloadShifts.current = shifts.reload; });
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) void reloadShifts.current(); }, 5 * 60000);
    return () => clearInterval(id);
  }, []);
  const doctors = base.data?.doctors || [];
  const official = (base.data?.catalog || []).map((c) => c.nameAr);
  const withDoctor = [...new Set(doctors.flatMap((d) => norm(d.specialties)))].filter((n) => !official.includes(n)).sort((x, y) => x.localeCompare(y, 'ar'));
  const onDuty = new Map<string, Clinic>();
  for (const c of today.data?.[0]?.clinics || []) {
    const d = clinicDoctor(c);
    if (d && !c.ended) onDuty.set(d.id, c);
  }
  // A doctor appears under his login (user:ID) when he has one, otherwise under HR (employee:ID): key both
  const onShift = new Map<string, OnShift>();
  for (const r of shifts.data || []) {
    const info = { shiftName: r.shiftName, startTime: r.startTime, endTime: r.endTime };
    onShift.set(`employee:${r.employeeId}`, info);
    if (r.userId) onShift.set(`user:${r.userId}`, info);
  }
  return { doctors, specialties: [...official, ...withDoctor], onDuty, onShift };
}

/** Doctors of a specialty on shift now. */
export const shiftDoctors = (book: DoctorBook, specialty: string | null) => {
  const spec = (specialty || '').trim();
  return spec ? book.doctors.filter((d) => norm(d.specialties).includes(spec) && book.onShift.has(d.key)) : [];
};
/** The doctor to choose by himself: the only one of the specialty on shift now. */
export const autoDoctor = (book: DoctorBook, specialty: string | null) => {
  const list = shiftDoctors(book, specialty);
  return list.length === 1 ? list[0].key : undefined;
};

/** The doctor's display name, for summaries and messages. */
export const doctorName = (book: DoctorBook, key: string | undefined) => book.doctors.find((d) => d.key === key)?.fullName || '';

/** Item / ticket body for the chosen doctor: a login account or an HR doctor. */
export function doctorBody(key: string | undefined, specialty?: string | null) {
  if (!key) return {};
  const [type, rawId] = key.split(':');
  return { ...(type === 'employee' ? { doctorEmployeeId: Number(rawId) } : { doctorId: Number(rawId) }), ...(specialty ? { doctorSpecialty: specialty } : {}) };
}

type Props = {
  id: string; label: string; book: DoctorBook; specialty: string | null; value: string; required?: boolean;
  onChange(key: string): void;
};

/**
 * Doctor list for one specialty: those of the specialty first (on duty today at the top),
 * then everyone else in a second group, for a specialty with no doctor listed under it.
 */
export function DoctorSelect({ id, label, book, specialty, value, required, onChange }: Props) {
  const spec = (specialty || '').trim();
  const inSpec = spec ? book.doctors.filter((d) => norm(d.specialties).includes(spec)) : [];
  const rest = book.doctors.filter((d) => !inSpec.includes(d));
  // On shift now first, then those holding a clinic today, then by name
  const rank = (d: Doctor) => (book.onShift.has(d.key) ? 2 : book.onDuty.has(d.key) ? 1 : 0);
  const order = (list: Doctor[]) => [...list].sort((x, y) => (rank(y) - rank(x)) || x.fullName.localeCompare(y.fullName, 'ar'));
  const text = (d: Doctor) => {
    const s = book.onShift.get(d.key);
    if (s) return `${d.fullName} — في الشيفت الآن (${s.shiftName} ${s.startTime}–${s.endTime})`;
    const c = book.onDuty.get(d.key);
    return c ? `${d.fullName} — في العيادة اليوم ${c.startTime}–${c.endTime}` : d.fullName;
  };
  const missing = required && !value;
  const onShiftNow = shiftDoctors(book, spec);
  const hint = !spec ? null
    : onShiftNow.length > 1 ? `${onShiftNow.length} أطباء ${spec} في الشيفت الآن، اختر واحداً`
      : onShiftNow.length === 1 ? (value === onShiftNow[0].key ? 'اختير تلقائياً: في الشيفت الآن' : null)
        : `لا يوجد طبيب ${spec} في الشيفت الآن`;
  return (
    <div className="field doctor-pick">
      <label htmlFor={id}>{label}{required && ' *'}</label>
      <select id={id} value={value} required={required} aria-invalid={missing || undefined} data-doctor-pick={missing ? 'missing' : 'ok'} data-search
        onChange={(e) => onChange(e.target.value)}>
        <option value="">{book.doctors.length ? '— اختر الطبيب —' : 'لا يوجد أطباء مسجلون'}</option>
        {inSpec.length > 0 && (
          <optgroup label={`أطباء ${spec}`}>
            {order(inSpec).map((d) => <option key={d.key} value={d.key} data-keywords={norm(d.specialties).join(' ')}>{text(d)}</option>)}
          </optgroup>
        )}
        {rest.length > 0 && (
          <optgroup label={inSpec.length ? 'أطباء آخرون' : 'كل الأطباء'}>
            {order(rest).map((d) => <option key={d.key} value={d.key} data-keywords={norm(d.specialties).join(' ')}>{text(d)}</option>)}
          </optgroup>
        )}
      </select>
      {hint && <div className="muted doctor-hint">{hint}</div>}
    </div>
  );
}

/** Focus the first doctor list still empty on the screen (Alt+D). */
export function focusMissingDoctor() {
  // Only lists on screen: the hidden tabs keep their forms in the page
  const shown = [...document.querySelectorAll<HTMLSelectElement>('select[data-doctor-pick]')].filter((x) => x.offsetParent !== null);
  const el = shown.find((x) => x.dataset.doctorPick === 'missing') || shown[0];
  el?.focus();
  return Boolean(el);
}
