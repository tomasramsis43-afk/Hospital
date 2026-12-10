import { useLoad } from '../../lib/hooks';
import { api } from '../../lib/legacy';
import { clinicDoctor, loadVisitDoctors, todayLocal, type Clinic, type ClinicDay, type Doctor } from './shared';

/** Every doctor, the specialty catalog and who holds a clinic today: loaded once for the procedures and ER pickers. */
export type DoctorBook = { doctors: Doctor[]; specialties: string[]; onDuty: Map<string, Clinic> };

const norm = (arr: unknown[] | undefined) => (arr || []).map((x) => String(x).trim()).filter(Boolean);

export function useDoctorBook(): DoctorBook {
  const base = useLoad(loadVisitDoctors);
  const today = useLoad(() => api<ClinicDay[]>(`/clinic-schedules/upcoming?from=${todayLocal()}&days=1`).catch(() => []));
  const doctors = base.data?.doctors || [];
  const official = (base.data?.catalog || []).map((c) => c.nameAr);
  const withDoctor = [...new Set(doctors.flatMap((d) => norm(d.specialties)))].filter((n) => !official.includes(n)).sort((x, y) => x.localeCompare(y, 'ar'));
  const onDuty = new Map<string, Clinic>();
  for (const c of today.data?.[0]?.clinics || []) {
    const d = clinicDoctor(c);
    if (d && !c.ended) onDuty.set(d.id, c);
  }
  return { doctors, specialties: [...official, ...withDoctor], onDuty };
}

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
  const order = (list: Doctor[]) => [...list].sort((x, y) => (Number(book.onDuty.has(y.key)) - Number(book.onDuty.has(x.key))) || x.fullName.localeCompare(y.fullName, 'ar'));
  const text = (d: Doctor) => {
    const c = book.onDuty.get(d.key);
    return c ? `${d.fullName} — في العيادة اليوم ${c.startTime}–${c.endTime}` : d.fullName;
  };
  const missing = required && !value;
  return (
    <div className="field doctor-pick">
      <label htmlFor={id}>{label}{required && ' *'}</label>
      <select id={id} value={value} required={required} aria-invalid={missing || undefined} data-doctor-pick={missing ? 'missing' : 'ok'}
        onChange={(e) => onChange(e.target.value)}>
        <option value="">{book.doctors.length ? '— اختر الطبيب —' : 'لا يوجد أطباء مسجلون'}</option>
        {inSpec.length > 0 && (
          <optgroup label={`أطباء ${spec}`}>
            {order(inSpec).map((d) => <option key={d.key} value={d.key}>{text(d)}</option>)}
          </optgroup>
        )}
        {rest.length > 0 && (
          <optgroup label={inSpec.length ? 'أطباء آخرون' : 'كل الأطباء'}>
            {order(rest).map((d) => <option key={d.key} value={d.key}>{text(d)}</option>)}
          </optgroup>
        )}
      </select>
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
