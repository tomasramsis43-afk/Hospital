import { lang } from './legacy';

export type VitalValues = Partial<Record<'bpSys' | 'bpDia' | 'pulse' | 'temp' | 'rr' | 'spo2' | 'weightKg' | 'heightCm' | 'glucose' | 'pain' | 'bmi', number>>;
export type VitalRow = { id: string; source: string; values: VitalValues; at: string; by?: string; note?: string };

export const VITALS: Array<[keyof VitalValues, string, string, Record<string, number>]> = [
  ['bpSys', 'الضغط الانقباضي', 'mmHg', { min: 40, max: 300 }],
  ['bpDia', 'الضغط الانبساطي', 'mmHg', { min: 20, max: 200 }],
  ['pulse', 'النبض', '/د', { min: 20, max: 250 }],
  ['temp', 'الحرارة', '°C', { min: 30, max: 45, step: 0.1 }],
  ['rr', 'التنفس', '/د', { min: 4, max: 80 }],
  ['spo2', 'تشبع الأكسجين', '%', { min: 50, max: 100 }],
  ['weightKg', 'الوزن', 'كجم', { min: 0.3, max: 400, step: 0.1 }],
  ['heightCm', 'الطول', 'سم', { min: 30, max: 250 }],
  ['glucose', 'السكر العشوائي', 'mg/dL', { min: 10, max: 1000 }],
  ['pain', 'الألم (0–10)', '', { min: 0, max: 10 }]
];
export const SOURCE: Record<string, string> = { clinic: 'العيادة', nursing: 'التمريض', er: 'الطوارئ' };

export function ageText(dob?: string) {
  if (!dob) return '';
  const d = new Date(dob);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  let y = now.getFullYear() - d.getFullYear();
  if (now < new Date(now.getFullYear(), d.getMonth(), d.getDate())) y -= 1;
  const en = lang() === 'en';
  if (y >= 2) return en ? `${y} y` : `${y} سنة`;
  const m = (now.getFullYear() - d.getFullYear()) * 12 + now.getMonth() - d.getMonth();
  return en ? `${Math.max(m, 0)} mo` : `${Math.max(m, 0)} شهر`;
}
/** "120/80 · نبض 72 · 37.2°" from the newest reading */
export function vitalsLine(v?: VitalValues) {
  if (!v) return '';
  const [bp, hr, t, o2, wt] = lang() === 'en' ? ['BP', 'Pulse', 'Temp', 'SpO₂', 'Weight'] : ['ضغط', 'نبض', 'حرارة', 'أكسجين', 'وزن'];
  return [v.bpSys && v.bpDia ? `${bp} ${v.bpSys}/${v.bpDia}` : '', v.pulse ? `${hr} ${v.pulse}` : '', v.temp ? `${t} ${v.temp}°` : '', v.spo2 ? `${o2} ${v.spo2}%` : '', v.weightKg ? `${wt} ${v.weightKg}` : '']
    .filter(Boolean).join(' · ');
}
/** Out-of-range readings get the warning colour (adult reference values). */
export function abnormal(k: keyof VitalValues, n: number) {
  const r: Partial<Record<keyof VitalValues, [number, number]>> = { bpSys: [90, 140], bpDia: [60, 90], pulse: [55, 105], temp: [36, 37.8], rr: [10, 24], spo2: [94, 100], glucose: [70, 200] };
  const x = r[k];
  return x ? n < x[0] || n > x[1] : false;
}

export function Chips({ label, items, tone }: { label: string; items?: string[]; tone: 'danger' | 'warning' | 'neutral' }) {
  if (!items?.length) return null;
  return (
    <div className={`chip-row tone-${tone}`}>
      <span className="chip-label">{label}</span>
      {items.map((x) => <span className="chip" key={x}><bdi>{x}</bdi></span>)}
    </div>
  );
}

/** Small line of one measurement over time, oldest to newest. Real readings only. */
export function Trend({ rows, k }: { rows: VitalRow[]; k: keyof VitalValues }) {
  const pts = rows.filter((r) => typeof r.values[k] === 'number').slice(0, 12).reverse().map((r) => r.values[k] as number);
  if (pts.length < 2) return null;
  const min = Math.min(...pts), max = Math.max(...pts), span = max - min || 1;
  const w = 96, h = 26;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${((i / (pts.length - 1)) * w).toFixed(1)},${(h - 3 - ((p - min) / span) * (h - 6)).toFixed(1)}`).join(' ');
  return <svg className="trend" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
