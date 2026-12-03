/**
 * Arabic text folding for search. Mirrors the arabic_normalize() SQL function
 * (migration 0003) so a query matches the generated patients.search_name column.
 */
const FROM = 'أإآٱىةؤئ٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹';
const TO = 'اااايهوي01234567890123456789';
const MAP = new Map([...FROM].map((c, i) => [c, TO[i]]));

function normalizeArabic(text) {
  return String(text ?? '')
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/./gu, (c) => MAP.get(c) ?? c)
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

module.exports = { normalizeArabic };
