/** Display formatting shared by the screens; the legacy screens use the same locales and output. */
const NUM = 'ar-EG-u-nu-latn';
export const money = (v: unknown): string =>
  `${Number(v || 0).toLocaleString(NUM, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج.م`;
export const num = (v: unknown, digits = 0): string => Number(v || 0).toLocaleString(NUM, { maximumFractionDigits: digits });
export const dateTime = (v: unknown): string => (v ? new Date(String(v)).toLocaleString(NUM, { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' }) : '—');
export const date = (v: unknown): string => (v ? String(v).slice(0, 10) : '—');
export const time = (v: unknown): string => (v ? new Date(String(v)).toLocaleTimeString(NUM, { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' }) : '—');

/** Service categories (services.category) in the order screens list them, with their Arabic names. */
export const SERVICE_CATEGORIES: Array<[string, string]> = [
  ['clinic', 'العيادات الخارجية'], ['dental', 'الأسنان'], ['lab', 'المعمل'], ['radiology', 'الأشعة'], ['procedure', 'إجراء طبي'], ['emergency', 'الطوارئ'],
  ['inpatient', 'الإقامة الداخلية'], ['intermediate', 'العناية المتوسطة'], ['icu', 'العناية المركزة'], ['nursery', 'الحضانة'],
  ['dialysis', 'غسيل الكلى'], ['pharmacy', 'الصيدلية'], ['room', 'غرفة وسرير'], ['nursing', 'تمريض'], ['other', 'أخرى']
];

/**
 * A service name with its price, when the server sent one. Prices reach only reception and the
 * accounts side; for everyone else the field is absent and just the name shows.
 */
export const withPrice = (name: string, price?: string | number | null): string =>
  (price == null || price === '' ? name : `${name} — ${price}`);
