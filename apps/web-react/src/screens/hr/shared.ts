export type Employee = {
  id: number; employeeCode: string; fullName: string; department?: string; jobTitle?: string; phone?: string; staffCategory: string; specialties?: string[];
  baseSalary?: number; isActive: boolean; isDoctor?: boolean; isInsured?: boolean; hireDate?: string; account?: { username: string; isActive: boolean } | null;
};
export const STAFF_LABELS: Record<string, string> = { doctor: 'الأطباء', nursing: 'التمريض', technician: 'الفنيون (معمل وأشعة)', pharmacy: 'الصيادلة', admin: 'الإداريون', support: 'الخدمات المعاونة', other: 'أخرى' };
export const STAFF_ORDER = Object.keys(STAFF_LABELS);
/** Every job title belongs to exactly one category; the first one is the default. */
export const JOB_TITLES: Record<string, string[]> = {
  doctor: ['طبيب'], nursing: ['ممرض', 'ممرضة', 'رئيس تمريض', 'مشرف تمريض'], technician: ['فني معمل', 'فني أشعة', 'أخصائي تحاليل', 'أخصائي أشعة'],
  pharmacy: ['صيدلي', 'مساعد صيدلي', 'مدير صيدلية'], admin: ['موظف استقبال', 'محاسب', 'أمين خزنة', 'سكرتير', 'موظف موارد بشرية', 'مدير إداري'],
  support: ['عامل نظافة', 'أمن', 'سائق', 'عامل'], other: ['أخرى']
};
export const jobTitleOptions = (cat: string): Array<[string, string]> => (JOB_TITLES[cat] || JOB_TITLES.other).map((t) => [t, t]);
/** Doctors belong to a medical specialty; everyone else to an organization department. */
export const deptOptions = (cat: string, specialties: string[], orgDepartments: string[]): Array<[string, string]> => (cat === 'doctor'
  ? [['', 'اختر القسم / التخصص'], ...specialties.map((n): [string, string] => [n, n])]
  : [['عام', 'عام'], ...orgDepartments.filter((n) => n !== 'عام').map((n): [string, string] => [n, n])]);
export const ROLE_CHOICES: Array<[string, string]> = [['doctor', 'طبيب'], ['nurse', 'تمريض'], ['reception', 'استقبال'], ['cashier', 'خزنة'], ['lab_tech', 'فني معمل'], ['radiology_tech', 'فني أشعة'], ['pharmacist', 'صيدلي'], ['storekeeper', 'أمين مخزن'], ['accountant', 'محاسب'], ['quality', 'جودة']];
export const money = (v: unknown) => Number(v || 0).toFixed(2);
export const today = () => new Date().toLocaleDateString('en-CA');
export const norm = (v: unknown) => String(v ?? '').normalize('NFKC').toLocaleLowerCase('ar-EG').replace(/\s+/g, ' ').trim();
export const byText = (a: unknown, b: unknown) => String(a || '').localeCompare(String(b || ''), 'ar', { sensitivity: 'base', numeric: true });
/** Egyptian national ID: century digit, birth date, then an odd/even gender digit. */
export function parseNid(v: string) {
  if (!/^[23]\d{13}$/.test(v)) return null;
  const y = (v[0] === '2' ? 1900 : 2000) + Number(v.slice(1, 3)); const m = Number(v.slice(3, 5)); const d = Number(v.slice(5, 7));
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return { birth: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, gender: Number(v[12]) % 2 ? 'male' : 'female' };
}
export type Ctx = { employees: Employee[]; specialties: string[]; orgDepartments: string[]; reloadEmployees(): Promise<void>; countsChanged(): void };
