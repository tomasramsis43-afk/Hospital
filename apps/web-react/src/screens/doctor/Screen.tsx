import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, ask, editRecord, fmt, hasRole, lang, patch, print, reasonField, toast, user } from '../../lib/legacy';
import { useAction, useListNav, useLive, useLoad } from '../../lib/hooks';
import { escapeHtml as esc } from '../../lib/html';
import { ExportButtons } from '../../components/ExportButtons';
import { Segmented } from '../../components/Segmented';
import { searchIcd, icdLabel } from '../../lib/icd10';

type Visit = { id: number; patientId: number; patientName?: string; patientMrn?: string; visitNumber: string; specialty?: string; queueNumber?: number; queueStatus?: string; openedAt: string; doctorName?: string };
type Profile = { id: number; dateOfBirth?: string; chronicConditions?: string[]; currentMedications?: string[]; emergencyContact?: { name?: string; phone?: string; relation?: string } | null };
type VitalValues = Partial<Record<'bpSys' | 'bpDia' | 'pulse' | 'temp' | 'rr' | 'spo2' | 'weightKg' | 'heightCm' | 'glucose' | 'pain' | 'bmi', number>>;
type VitalRow = { id: string; source: string; values: VitalValues; at: string; by?: string; note?: string };
type Note = { id: number; doctorId?: number; doctorName?: string; createdAt: string; specialty?: string; chiefComplaint?: string; history?: string; examination?: string; diagnosis?: string[]; plan?: string; visitId?: number };
type Order = { id: number; orderType: string; priority: string; status: string; orderedByName?: string; items?: Array<{ name?: string; description?: string }> };
type Encounter = { visit: Visit; patient: { id: number; fullName: string; mrn: string; gender?: string; bloodType?: string; phone?: string; allergies?: string[] }; notes: Note[]; orders: Order[] };
type Alert = { severity: string; message: string };
type RxItem = { drugName: string; genericName?: string; strengthMg?: string; doseText?: string; timesPerDay?: string; durationDays?: string; quantity?: string; route: string; instructions?: string };
type Rx = { id: number; rxNumber: string; status: string; createdAt: string; prescriberName?: string; patientName: string; mrn?: string; allergies: string[]; notes?: string; alerts: Alert[]; items: RxItem[] };
type Line = { key: number; itemId?: number; drugName: string; genericName: string; strengthMg: string; timesPerDay: string; durationDays: string; quantity: string; qtyTouched?: boolean; route: string; instructions: string };
type Drug = { itemId: number; name: string; genericName?: string; inStock?: boolean };

const STATUS: Record<string, string> = { pending: 'بانتظار السداد', paid: 'مدفوع', in_progress: 'جارٍ التنفيذ', completed: 'مكتمل', cancelled: 'ملغي' };
const NEXT: Record<string, string> = { pending: 'paid', paid: 'in_progress', in_progress: 'completed' };
const ROUTE: Record<string, string> = { oral: 'بالفم', iv: 'وريدي', im: 'عضلي', sc: 'تحت الجلد', topical: 'موضعي', inhaled: 'استنشاق', rectal: 'شرجي', sublingual: 'تحت اللسان', ophthalmic: 'قطرة عين', otic: 'قطرة أذن', nasal: 'بالأنف', other: 'أخرى' };
const SEV: Record<string, [string, string]> = { contraindicated: ['ممنوع', 'danger'], major: ['خطير', 'danger'], moderate: ['متوسط', 'warning'], minor: ['بسيط', 'info'] };
const RX_STATUS: Record<string, [string, string]> = { active: ['نشطة', 'info'], partially_dispensed: ['صُرفت جزئياً', 'warning'], dispensed: ['صُرفت', 'success'], cancelled: ['ملغاة', 'danger'], completed: ['منتهية', ''] };
const SPECIALTIES = ['عام', 'باطنة', 'أطفال', 'عظام', 'نساء وتوليد', 'جراحة', 'جلدية'];
const dt = (d: string) => new Date(d).toLocaleString('ar-EG-u-nu-latn');
const split = (s: string) => s.split(/[،,]/).map((x) => x.trim()).filter(Boolean);
let lineSeq = 0;
const blankLine = (): Line => ({ key: ++lineSeq, drugName: '', genericName: '', strengthMg: '', timesPerDay: '', durationDays: '', quantity: '', route: 'oral', instructions: '' });
const toItems = (lines: Line[]) => lines.filter((l) => l.drugName.trim()).map((l) => ({
  itemId: l.itemId, drugName: l.drugName.trim(), genericName: l.genericName.trim() || undefined, strengthMg: l.strengthMg || undefined,
  timesPerDay: l.timesPerDay || undefined, durationDays: l.durationDays || undefined, quantity: l.quantity || undefined, route: l.route, instructions: l.instructions.trim() || undefined
}));
function rxDose(i: RxItem) {
  const en = lang() === 'en';
  return [i.strengthMg ? `${i.strengthMg} ${en ? 'mg' : 'مجم'}` : i.doseText, i.timesPerDay ? (en ? `${i.timesPerDay}× a day` : `${i.timesPerDay} مرات يومياً`) : '', i.durationDays ? (en ? `${i.durationDays} days` : `${i.durationDays} يوم`) : '']
    .filter(Boolean).map((x) => ` · ${x}`).join('');
}
function rxPrint(rx: Rx) {
  const rows = rx.items.map((i) => `<tr><td>${esc(i.drugName)}${i.genericName ? `<div class="sub">${esc(i.genericName)}</div>` : ''}</td>
    <td>${i.strengthMg ? `${esc(i.strengthMg)} مجم` : esc(i.doseText || '')}</td><td>${esc(ROUTE[i.route] || i.route)}</td>
    <td>${i.timesPerDay ? `${esc(i.timesPerDay)} مرات يومياً` : ''}</td><td>${i.durationDays ? `${esc(i.durationDays)} يوم` : ''}</td>
    <td>${esc(i.quantity)}</td><td>${esc(i.instructions || '')}</td></tr>`).join('');
  print('openPrintWindow', rx.rxNumber, `
    <div class="head"><div><div class="brand">وصفة طبية</div><div class="sub">${esc(rx.rxNumber)}</div></div>
      <div class="meta">${esc(dt(rx.createdAt))}<br>${esc(rx.prescriberName || '')}</div></div>
    <p><strong>${esc(rx.patientName)}</strong> · ${esc(rx.mrn || '')}${rx.allergies.length ? ` · <strong>حساسية: ${esc(rx.allergies.join('، '))}</strong>` : ''}</p>
    <table><thead><tr><th>الدواء</th><th>الجرعة</th><th>الطريقة</th><th>المرات</th><th>المدة</th><th>الكمية</th><th>تعليمات</th></tr></thead><tbody>${rows}</tbody></table>
    ${rx.notes ? `<p>${esc(rx.notes)}</p>` : ''}
    <div class="foot">توقيع الطبيب: ____________________</div>`);
}

function Prescription({ enc }: { enc: Encounter }) {
  const [lines, setLines] = useState<Line[]>(() => [blankLine()]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [override, setOverride] = useState('');
  const [notes, setNotes] = useState('');
  const [drugs, setDrugs] = useState<Drug[]>([]);
  const formulary = useRef(new Map<string, Drug>());
  const overrideRef = useRef<HTMLInputElement>(null);
  const list = useLoad(() => api<Rx[]>(`/prescriptions?patientId=${enc.patient.id}&limit=10`), String(enc.patient.id));
  const { busy, run } = useAction();
  const lookupTerm = lines.map((l) => l.drugName).join('\u0001');
  const lookup = useRef('');
  const serious = alerts.some((a) => a.severity === 'contraindicated' || a.severity === 'major');

  useEffect(() => {
    const items = toItems(lines);
    const id = setTimeout(() => {
      if (!items.length) { setAlerts([]); return; }
      api<Alert[]>('/prescriptions/check', { patientId: enc.patient.id, items }).then(setAlerts).catch(() => { /* a half-typed line is checked again on the next change */ });
    }, 500);
    return () => clearTimeout(id);
  }, [lines, enc.patient.id]);
  useEffect(() => {
    const q = lookup.current;
    if (q.length < 2) return;
    const id = setTimeout(() => {
      api<Drug[]>(`/prescriptions/formulary?q=${encodeURIComponent(q)}`).catch(() => [] as Drug[]).then((found) => { for (const d of found) formulary.current.set(d.name, d); setDrugs(found); });
    }, 250);
    return () => clearTimeout(id);
  }, [lookupTerm]);

  const update = (key: number, k: keyof Line, v: string) => setLines((ls) => ls.map((l) => {
    if (l.key !== key) return l;
    const n: Line = { ...l, [k]: v };
    if (k === 'quantity') n.qtyTouched = true;
    if ((k === 'timesPerDay' || k === 'durationDays') && !n.qtyTouched) { const t = Number(n.timesPerDay), d = Number(n.durationDays); if (t > 0 && d > 0) n.quantity = String(Math.ceil(t * d)); }
    if (k === 'drugName') {
      lookup.current = v.trim();
      const hit = formulary.current.get(v.trim());
      n.itemId = hit?.itemId;
      if (hit && !n.genericName) n.genericName = hit.genericName || '';
    }
    return n;
  }));
  const remove = (key: number) => setLines((ls) => { const rest = ls.filter((l) => l.key !== key); return rest.length ? rest : [blankLine()]; });
  const save = () => void run(async () => {
    const items = toItems(lines);
    if (!items.length) throw new Error('أضف دواءً واحدًا على الأقل');
    try {
      const rx = await api<Rx>('/prescriptions', { patientId: enc.patient.id, visitId: enc.visit.id, items, notes: notes.trim() || undefined, overrideReason: override.trim() || undefined });
      toast.success(`تم حفظ الوصفة ${rx.rxNumber}`);
      setLines([blankLine()]); setOverride(''); setNotes(''); setAlerts([]);
      await list.reload();
    } catch (err) {
      const a = (err as { details?: { alerts?: Alert[] } }).details?.alerts;
      if (a) { setAlerts(a); setTimeout(() => overrideRef.current?.focus()); }
      throw err;
    }
  });
  const cancel = (rx: Rx) => void run(async () => {
    const v = await ask({ title: 'إلغاء الوصفة', saveLabel: 'إلغاء الوصفة', fields: [reasonField('سبب إلغاء الوصفة')] });
    if (!v) return;
    await api(`/prescriptions/${rx.id}/cancel`, { reason: v.reason });
    toast.success('تم إلغاء الوصفة');
    await list.reload();
  });

  return (
    <section className="panel enc-pane">
      <div className="panel-title"><span>الوصفة الطبية</span><button className="btn" type="button" onClick={() => setLines((ls) => [...ls, blankLine()])}>إضافة دواء</button></div>
      <datalist id="rx-formulary">{drugs.map((d) => <option key={d.itemId} value={d.name} label={[d.genericName, d.inStock ? 'متوفر' : 'غير متوفر بالصيدلية'].filter(Boolean).join(' · ')} />)}</datalist>
      <div className="rx-lines">
        {lines.map((l, i) => {
          const id = (k: string) => `rx${l.key}-${k}`;
          const input = (k: keyof Line, label: string, extra: Record<string, unknown> = {}) => (
            <div className="field"><label htmlFor={id(k)}>{label}</label><input id={id(k)} value={String(l[k] ?? '')} onChange={(e) => update(l.key, k, e.target.value)} {...extra} /></div>
          );
          return (
            <div className="rx-line" key={l.key}>
              {input('drugName', 'الدواء', { list: 'rx-formulary', maxLength: 200, autoComplete: 'off', autoFocus: i > 0 && i === lines.length - 1 })}
              {input('genericName', 'الاسم العلمي', { maxLength: 200, placeholder: 'مثال: amoxicillin' })}
              {input('strengthMg', 'التركيز (مجم)', { type: 'number', min: 0, step: 0.01, inputMode: 'decimal' })}
              {input('timesPerDay', 'مرات / يوم', { type: 'number', min: 0.25, max: 24, step: 0.25 })}
              {input('durationDays', 'المدة (يوم)', { type: 'number', min: 1, max: 365, step: 1 })}
              {input('quantity', 'الكمية', { type: 'number', min: 1, step: 1 })}
              <div className="field"><label htmlFor={id('route')}>طريقة الإعطاء</label><select id={id('route')} value={l.route} onChange={(e) => update(l.key, 'route', e.target.value)} data-no-search>{Object.entries(ROUTE).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></div>
              <button className="btn btn-ghost rx-remove" type="button" aria-label="حذف الدواء" onClick={() => remove(l.key)}>حذف</button>
              <div className="wide">{input('instructions', 'تعليمات للمريض', { maxLength: 300, placeholder: 'بعد الأكل' })}</div>
            </div>
          );
        })}
      </div>
      <div className="rx-alerts" role="status" aria-live="polite">
        {alerts.map((a, i) => { const [label, cls] = SEV[a.severity] || [a.severity, 'info']; return <div key={i} className={`flag ${cls}`}><span className="sev">{label}</span><span>{a.message}</span></div>; })}
      </div>
      {serious && <div className="field"><label htmlFor="rx-override">سبب تجاوز التنبيهات الخطيرة (يُحفظ في سجل المراجعة)</label><input id="rx-override" ref={overrideRef} maxLength={500} value={override} onChange={(e) => setOverride(e.target.value)} /></div>}
      <div className="field"><label htmlFor="rx-notes">ملاحظات للصيدلي</label><input id="rx-notes" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      <div className="actions"><button className="btn btn-primary" type="button" disabled={busy} onClick={save}>حفظ الوصفة</button></div>
      <div className="rx-list">
        {list.data?.map((rx) => {
          const [st, cls] = RX_STATUS[rx.status] || [rx.status, ''];
          return (
            <div className="rx-card" key={rx.id}>
              <div className="rx-card-head">
                <div><strong><bdi>{rx.rxNumber}</bdi></strong> <span className="muted">{`${dt(rx.createdAt)} · ${rx.prescriberName || ''}`}</span></div>
                <div><span className={`flag ${cls}`}>{st}</span>{!!rx.alerts.length && <> <span className="flag warning">{`${rx.alerts.length} تنبيه`}</span></>}</div>
              </div>
              <ul>{rx.items.map((i, j) => <li key={j}><bdi translate="no">{i.drugName}</bdi>{rxDose(i)}</li>)}</ul>
              <div className="actions">
                <button className="btn" type="button" onClick={() => rxPrint(rx)}>طباعة</button>
                {rx.status === 'active' && <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => cancel(rx)}>إلغاء</button>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const VITALS: Array<[keyof VitalValues, string, string, Record<string, number>]> = [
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
const SOURCE: Record<string, string> = { clinic: 'العيادة', nursing: 'التمريض', er: 'الطوارئ' };

function ageText(dob?: string) {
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
function vitalsLine(v?: VitalValues) {
  if (!v) return '';
  const [bp, hr, t, o2, wt] = lang() === 'en' ? ['BP', 'Pulse', 'Temp', 'SpO₂', 'Weight'] : ['ضغط', 'نبض', 'حرارة', 'أكسجين', 'وزن'];
  return [v.bpSys && v.bpDia ? `${bp} ${v.bpSys}/${v.bpDia}` : '', v.pulse ? `${hr} ${v.pulse}` : '', v.temp ? `${t} ${v.temp}°` : '', v.spo2 ? `${o2} ${v.spo2}%` : '', v.weightKg ? `${wt} ${v.weightKg}` : '']
    .filter(Boolean).join(' · ');
}
/** Out-of-range readings get the warning colour (adult reference values). */
function abnormal(k: keyof VitalValues, n: number) {
  const r: Partial<Record<keyof VitalValues, [number, number]>> = { bpSys: [90, 140], bpDia: [60, 90], pulse: [55, 105], temp: [36, 37.8], rr: [10, 24], spo2: [94, 100], glucose: [70, 200] };
  const x = r[k];
  return x ? n < x[0] || n > x[1] : false;
}

function Chips({ label, items, tone }: { label: string; items?: string[]; tone: 'danger' | 'warning' | 'neutral' }) {
  if (!items?.length) return null;
  return (
    <div className={`chip-row tone-${tone}`}>
      <span className="chip-label">{label}</span>
      {items.map((x) => <span className="chip" key={x}><bdi>{x}</bdi></span>)}
    </div>
  );
}

/** Small line of one measurement over time, oldest to newest. Real readings only. */
function Trend({ rows, k }: { rows: VitalRow[]; k: keyof VitalValues }) {
  const pts = rows.filter((r) => typeof r.values[k] === 'number').slice(0, 12).reverse().map((r) => r.values[k] as number);
  if (pts.length < 2) return null;
  const min = Math.min(...pts), max = Math.max(...pts), span = max - min || 1;
  const w = 96, h = 26;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${((i / (pts.length - 1)) * w).toFixed(1)},${(h - 3 - ((p - min) / span) * (h - 6)).toFixed(1)}`).join(' ');
  return <svg className="trend" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function VitalsPane({ visitId, rows, onSaved, canWrite }: { visitId: number; rows: VitalRow[] | undefined; onSaved(): Promise<unknown>; canWrite: boolean }) {
  const { busy, run } = useAction();
  const [formKey, setFormKey] = useState(0);
  const f = fmt();
  const save = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const data = Object.fromEntries([...new FormData(ev.currentTarget).entries()].filter(([, v]) => String(v).trim() !== ''));
    void run(async () => {
      await api(`/visits/${visitId}/vitals`, data);
      toast.success('تم حفظ العلامات الحيوية');
      setFormKey((k) => k + 1);
      await onSaved();
    });
  };
  const latest = rows?.[0];
  return (
    <section className="panel enc-pane">
      <div className="panel-title"><span>العلامات الحيوية</span>{latest && <span className="muted">{`آخر قياس ${f.relative(latest.at)} · ${SOURCE[latest.source] || latest.source}`}</span>}</div>
      <form onSubmit={save} key={formKey} className="vitals-form">
        {VITALS.map(([k, label, unit, attrs]) => (
          <div className="field" key={k}>
            <label htmlFor={`vt-${k}`}>{label}{unit && <span className="unit"> {unit}</span>}</label>
            <input id={`vt-${k}`} name={k} type="number" inputMode="decimal" step={attrs.step ?? 1} min={attrs.min} max={attrs.max} />
          </div>
        ))}
        <div className="field wide"><label htmlFor="vt-note">ملاحظة</label><input id="vt-note" name="note" maxLength={500} /></div>
        <div className="actions wide"><button className="btn btn-primary" type="submit" disabled={busy || !canWrite}>حفظ القياس</button></div>
      </form>
      {!rows ? <div className="muted">جارٍ التحميل…</div> : !rows.length ? <p className="muted">لا توجد قياسات سابقة لهذا المريض.</p> : (
        <div className="vitals-history">
          <div className="trend-row">
            {(['bpSys', 'pulse', 'temp', 'spo2', 'weightKg'] as const).map((k) => {
              const last = rows.find((r) => typeof r.values[k] === 'number');
              if (!last) return null;
              const label = VITALS.find((v) => v[0] === k)?.[1] || k;
              const value = k === 'bpSys' ? `${last.values.bpSys}/${last.values.bpDia}` : String(last.values[k]);
              return (
                <div className={`trend-card${abnormal(k, last.values[k] as number) ? ' warn' : ''}`} key={k}>
                  <div className="trend-label">{k === 'bpSys' ? 'الضغط' : label}</div>
                  <div className="trend-value">{value}</div>
                  <Trend rows={rows} k={k} />
                </div>
              );
            })}
          </div>
          <div className="scroll-wrap">
            <table className="vitals-table">
              <thead><tr><th>الوقت</th><th>المصدر</th><th>الضغط</th><th>النبض</th><th>الحرارة</th><th>التنفس</th><th>الأكسجين</th><th>الوزن</th><th>السكر</th></tr></thead>
              <tbody>{rows.slice(0, 20).map((r) => {
                const cell = (k: keyof VitalValues) => (typeof r.values[k] === 'number' ? <td className={abnormal(k, r.values[k] as number) ? 'warn' : ''}>{r.values[k]}</td> : <td className="muted">—</td>);
                return (
                  <tr key={r.id}>
                    <td>{f.dateTime(r.at)}</td><td>{SOURCE[r.source] || r.source}</td>
                    <td className={r.values.bpSys && abnormal('bpSys', r.values.bpSys) ? 'warn' : ''}>{r.values.bpSys ? `${r.values.bpSys}/${r.values.bpDia}` : '—'}</td>
                    {cell('pulse')}{cell('temp')}{cell('rr')}{cell('spo2')}{cell('weightKg')}{cell('glucose')}
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

/** Diagnosis picker: search the common ICD-10 list or type anything, Enter adds it. */
function DiagnosisInput({ value, onChange }: { value: string[]; onChange(v: string[]): void }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const isEn = lang() === 'en';
  const hits = q.trim().length >= 1 ? searchIcd(q) : [];
  const add = (text: string) => {
    const t = text.trim();
    if (t && !value.includes(t)) onChange([...value, t]);
    setQ(''); setActive(0);
  };
  return (
    <div className="dx">
      <div className="dx-chips">
        {value.map((d) => (
          <span className="chip" key={d}><bdi>{d}</bdi>
            <button type="button" className="chip-x" aria-label={`حذف ${d}`} onClick={() => onChange(value.filter((x) => x !== d))}>×</button>
          </span>
        ))}
      </div>
      <input id="d-dx" role="combobox" aria-expanded={hits.length > 0} aria-controls="dx-list" aria-autocomplete="list" autoComplete="off"
        placeholder="اكتب الكود أو اسم التشخيص، مثل: J02 أو التهاب" value={q}
        onChange={(e) => { setQ(e.target.value); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter') { e.preventDefault(); add(hits[active] ? icdLabel(hits[active], isEn) : q); }
          else if (e.key === 'Backspace' && !q && value.length) onChange(value.slice(0, -1));
        }} />
      {!!hits.length && (
        <ul className="dx-list" id="dx-list" role="listbox">
          {hits.map((h, i) => (
            <li key={h[0]} role="option" aria-selected={i === active} className={i === active ? 'active' : ''} onMouseDown={(e) => { e.preventDefault(); add(icdLabel(h, isEn)); }}>
              <bdi className="code" translate="no">{h[0]}</bdi><span>{isEn ? h[2] : h[1]}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Tab = 'note' | 'vitals' | 'orders' | 'rx' | 'history';

function EncounterView({ visitId, onClosed, onVisits }: { visitId: number; onClosed(): void; onVisits(): Promise<unknown> }) {
  const canWrite = hasRole('doctor', 'general_manager');
  const canPrescribe = hasRole('doctor', 'medical_director');
  const lead = hasRole('medical_director');
  const myId = Number(user()?.id);
  const enc = useLoad(() => api<Encounter>(`/visits/${visitId}/encounter`), String(visitId));
  const pid = enc.data?.patient.id;
  const history = useLoad(async () => (pid ? api<Note[]>(`/patients/${pid}/notes?limit=20`) : null), `${visitId}-${pid}`);
  const profile = useLoad(async () => (pid ? api<Profile>(`/patients/${pid}`).catch(() => null) : null), `p-${pid}`);
  const vitals = useLoad(async () => (pid ? api<VitalRow[]>(`/patients/${pid}/vitals?limit=40`).catch(() => [] as VitalRow[]) : undefined), `v-${pid}`);
  const { busy, run } = useAction();
  const [noteKey, setNoteKey] = useState(0);
  const [orderKey, setOrderKey] = useState(0);
  const [tab, setTab] = useState<Tab>('note');
  const [dx, setDx] = useState<string[]>([]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const order: Tab[] = ['note', 'vitals', 'orders', 'rx', 'history'];
      const n = Number(ev.code.replace('Digit', ''));
      if (n >= 1 && n <= order.length) { ev.preventDefault(); setTab(order[n - 1]); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const e = enc.data;
  if (!e) return <section className="panel">{enc.error ? <p className="message error" role="alert">{enc.error.message}</p> : <div className="muted">جارٍ التحميل…</div>}</section>;
  const { visit, patient } = e;
  const p = profile.data;
  const latest = vitals.data?.[0];

  const saveNote = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    const v = (k: string) => String(fd.get(k) || '').trim();
    void run(async () => {
      if (!v('chiefComplaint') && !dx.length) throw new Error('أدخل الشكوى أو التشخيص على الأقل');
      await api('/emr/notes', { visitId: visit.id, chiefComplaint: v('chiefComplaint'), history: v('history'), examination: v('examination'), diagnosis: dx, plan: v('plan'), specialty: v('specialty') || visit.specialty || 'عام' });
      toast.success('تم حفظ ملاحظة الزيارة');
      setNoteKey((k) => k + 1); setDx([]);
      await Promise.all([enc.reload(), history.reload()]);
    });
  };
  const editNote = (n: Note) => void run(async () => {
    const done = await editRecord({
      title: 'تعديل الملاحظة الطبية', values: n,
      fields: [{ key: 'chiefComplaint', label: 'الشكوى', type: 'textarea' }, { key: 'history', label: 'التاريخ المرضي', type: 'textarea' }, { key: 'examination', label: 'الفحص', type: 'textarea' }, { key: 'diagnosis', label: 'التشخيص (افصل بفاصلة)', type: 'tags', wide: true }, { key: 'plan', label: 'الخطة', type: 'textarea' }],
      save: (pl) => patch(`/emr/notes/${n.id}`, pl)
    });
    if (done) await enc.reload();
  });
  const createOrder = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    void run(async () => {
      const names = split(String(fd.get('items') || ''));
      if (!names.length) throw new Error('أدخل فحصاً واحداً على الأقل');
      await api('/emr/orders', { visitId: visit.id, orderType: fd.get('type'), items: names.map((name) => ({ name })), priority: fd.get('priority'), notes: String(fd.get('notes') || '').trim() });
      toast.success('تم إرسال الطلب');
      setOrderKey((k) => k + 1);
      await enc.reload();
    });
  };
  const advance = (o: Order, next: string) => void run(async () => { await api(`/orders/${o.id}/status`, { status: next }); toast.success('تم تحديث حالة الطلب'); await enc.reload(); });
  const cancelOrder = (o: Order) => void run(async () => {
    const v = await ask({ title: 'إلغاء الطلب', saveLabel: 'إلغاء الطلب', fields: [reasonField('سبب الإلغاء')] });
    if (!v) return;
    await api(`/orders/${o.id}/status`, { status: 'cancelled', note: v.reason.trim() });
    toast.success('تم إلغاء الطلب');
    await enc.reload();
  });
  const complete = () => void run(async () => { await api(`/visits/${visit.id}/complete`, {}); toast.success('تم إنهاء الزيارة'); onClosed(); await onVisits(); });
  const openOrders = e.orders.filter((o) => o.status !== 'completed' && o.status !== 'cancelled').length;
  const tabs: Array<[Tab, string]> = [
    ['note', e.notes.length ? `الكشف (${e.notes.length})` : 'الكشف'],
    ['vitals', 'العلامات الحيوية'],
    ['orders', openOrders ? `الطلبات (${openOrders})` : 'الطلبات'],
    ...(canPrescribe ? [['rx', 'الروشتة'] as [Tab, string]] : []),
    ['history', history.data?.length ? `السابق (${history.data.length})` : 'السابق']
  ];

  let pane: ReactNode;
  if (tab === 'note') pane = (
    <section className="panel enc-pane">
      <form onSubmit={saveNote} key={noteKey} className="note-form">
        <div className="field"><label htmlFor="d-cc">الشكوى الرئيسية</label><textarea id="d-cc" name="chiefComplaint" rows={2} autoFocus /></div>
        <div className="row2">
          <div className="field"><label htmlFor="d-hx">التاريخ المرضي</label><textarea id="d-hx" name="history" rows={3} /></div>
          <div className="field"><label htmlFor="d-ex">الفحص الإكلينيكي</label><textarea id="d-ex" name="examination" rows={3} /></div>
        </div>
        <div className="field"><label htmlFor="d-dx">التشخيص (ICD-10)</label><DiagnosisInput value={dx} onChange={setDx} /></div>
        <div className="row2">
          <div className="field"><label htmlFor="d-plan">الخطة العلاجية</label><textarea id="d-plan" name="plan" rows={2} /></div>
          <div className="field"><label htmlFor="d-sp">التخصص</label><input id="d-sp" name="specialty" defaultValue={visit.specialty || 'عام'} /></div>
        </div>
        <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy || !canWrite}>حفظ الكشف</button></div>
      </form>
      {!!e.notes.length && <div className="panel-title sub">ملاحظات هذه الزيارة</div>}
      <div className="visit-notes">
        {e.notes.map((n) => (
          <article className="note" key={n.id}>
            <div className="head">
              <span>{`${n.doctorName || 'طبيب'} · ${dt(n.createdAt)}`}</span>
              {(!n.doctorId || Number(n.doctorId) === myId || lead) && <button className="btn btn-sm" type="button" onClick={() => editNote(n)}>تعديل</button>}
            </div>
            {n.chiefComplaint && <p><strong>الشكوى: </strong>{n.chiefComplaint}</p>}
            {n.examination && <p><strong>الفحص: </strong>{n.examination}</p>}
            {!!n.diagnosis?.length && <div className="dx-chips">{n.diagnosis.map((d) => <span className="chip" key={d}><bdi translate="no">{d}</bdi></span>)}</div>}
            {n.plan && <p><strong>الخطة: </strong>{n.plan}</p>}
          </article>
        ))}
      </div>
    </section>
  );
  else if (tab === 'vitals') pane = <VitalsPane visitId={visit.id} rows={vitals.data} onSaved={vitals.reload} canWrite={canWrite || hasRole('nurse')} />;
  else if (tab === 'orders') pane = (
    <section className="panel enc-pane">
      <div className="panel-title"><span>طلبات المعمل والأشعة والإجراءات</span>
        <ExportButtons title="طلبات المعمل والأشعة والإجراءات" subtitle={`${patient.fullName} · ${patient.mrn} · ${visit.visitNumber}`} rows={e.orders} columns={[
          { label: 'النوع', tr: true, value: (o) => (o.orderType === 'lab' ? 'معمل' : o.orderType === 'radiology' ? 'أشعة' : 'إجراء') },
          { label: 'الفحوصات', value: (o) => (o.items || []).map((i) => i.name || i.description).filter(Boolean).join('، ') },
          { label: 'الأولوية', tr: true, value: (o) => (o.priority === 'stat' ? 'فورية' : o.priority === 'urgent' ? 'عاجلة' : 'عادية') },
          { label: 'الطبيب', value: (o) => o.orderedByName }, { label: 'الحالة', tr: true, value: (o) => STATUS[o.status] || o.status }
        ]} /></div>
      <form onSubmit={createOrder} key={orderKey}>
        <div className="row3">
          <div className="field"><label htmlFor="o-type">نوع الطلب</label><select id="o-type" name="type" data-no-search><option value="lab">معمل</option><option value="radiology">أشعة</option><option value="procedure">إجراء</option></select></div>
          <div className="field"><label htmlFor="o-pri">الأولوية</label><select id="o-pri" name="priority" data-no-search><option value="normal">عادية</option><option value="urgent">عاجلة</option><option value="stat">فورية</option></select></div>
          <div className="field"><label htmlFor="o-notes">ملاحظات</label><input id="o-notes" name="notes" /></div>
        </div>
        <div className="field"><label htmlFor="o-items">الفحوصات (افصل بفاصلة)</label><input id="o-items" name="items" placeholder="CBC، CRP، سكر صائم" /></div>
        <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy || !canWrite}>إرسال الطلب</button></div>
      </form>
      <div className="order-list">
        {!e.orders.length ? <p className="muted">لا توجد طلبات لهذه الزيارة.</p> : e.orders.map((o) => {
          const next = NEXT[o.status];
          return (
            <div className="order" key={o.id}>
              <div>
                <div className="items">{`${o.orderType === 'lab' ? 'معمل' : o.orderType === 'radiology' ? 'أشعة' : 'إجراء'} — `}<bdi translate="no">{(o.items || []).map((i) => i.name || i.description || '').filter(Boolean).join('، ')}</bdi></div>
                <div className="muted">{`${o.priority === 'stat' ? 'فورية' : o.priority === 'urgent' ? 'عاجلة' : 'عادية'} · ${o.orderedByName || ''}`}</div>
              </div>
              <div className="order-actions">
                <span className={`status status-${o.status}`}>{STATUS[o.status] || o.status}</span>
                {next && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => advance(o, next)}>{STATUS[next]}</button>}
                {o.status !== 'completed' && o.status !== 'cancelled' && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => cancelOrder(o)}>إلغاء</button>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
  else if (tab === 'rx') pane = <Prescription enc={e} />;
  else pane = (
    <section className="panel enc-pane">
      <div className="panel-title"><span>الزيارات والتشخيصات السابقة</span></div>
      {!history.data ? <div className="muted">جارٍ التحميل…</div> : !history.data.length ? <p className="muted">لا يوجد تاريخ سابق لهذا المريض.</p> : (
        <ol className="timeline">
          {history.data.map((n) => (
            <li key={n.id}>
              <div className="when">{new Date(n.createdAt).toLocaleDateString(lang() === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn', { day: 'numeric', month: 'short', year: 'numeric' })}</div>
              <div className="what">
                <div className="who">{[n.specialty, n.doctorName].filter(Boolean).join(' · ')}</div>
                {n.chiefComplaint && <p>{n.chiefComplaint}</p>}
                {!!n.diagnosis?.length && <div className="dx-chips">{n.diagnosis.map((d) => <span className="chip" key={d}><bdi translate="no">{d}</bdi></span>)}</div>}
                {n.plan && <p className="muted">{n.plan}</p>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );

  return (
    <div className="encounter">
      <section className="panel enc-banner">
        <div className="enc-who">
          <span className="enc-avatar" aria-hidden="true">{patient.fullName.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('')}</span>
          <div>
            <h2>{patient.fullName}</h2>
            <div className="muted">
              {[ageText(p?.dateOfBirth), patient.gender === 'male' ? 'ذكر' : patient.gender === 'female' ? 'أنثى' : '', patient.bloodType ? `فصيلة ${patient.bloodType}` : ''].filter(Boolean).join(' · ')}
              {' · '}<bdi>{patient.mrn}</bdi>{' · '}<bdi>{visit.visitNumber}</bdi>
            </div>
          </div>
          <div className="enc-actions">
            <a className="btn" href={`../patient-file/?id=${patient.id}`}>ملف المريض</a>
            <button className="btn" type="button" onClick={() => print('printEncounter', e)}>طباعة الملخص</button>
            <button className="btn btn-primary" type="button" disabled={busy} onClick={complete}>إنهاء الزيارة</button>
          </div>
        </div>
        <div className="enc-facts">
          <Chips label="حساسية" items={patient.allergies} tone="danger" />
          <Chips label="أمراض مزمنة" items={p?.chronicConditions} tone="warning" />
          <Chips label="أدوية حالية" items={p?.currentMedications} tone="neutral" />
          {latest && <div className="chip-row tone-neutral"><span className="chip-label">آخر قياس</span><span className="vitals-line">{vitalsLine(latest.values)}</span></div>}
          {!patient.allergies?.length && <div className="chip-row tone-neutral"><span className="chip-label">حساسية</span><span className="muted">لا حساسية مسجلة</span></div>}
        </div>
      </section>
      <div className="enc-tabs">
        <Segmented label="أقسام الكشف" value={tab} options={tabs} onChange={setTab} />
        <span className="muted kbd-hint">Alt+1…5</span>
      </div>
      {pane}
    </div>
  );
}

function Idle({ next, waiting, onOpen, onCall, busy }: { next?: Visit; waiting: number; onOpen(id: number): void; onCall(): void; busy: boolean }) {
  return (
    <section className="panel idle">
      {next ? (
        <>
          <div className="muted">المريض التالي</div>
          <div className="idle-next">
            {next.queueNumber != null && <span className="qnum" aria-label={`دور ${next.queueNumber}`}>{next.queueNumber}</span>}
            <div>
              <h2>{next.patientName || `مريض #${next.patientId}`}</h2>
              <div className="muted">{next.specialty || 'عام'}{next.doctorName && <> · <bdi>{next.doctorName}</bdi></>} · {lang() === 'en' ? `${fmt().ago(next.openedAt)} ago` : `منذ ${fmt().ago(next.openedAt)}`}</div>
            </div>
          </div>
          <div className="actions">
            <button className="btn btn-primary" type="button" onClick={() => onOpen(next.id)}>بدء الكشف</button>
            <button className="btn" type="button" disabled={busy} onClick={onCall}>نداء التالي على الشاشة</button>
          </div>
          <p className="muted">{lang() === 'en' ? `${waiting} waiting. Use the arrow keys to move through the list and Enter to open.` : `${waiting} في الانتظار. الأسهم للتنقل في القائمة وEnter للفتح.`}</p>
        </>
      ) : (
        <>
          <h2>لا يوجد مرضى في انتظارك</h2>
          <p className="muted">يظهر المريض هنا بعد تحصيل فاتورة الكشف في الخزنة.</p>
        </>
      )}
    </section>
  );
}

export function Screen() {
  const isDoctor = hasRole('doctor');
  const [scope, setScope] = useState<'mine' | 'all'>(isDoctor ? 'mine' : 'all');
  const visits = useLoad(() => api<Visit[]>(`/visits/open?limit=100${scope === 'mine' ? '&mine=1' : ''}`), scope);
  const critical = useLoad(() => api<Array<{ patientName: string; mrn?: string; items: Array<{ name: string; value: string; unit?: string }> }>>('/lab/critical/pending').catch(() => []));
  useLive('queue', () => void visits.reload());
  useLive('lab', () => void critical.reload());
  useEffect(() => { const id = setInterval(() => { if (!document.hidden) void critical.reload(); }, 30000); return () => clearInterval(id); }, [critical.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, run } = useAction();
  const [current, setCurrent] = useState<number | null>(null);
  const [filter, setFilter] = useState('');
  const [specialtyPick, setSpecialty] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const rank = (v: Visit) => (v.queueStatus === 'called' ? 0 : v.queueStatus === 'waiting' ? 1 : 2);
  const term = filter.trim().toLowerCase();
  const list = (visits.data || []).filter((v) => !term || String(v.patientName || '').toLowerCase().includes(term) || String(v.visitNumber || '').toLowerCase().includes(term))
    .sort((a, b) => rank(a) - rank(b) || (a.queueNumber || 0) - (b.queueNumber || 0));
  const waiting = list.filter((v) => v.queueStatus === 'waiting' || v.queueStatus === 'called').length;
  useListNav(listRef, `${list.length}-${current}`);
  const specialties = [...new Set([...SPECIALTIES, ...(visits.data || []).map((v) => v.specialty).filter((x): x is string => !!x)])];
  // the doctor's own specialty is the default for "call next" until another is picked
  const specialty = specialtyPick ?? ((scope === 'mine' && visits.data?.find((v) => v.specialty)?.specialty) || 'عام');

  const callNext = () => void run(async () => {
    const v = await api<Visit>('/visits/queue/call-next', { specialty });
    toast.info(`نداء: ${v.patientName || v.visitNumber || ''} · دور ${v.queueNumber || ''}`);
    await visits.reload();
    if (v.id) setCurrent(v.id);
  });

  return (
    <>
      {!!critical.data?.length && (
        <section className="panel critical" role="alert">
          <strong>نتائج معمل حرجة</strong>
          {critical.data.map((c, i) => <div key={i}>{`${c.patientName} · ${c.mrn || ''} — ${c.items.map((x) => `${x.name} ${x.value} ${x.unit || ''}`).join('، ')}`}</div>)}
        </section>
      )}
      {visits.error && <p className="message error" role="alert">{visits.error.message}</p>}
      <div className="ld doctor-grid">
        <section className="panel queue">
          <div className="panel-title">
            <span>{`قائمة الانتظار${visits.data ? ` (${waiting})` : ''}`}</span>
            <span className="title-actions">
              <button className="btn btn-sm" type="button" aria-label="تحديث القائمة" onClick={() => void visits.reload()}>تحديث</button>
              <ExportButtons title="قائمة الانتظار" meta={filter.trim() ? [['بحث', filter]] : []} rows={list} columns={[
                { label: 'الدور', type: 'number', value: (v) => v.queueNumber }, { label: 'المريض', value: (v) => v.patientName || `#${v.patientId}` },
                { label: 'الرقم الطبي', value: (v) => v.patientMrn }, { label: 'الزيارة', value: (v) => v.visitNumber }, { label: 'التخصص', value: (v) => v.specialty || 'عام' },
                { label: 'الحالة', tr: true, value: (v) => (v.queueStatus === 'waiting' ? 'بانتظار' : v.queueStatus === 'called' ? 'تم النداء' : v.queueStatus || '') },
                { label: 'وقت الفتح', value: (v) => dt(v.openedAt) }
              ]} />
            </span>
          </div>
          {isDoctor && <Segmented label="عرض القائمة" value={scope} options={[['mine', 'مرضاي'], ['all', 'كل العيادات']]} onChange={(v) => { setScope(v); setCurrent(null); }} />}
          <div className="queue-tools">
            <input id="d-filter" aria-label="بحث بالاسم أو رقم الزيارة" placeholder="بحث بالاسم أو رقم الزيارة" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <div className="call">
              <select id="d-callsp" aria-label="تخصص النداء" value={specialty} onChange={(e) => setSpecialty(e.target.value)} data-no-search>{specialties.map((s) => <option key={s}>{s}</option>)}</select>
              <button className="btn btn-primary" type="button" disabled={busy} onClick={callNext}>نداء التالي</button>
            </div>
          </div>
          <div ref={listRef} className="queue-list">
            {!visits.data ? <div className="muted">جارٍ التحميل…</div> : !list.length ? <p className="muted">{scope === 'mine' ? 'لا يوجد مرضى محجوزون باسمك الآن.' : 'لا توجد زيارات مفتوحة.'}</p> : list.map((v) => {
              const q = v.queueStatus === 'waiting' ? 'بانتظار' : v.queueStatus === 'called' ? 'تم النداء' : v.queueStatus === 'in_service' ? 'في الكشف' : (v.queueStatus || '');
              return (
                <div key={v.id} className={`visit-row ld-row${current === v.id ? ' active' : ''}`} onClick={() => setCurrent(v.id)} aria-current={current === v.id ? 'true' : undefined}>
                  <span className={`qnum${v.queueStatus === 'called' ? ' called' : ''}`}>{v.queueNumber ?? '–'}</span>
                  <div className="who">
                    <div className="name">{v.patientName || `مريض #${v.patientId}`}</div>
                    <div className="meta">{`${v.specialty || 'عام'} · ${q}`}{v.patientMrn && <> · <bdi>{v.patientMrn}</bdi></>}</div>
                  </div>
                  <span className="wait">{fmt().ago(v.openedAt)}</span>
                </div>
              );
            })}
          </div>
        </section>
        {current ? <EncounterView key={current} visitId={current} onClosed={() => setCurrent(null)} onVisits={visits.reload} />
          : <Idle next={list.find((v) => v.queueStatus === 'called') || list.find((v) => v.queueStatus === 'waiting')} waiting={waiting} onOpen={setCurrent} onCall={callNext} busy={busy} />}
      </div>
    </>
  );
}
