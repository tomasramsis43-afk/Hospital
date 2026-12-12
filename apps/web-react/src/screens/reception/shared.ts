import { api, ask, lang } from '../../lib/legacy';

export type Patient = { id: number; fullName: string; mrn?: string; phone?: string; gender?: string; dateOfBirth?: string | null; allergies?: string[]; [k: string]: unknown };
export type Service = {
  id: number; nameAr: string; nameEn?: string | null; code?: string; category?: string; specialty?: string | null; specialtyCode?: string; visitKind?: string;
  priceMode?: 'fixed' | 'open' | 'variable'; price: number | string; minPrice?: number; maxPrice?: number; vatRate?: number | string; isActive?: boolean;
};
export type CategoryRate = { category: string; coveragePercent: number; hospitalSharePercent: number };
export type Contract = {
  id: number; companyName?: string; coveragePercent?: number | string; hospitalSharePercent?: number | string; maxCoverageAmount?: number | string | null;
  /** Departments with their own company % / hospital %; any other department uses the contract's own rates. */
  categoryRates?: CategoryRate[];
  endDate?: string;
};
export type DraftLine = {
  key: string; serviceId: number; nameAr: string; quantity: number; price: number; specialty: string | null;
  open?: boolean; variable?: boolean; doctorWaived?: boolean; minPrice?: number; maxPrice?: number;
  priceDoctor?: string; priceDoctorName?: string; priceNote?: string;
  /** Procedures: the doctor who performs the line (user:ID or employee:ID), one per specialty. */
  doctor?: string;
  /** Whose revenue the line is: the doctor's share as usual, or the administration keeps it all. */
  revenueTo?: 'doctor' | 'hospital';
};
export type InvoiceItem = {
  serviceId: number; description: string; quantity: number | string; amount: number | string; priceSource?: string; priceDoctorKey?: string; priceDoctorName?: string; priceNote?: string; doctorWaived?: boolean;
  doctorId?: number | null; doctorEmployeeId?: number | null; doctorName?: string | null; doctorSpecialty?: string | null;
  revenueTo?: 'doctor' | 'hospital';
};
/** The performing doctor of an invoice line, as a picker key. */
export const itemDoctorKey = (i: InvoiceItem) => (i.doctorEmployeeId ? `employee:${i.doctorEmployeeId}` : i.doctorId ? `user:${i.doctorId}` : undefined);
export type Invoice = {
  id: number; invoiceNumber: string; patientId: number; patientName?: string; status: string; total: number | string; paidAmount?: number | string; remaining?: number | string;
  returnReason?: string; sentAt?: string; createdAt: string; version?: number; specialty?: string; doctorName?: string; discountPercent?: number; discountReason?: string;
  cancelRequest?: { status: string; kind?: string } | null; items?: InvoiceItem[]; contractId?: number | null;
};
export type OpenVisit = { id: number; patientId: number; patientName?: string; specialty?: string; queueNumber?: number; queueStatus: string; openedAt: string; doctorId?: number; doctorEmployeeId?: number; doctorName?: string | null };
export type Appointment = { id: number; patientId: number; patientName?: string; patientMrn?: string; specialty?: string; doctorName?: string; doctorId?: number | null; doctorEmployeeId?: number | null; scheduledAt: string; status: string; notes?: string };
export type Doctor = { key: string; doctorType: 'user' | 'employee'; userId?: number | null; employeeId?: number | null; fullName: string; specialties: string[] };
export type CatalogEntry = { code: string; nameAr: string };
export type Clinic = {
  scheduleId: number; specialty: string; startTime: string; endTime: string; room?: string; ended?: boolean; status?: string;
  doctorType?: string; doctorId?: number; doctorEmployeeId?: number; doctorName: string; coveringDoctorId?: number; coveringDoctorName?: string;
};
export type ClinicDay = { date: string; clinics: Clinic[] };
export type ClinicDoc = { id: string; name: string; cover: boolean };
export type Slot = { startsAt: string; status: string };

export const money = (v: unknown) => Number(v || 0).toFixed(2);
export const nowKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random()}`);
export const localDay = (value: string | number) => new Date(value).toLocaleDateString('en-CA');
export const todayLocal = () => new Date().toLocaleDateString('en-CA');
const locale = () => (lang() === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn');
export const clock = (iso: string) => new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
export const stamp = (iso: string) => new Date(iso).toLocaleString(locale());

export const APPT_STATUS: Record<string, string> = { booked: 'محجوز', checked_in: 'حضر', cancelled: 'ملغي', no_show: 'لم يحضر' };
export const INV_STATUS: Record<string, string> = { draft: 'في المعمل/الأشعة', sent: 'مرسلة للخزنة', approved: 'معتمدة', partial: 'جزئي', paid: 'مسددة', returned: 'مرتجعة', voided: 'ملغاة' };
export const ER_STATUS: Record<string, string> = { waiting: 'ينتظر', triaged: 'تم الفرز', in_treatment: 'قيد العلاج', admitted: 'دخول', discharged: 'خروج', left: 'انصراف' };
export const UNPAID = ['sent', 'approved', 'partial', 'returned'];
/** Procedure lines are grouped by their service's specialty; one doctor performs each group. */
export const GENERAL_SPECIALTY = 'عام';
export const lineSpecialty = (d: DraftLine) => (d.specialty || '').trim() || GENERAL_SPECIALTY;
export const isProcedure = (d: DraftLine, services: Service[]) => services.find((s) => s.id === d.serviceId)?.category === 'procedure';

export const OTHER_TITLES: Record<string, string> = { lab: 'معمل', radiology: 'أشعة', procedure: 'إجراءات' };
export type Tab = 'clinic' | 'lab' | 'radiology' | 'procedure' | 'emergency';

export const ageYears = (dob: string) => Math.floor((Date.now() - new Date(dob).getTime()) / 31557600000);

export function daysAgo(value: string) {
  const days = Math.round((new Date(localDay(Date.now())).getTime() - new Date(localDay(value)).getTime()) / 86400000);
  return days === 0 ? 'اليوم' : days === 1 ? 'أمس' : `منذ ${days} يوم`;
}

export const latinDigits = (v: unknown) => String(v ?? '')
  .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
  .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0));

export function describeNationalId(id: string) {
  if (id.length !== 14) return '';
  const invalid = 'الرقم القومي غير صحيح';
  if (!/^[23]\d{13}$/.test(id)) return invalid;
  const date = `${id[0] === '2' ? 19 : 20}${id.slice(1, 3)}-${id.slice(3, 5)}-${id.slice(5, 7)}`;
  const born = new Date(`${date}T00:00:00Z`);
  const now = new Date();
  if (Number.isNaN(born.getTime()) || born.toISOString().slice(0, 10) !== date || born > now) return invalid;
  let age = now.getUTCFullYear() - born.getUTCFullYear();
  if (now.toISOString().slice(5, 10) < date.slice(5)) age -= 1;
  return `${Number(id[12]) % 2 ? 'ذكر' : 'أنثى'} · ${age} سنة · مواليد ${date}`;
}

/** The company % and hospital % the contract gives one department (its own rate, else the contract's). */
export function contractRate(contract: Contract, category?: string | null) {
  const own = (contract.categoryRates || []).find((r) => r.category === (category || 'other'));
  return own
    ? { company: Number(own.coveragePercent), hospital: Number(own.hospitalSharePercent || 0) }
    : { company: Number(contract.coveragePercent || 0), hospital: Number(contract.hospitalSharePercent || 0) };
}

/**
 * Mirrors splitCoverage() on the server: each line takes its department's company % and hospital %,
 * the company total is capped by the contract's maximum, and the patient pays the rest.
 * lines: each line's value after discount and with VAT, and its service category.
 */
export function splitShares(contract: Contract | null, lines: Array<{ amount: number; category?: string | null }>) {
  if (!contract) return null;
  const total = lines.reduce((a, l) => a + l.amount, 0);
  let company = 0;
  let hospital = 0;
  const pcts = new Set<string>();
  for (const l of lines) {
    const r = contractRate(contract, l.category);
    company += l.amount * r.company / 100;
    hospital += l.amount * r.hospital / 100;
    pcts.add(`${r.company}/${r.hospital}`);
  }
  if (contract.maxCoverageAmount != null && contract.maxCoverageAmount !== '') company = Math.min(company, Number(contract.maxCoverageAmount));
  hospital = Math.min(hospital, total - company);
  // One rate for the whole bill when every line has the same; otherwise the labels say "by department".
  const one = pcts.size === 1 ? contractRate(contract, lines[0]?.category) : null;
  return { company, hospital, patient: Math.max(0, total - company - hospital), companyPct: one ? one.company : null, hospitalPct: one ? one.hospital : null };
}

/** "حصة جهة التعاقد (25%)", or "(حسب القسم)" when the lines of one bill fall under different rates. */
export const shareLabel = (title: string, pct: number | null) => `${title} (${pct == null ? 'حسب القسم' : pct + '%'})`;

/** A contract's rate for display: the general one, marked when some departments have their own. */
export const contractPctText = (c: Contract) => `${Number(c.coveragePercent || 0)}%${c.categoryRates?.length ? ' + نسب أقسام' : ''}`;

type UserDoc = { id: number; fullName: string; specialties?: string[] };
type HrDoc = { id: number; employeeId?: number; userId?: number | null; fullName: string; specialties?: string[] };

/** Doctors who can decide an open price or own an appointment: system users and HR doctors not linked to one. */
export async function loadProviders() {
  const [userDocs, hrDocs] = await Promise.all([api<UserDoc[]>('/users/doctors').catch(() => []), api<HrDoc[]>('/hr/doctors').catch(() => [])]);
  const linked = new Set(userDocs.map((d) => d.id));
  return [
    ...userDocs.map((d) => ({ key: `user:${d.id}`, fullName: d.fullName })),
    ...hrDocs.filter((d) => !(d.userId && linked.has(d.userId))).map((d) => ({ key: `employee:${d.employeeId || d.id}`, fullName: d.fullName }))
  ];
}

/** Every doctor in the system (login account with the doctor role or an HR doctor), one entry per person. */
export async function loadVisitDoctors(): Promise<{ doctors: Doctor[]; catalog: CatalogEntry[] }> {
  const [users, employees, catalog] = await Promise.all([
    api<UserDoc[]>('/users/doctors').catch(() => []),
    api<HrDoc[]>('/hr/doctors').catch(() => []),
    api<CatalogEntry[]>('/specialties/catalog').catch(() => [])
  ]);
  const fromUsers: Doctor[] = (Array.isArray(users) ? users : []).map((d) => ({ key: `user:${d.id}`, doctorType: 'user', userId: d.id, fullName: d.fullName, specialties: d.specialties || [] }));
  const fromHr: Doctor[] = (Array.isArray(employees) ? employees : []).map((d) => ({
    key: `employee:${d.employeeId || d.id}`, doctorType: 'employee', employeeId: d.employeeId || d.id, userId: d.userId ?? null, fullName: d.fullName, specialties: d.specialties || []
  }));
  const seen = new Set<string>();
  const doctors: Doctor[] = [];
  for (const d of [...fromUsers, ...fromHr]) {
    const k = (d.fullName || '').trim();
    if (k && seen.has(k) && d.doctorType === 'employee') continue;
    if (d.doctorType === 'employee' && d.userId && fromUsers.some((u) => u.userId === d.userId)) continue;
    if (k) seen.add(k);
    doctors.push(d);
  }
  return { doctors, catalog: Array.isArray(catalog) ? catalog : [] };
}

/** The doctor decides an open price; reception only types it. Price, doctor and a note are all required. */
export async function askOpenPrice(s: { nameAr: string; minPrice?: number; maxPrice?: number }, current?: DraftLine) {
  const doctors = await loadProviders();
  if (!doctors.length) throw new Error('لا يوجد أطباء مسجلون لاختيار الطبيب الذي حدد السعر');
  if (current?.priceDoctor && !doctors.some((d) => d.key === current.priceDoctor)) doctors.push({ key: current.priceDoctor, fullName: current.priceDoctorName || 'طبيب' });
  const vals = await ask({
    title: `سعر ${s.nameAr}`, saveLabel: 'إضافة للفاتورة',
    message: `الطبيب هو من يحدد السعر. المسموح من ${money(s.minPrice)} إلى ${money(s.maxPrice)} ج.م، وأي سعر خارج ذلك يحتاج موافقة مشرف.`,
    fields: [
      { name: 'price', label: 'السعر الذي حدده الطبيب (ج.م)', type: 'number', step: '0.01', min: 0, required: true, value: current ? current.price : '' },
      { name: 'doctor', label: 'الطبيب الذي حدد السعر', type: 'select', required: true, options: [['', 'اختر الطبيب'], ...doctors.map((d): [string, string] => [d.key, d.fullName])], value: current?.priceDoctor || '' },
      { name: 'note', label: 'ملاحظة (مثال: 5 غرز - جرح قطعي)', type: 'textarea', required: true, maxLength: 300, value: current?.priceNote || '' }
    ]
  });
  if (!vals) return null;
  if (!(Number(vals.price) > 0)) throw new Error('اكتب السعر الذي حدده الطبيب');
  if (!vals.doctor) throw new Error('اختر الطبيب الذي حدد السعر');
  if (!String(vals.note || '').trim()) throw new Error('اكتب ملاحظة السعر');
  const doctor = doctors.find((d) => d.key === vals.doctor);
  return { price: Number(vals.price), priceDoctor: vals.doctor, priceDoctorName: doctor ? doctor.fullName : '', priceNote: String(vals.note).trim() };
}

export function dayTitle(date: string, i: number) {
  const d = new Date(`${date}T12:00:00Z`);
  const ar = lang() !== 'en';
  const weekday = d.toLocaleDateString(ar ? 'ar-EG' : 'en-GB', { weekday: 'long', timeZone: 'UTC' });
  const name = i === 0 ? 'اليوم' : i === 1 ? 'غداً' : weekday;
  const short = d.toLocaleDateString(ar ? 'ar-EG-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'numeric', timeZone: 'UTC' });
  return { name, sub: short + (i < 2 ? ` · ${weekday}` : '') };
}

/** Doctor shown for a clinic: the cover if the doctor is absent and someone covers, none if absent. */
export function clinicDoctor(c: Clinic): ClinicDoc | null {
  if (c.status === 'covered') return { id: `user:${c.coveringDoctorId}`, name: c.coveringDoctorName || '', cover: true };
  if (c.status === 'absent') return null;
  if (c.doctorType === 'employee') return { id: `employee:${c.doctorEmployeeId}`, name: c.doctorName, cover: false };
  return { id: `user:${c.doctorId}`, name: c.doctorName, cover: false };
}

export const cairoNow = () => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Cairo' });

export const providerBody = (key: string) => {
  const [type, rawId] = key.split(':');
  return type === 'employee' ? { doctorEmployeeId: Number(rawId) } : { doctorId: Number(rawId) };
};
