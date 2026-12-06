/**
 * Egyptian national ID (14 digits): C YYMMDD GG SSSS K
 * C: 2 = born 1900-1999, 3 = born 2000-2099. GG: governorate code.
 * The digit before the check digit is odd for males, even for females.
 */
const GOVERNORATES = {
  '01': 'القاهرة', '02': 'الإسكندرية', '03': 'بورسعيد', '04': 'السويس',
  '11': 'دمياط', '12': 'الدقهلية', '13': 'الشرقية', '14': 'القليوبية',
  '15': 'كفر الشيخ', '16': 'الغربية', '17': 'المنوفية', '18': 'البحيرة',
  '19': 'الإسماعيلية', '21': 'الجيزة', '22': 'بني سويف', '23': 'الفيوم',
  '24': 'المنيا', '25': 'أسيوط', '26': 'سوهاج', '27': 'قنا', '28': 'أسوان',
  '29': 'الأقصر', '31': 'البحر الأحمر', '32': 'الوادي الجديد', '33': 'مطروح',
  '34': 'شمال سيناء', '35': 'جنوب سيناء', '88': 'مولود خارج مصر'
};

function parseNationalId(value) {
  const id = String(value ?? '').trim();
  if (!/^[23]\d{13}$/.test(id)) return null;
  const year = (id[0] === '2' ? 1900 : 2000) + Number(id.slice(1, 3));
  const month = Number(id.slice(3, 5));
  const day = Number(id.slice(5, 7));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  if (date.getTime() > Date.now()) return null;
  const code = id.slice(7, 9);
  if (!GOVERNORATES[code]) return null;
  return {
    dateOfBirth: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    gender: Number(id[12]) % 2 === 1 ? 'male' : 'female',
    governorate: GOVERNORATES[code],
    governorateCode: code
  };
}

module.exports = { parseNationalId, GOVERNORATES };
