import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { can, api, editPatient, fmt, lang, print } from '../../lib/legacy';
import { SOURCE, Trend, abnormal, type VitalRow, type VitalValues } from '../../lib/vitals';
import { ExportButtons } from '../../components/ExportButtons';
import { PatientMessagesCard } from '../../components/PatientMessages';

type Patient = { id: number; fullName: string; mrn: string; phone?: string; dateOfBirth?: string; gender?: string; bloodType?: string; address?: string; createdAt?: string; allergies?: string[]; age?: { label: string };
  chronicConditions?: string[]; currentMedications?: string[]; emergencyContact?: { name?: string; phone?: string; relation?: string } | null };
type Event = { id: number; type: string; at: string; title: string; detail?: string; by?: string; amount?: number | null; critical?: boolean };
type Timeline = {
  patient: Patient; clinical?: boolean; financial?: boolean; events?: Event[]; upcoming?: Array<{ at: string; specialty?: string; doctor?: string }>;
  summary?: { visits?: number; invoices?: number | null; labs?: number; radiology?: number };
  header?: {
    criticalResults?: number; outstanding?: number | null; lastVisitAt?: string; diagnoses?: string[];
    admission?: { ward?: string; bed?: string }; nextAppointment?: { at: string; specialty?: string };
    vitals?: { at: string; values: Record<string, string | number> };
  };
};
type Contract = { contract?: { companyName: string; coveragePercent: number } } | null;
type Hit = { id: number; fullName: string; mrn: string; phone?: string; dateOfBirth?: string };
type Record_ = { id: number; data: Timeline; contract: Contract };
type Drawer = { title: string; body: ReactNode; onPrint?: () => void };
type LabResult = { id: number; verifiedByName?: string; tests?: Array<{ name?: string; code?: string; value?: string | number; unit?: string; flag?: string; referenceRange?: string }> };
type Invoice = { createdAt?: string; total: string; paidAmount?: string; companyShare?: string; patientShare?: string | null; items?: Array<{ serviceName?: string; description?: string; name?: string; quantity?: number; lineTotal?: string; total?: string; unitPrice?: string }> };

const PATHS: Record<string, string> = {
  visit: '<path d="M4 21v-2a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2"/><circle cx="12" cy="7" r="4"/>',
  note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  lab: '<path d="M9 3h6M10 3v6L4.5 18.5A2 2 0 0 0 6.2 21h11.6a2 2 0 0 0 1.7-2.5L14 9V3"/><path d="M7 15h10"/>',
  radiology: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="12" cy="12" r="4"/>',
  invoice: '<path d="M6 2h12v20l-3-2-3 2-3-2-3 2z"/><path d="M9 7h6M9 11h6M9 15h4"/>',
  pharmacy: '<rect x="3" y="9" width="18" height="6" rx="3" transform="rotate(-45 12 12)"/><path d="m8.5 8.5 7 7"/>',
  admission: '<path d="M3 18V6M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5"/><circle cx="7" cy="11" r="2"/>',
  appointment: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  attachment: '<path d="m21 12-8.5 8.5a5 5 0 0 1-7-7L14 5a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 8"/>',
  nursing: '<path d="M22 12h-4l-3 8L9 4l-3 8H2"/>',
  alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
  bed: '<path d="M3 18V6M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  wallet: '<rect x="2" y="6" width="20" height="14" rx="2"/><path d="M16 13h2M2 10h20"/>'
};
const Icon = ({ k }: { k: string }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: PATHS[k] || PATHS.note }} />;
const GROUPS: Record<string, string[]> = { clinical: ['visit', 'note', 'admission', 'appointment', 'nursing', 'attachment'], results: ['lab', 'radiology'], money: ['invoice', 'pharmacy'] };
const GENDER: Record<string, string> = { male: 'ذكر', female: 'أنثى' };
const FREE_TEXT = ['note', 'radiology', 'nursing', 'attachment'];
const CLICKABLE = ['invoice', 'lab', 'radiology', 'note'];
type Filter = 'all' | 'clinical' | 'results' | 'money';

type Recent = { id: number; fullName: string; mrn: string };
type OpenVisit = { id: number; patientId: number; patientName?: string; patientMrn?: string; specialty?: string; queueNumber?: number; openedAt: string };
const RECENT_KEY = 'pf.recent';
function readRecent(): Recent[] {
  try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(v) ? v.slice(0, 8) : []; } catch { return []; }
}
function rememberRecent(p: Recent) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([p, ...readRecent().filter((x) => x.id !== p.id)].slice(0, 8))); } catch { /* storage full or blocked */ }
}

/** Before a search: files opened on this device, and patients in the clinics now. */
function StartLists({ onOpen }: { onOpen(id: number): void }) {
  const [recent, setRecent] = useState<Recent[]>(readRecent);
  const [open, setOpen] = useState<OpenVisit[] | null>(null);
  useEffect(() => { api<OpenVisit[]>('/visits/open').then((v) => setOpen(v.filter((x, i) => v.findIndex((y) => y.patientId === x.patientId) === i).slice(0, 8))).catch(() => setOpen([])); }, []);
  const f = fmt();
  const clear = () => { try { localStorage.removeItem(RECENT_KEY); } catch { /* ignore */ } setRecent([]); };
  return (
    <div className="start-lists">
      <section>
        <div className="section-head"><h2>فتحتها مؤخراً</h2>{!!recent.length && <button className="btn btn-ghost btn-sm" type="button" onClick={clear}>مسح</button>}</div>
        {recent.length ? (
          <ul className="people">{recent.map((p) => (
            <li key={p.id} className="person" onClick={() => onOpen(p.id)}>
              <span className="avatar sm" aria-hidden="true">{f.initials(p.fullName)}</span>
              <div><button type="button" className="link-btn person-name" onClick={(e) => { e.stopPropagation(); onOpen(p.id); }}>{p.fullName}</button><div className="person-meta"><bdi>{p.mrn}</bdi></div></div>
            </li>
          ))}</ul>
        ) : <p className="muted">الملفات التي تفتحها من هذا الجهاز تظهر هنا.</p>}
      </section>
      <section>
        <div className="section-head"><h2>في العيادات الآن</h2></div>
        {open === null ? <p className="muted">جارٍ التحميل…</p> : open.length ? (
          <ul className="people">{open.map((v) => (
            <li key={v.id} className="person" onClick={() => onOpen(v.patientId)}>
              <span className="avatar sm" aria-hidden="true">{v.queueNumber ?? f.initials(v.patientName || '')}</span>
              <div><button type="button" className="link-btn person-name" onClick={(e) => { e.stopPropagation(); onOpen(v.patientId); }}>{v.patientName || `#${v.patientId}`}</button><div className="person-meta">{v.specialty}{v.patientMrn && <> · <bdi>{v.patientMrn}</bdi></>}</div></div>
              <span className="person-meta">{f.ago(v.openedAt)}</span>
            </li>
          ))}</ul>
        ) : <p className="muted">لا توجد زيارات مفتوحة الآن.</p>}
      </section>
    </div>
  );
}

function Finder({ onOpen }: { onOpen(id: number): void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [active, setActive] = useState(-1);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const term = q.trim();
    const n = ++seq.current;
    const timer = setTimeout(() => {
      if (term.length < 2) { setHits(null); setActive(-1); return; }
      api<Hit[]>(`/patients?q=${encodeURIComponent(term)}&limit=20`)
        .then((list) => { if (n === seq.current) { setHits(list); setActive(-1); setError(''); } })
        .catch((e: Error) => setError(e.message));
    }, 220);
    return () => clearTimeout(timer);
  }, [q]);
  useEffect(() => { listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const n = hits?.length || 0;
    if (e.key === 'ArrowDown' && n) { e.preventDefault(); setActive((a) => (a + 1) % n); }
    else if (e.key === 'ArrowUp' && n) { e.preventDefault(); setActive((a) => (a - 1 + n) % n); }
    else if (e.key === 'Enter') { e.preventDefault(); const pick = hits?.[active >= 0 ? active : 0]; if (pick) onOpen(pick.id); }
  };
  return (
    <section className="panel finder">
      <h1>ملف المريض</h1>
      {error && <p className="message error" role="alert">{error}</p>}
      <div className="big-search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <input id="pf-q" type="search" autoComplete="off" autoFocus aria-label="بحث عن مريض" placeholder="اسم المريض أو الهاتف أو الرقم الطبي" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} />
      </div>
      <p className="muted hint">اكتب حرفين على الأقل. الأسهم للتنقل و Enter للفتح. <span className="kbd">/</span> للبحث من أي مكان.</p>
      <ul ref={listRef} className="people results" role="listbox" aria-label="نتائج البحث">
        {hits && !hits.length && <li className="muted empty">لا يوجد مريض بهذا البحث. سجّله من الاستقبال.</li>}
        {hits?.map((p, i) => (
          <li key={p.id} className="person" role="option" tabIndex={-1} aria-selected={i === active} onClick={() => onOpen(p.id)}>
            <span className="avatar sm" aria-hidden="true">{fmt().initials(p.fullName)}</span>
            <div><div className="person-name">{p.fullName}</div><div className="person-meta"><bdi>{p.mrn}</bdi>{p.phone && <> · <bdi>{p.phone}</bdi></>}</div></div>
            <span className="person-meta">{p.dateOfBirth ? fmt().date(p.dateOfBirth) : ''}</span>
          </li>
        ))}
      </ul>
      {!hits && <StartLists onOpen={onOpen} />}
    </section>
  );
}

function ResultsTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <table className="results-table">
      <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={j ? 'num' : undefined}>{c}</td>)}</tr>)}</tbody>
    </table>
  );
}

function Header({ rec, onBack, onEdited, onError }: { rec: Record_; onBack(): void; onEdited(): void; onError(m: string): void }) {
  const f = fmt();
  const { data, contract } = rec;
  const p = data.patient;
  const h = data.header || {};
  const s = data.summary || {};
  const money = data.financial !== false;
  const outstanding = money ? Number(h.outstanding || 0) : 0;
  const facts: Array<[string, string, string, string?]> = [
    ['آخر زيارة', h.lastVisitAt ? f.relative(h.lastVisitAt) : 'لا زيارات', h.lastVisitAt ? f.date(h.lastVisitAt) : ''],
    ['الموعد القادم', h.nextAppointment ? f.date(h.nextAppointment.at, { weekday: 'short' }) : 'لا يوجد', h.nextAppointment ? `${f.time(h.nextAppointment.at)} · ${h.nextAppointment.specialty || ''}` : ''],
    ...(money ? [['المستحق على المريض', f.money(outstanding), outstanding > 0 ? 'فواتير غير مسددة' : 'لا مديونية', outstanding > 0 ? 'danger' : ''] as [string, string, string, string?]] : []),
    ['الزيارات', f.num(s.visits || 0), money ? `${s.invoices || 0} فاتورة` : '']
  ];
  if (data.clinical) facts.push(['التحاليل والأشعة', f.num((s.labs || 0) + (s.radiology || 0)), `${s.labs || 0} تحليل · ${s.radiology || 0} أشعة`]);
  const run = (fn: () => unknown) => { try { const r = fn(); if (r instanceof Promise) r.catch((e: Error) => onError(e.message)); } catch (e) { onError((e as Error).message); } };
  return (
    <>
      <button className="btn btn-ghost back" type="button" onClick={onBack}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
        بحث عن مريض آخر
      </button>
      <section className="panel">
        <div className="record-head">
          <div className="avatar" aria-hidden="true">{f.initials(p.fullName)}</div>
          <div>
            <h1 className="record-name">{p.fullName || '—'}</h1>
            <div className="record-sub">
              <span>رقم طبي <bdi>{p.mrn}</bdi></span>
              {p.age && <span>{p.age.label}</span>}
              {p.gender && <span>{GENDER[p.gender] || p.gender}</span>}
              {p.phone && <span><bdi>{p.phone}</bdi></span>}
              {p.bloodType && <span>{`فصيلة ${p.bloodType}`}</span>}
            </div>
          </div>
          <div className="record-actions">
            <a className="btn btn-primary" href={`../reception/?patientId=${rec.id}`}>زيارة جديدة</a>
            <a className="btn" href={`../reception/?patientId=${rec.id}#book`}>حجز موعد</a>
            {can('patient:update') && <button className="btn" type="button" onClick={() => run(() => editPatient(rec.id, onEdited))}>تعديل البيانات</button>}
            <button className="btn" type="button" onClick={() => run(async () => print('printPatientCard', await api(`/patients/${rec.id}/card`)))}>طباعة البطاقة</button>
            <button className="btn" type="button" onClick={() => run(() => print('printPatientFile', data))}>طباعة الملف</button>
          </div>
        </div>
        <div className="flags">
          {p.allergies?.length ? p.allergies.map((a) => <span key={a} className="flag danger"><Icon k="alert" />{`حساسية: ${a}`}</span>) : <span className="flag">لا حساسية مسجّلة</span>}
          {p.chronicConditions?.map((c) => <span key={c} className="flag warning"><Icon k="note" /><bdi>{c}</bdi></span>)}
          {!!h.criticalResults && <span className="flag danger"><Icon k="lab" />{`${h.criticalResults} نتيجة حرجة`}</span>}
          {h.admission && <span className="flag info"><Icon k="bed" />{`مقيم: ${h.admission.ward || ''}`}{h.admission.bed && <span>{` · سرير ${h.admission.bed}`}</span>}</span>}
          {contract?.contract && <span className="flag success"><Icon k="shield" /><bdi>{contract.contract.companyName}</bdi><span>{` · تغطية ${contract.contract.coveragePercent}%`}</span></span>}
          {outstanding > 0 && <span className="flag warning"><Icon k="wallet" />{`مستحق ${f.money(outstanding)}`}</span>}
        </div>
        <div className="facts">
          {facts.map(([label, value, note, cls]) => (
            <div className="fact" key={label}><div className="fact-label">{label}</div><div className={`fact-value ${cls || ''}`}>{value}</div>{note && <div className="fact-note">{note}</div>}</div>
          ))}
        </div>
      </section>
    </>
  );
}

const TREND_KEYS: Array<[keyof VitalValues, string]> = [['bpSys', 'الضغط'], ['pulse', 'النبض'], ['temp', 'الحرارة'], ['spo2', 'الأكسجين'], ['weightKg', 'الوزن'], ['glucose', 'السكر']];

/** Latest value and the trend of each measurement, from every source (clinic, nursing, ER). */
const LATEST_LABEL: Record<string, string> = { bp: 'الضغط', hr: 'النبض', pulse: 'النبض', temp: 'الحرارة', spo2: 'الأكسجين', rr: 'التنفس', weightKg: 'الوزن', glucose: 'السكر', bmi: 'BMI' };
/** Latest reading only, from the timeline header (used when the full history is outside this user's clinical scope). */
function latestOnly(v?: { values: Record<string, string | number> }) {
  if (!v) return [];
  const x = { ...v.values };
  if (x.bpSys && x.bpDia) { x.bp = `${x.bpSys}/${x.bpDia}`; delete x.bpSys; delete x.bpDia; }
  return Object.entries(x).filter(([k]) => LATEST_LABEL[k]).map(([k, val]) => [LATEST_LABEL[k], String(val)] as [string, string]);
}

function VitalsCard({ patientId, fallback }: { patientId: number; fallback?: { at: string; values: Record<string, string | number> } }) {
  const [rows, setRows] = useState<VitalRow[] | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { api<VitalRow[]>(`/patients/${patientId}/vitals?limit=40`).then(setRows).catch(() => setErr(true)); }, [patientId]);
  const f = fmt();
  const latest = rows?.[0];
  const shown = TREND_KEYS.filter(([k]) => rows?.some((r) => typeof r.values[k] === 'number'));
  return (
    <section className="panel">
      <div className="section-head"><h2>العلامات الحيوية</h2>
        {latest ? <span className="muted small">{`${f.relative(latest.at)} · ${SOURCE[latest.source] || latest.source}`}</span>
          : err && fallback && <span className="muted small">{f.relative(fallback.at)}</span>}
      </div>
      {err ? (latestOnly(fallback).length
        ? <div className="vitals">{latestOnly(fallback).map(([l, v]) => <div className="vital" key={l}><b>{v}</b><span>{l}</span></div>)}</div>
        : <span className="muted">لم تُسجّل علامات حيوية</span>) : !rows ? <span className="muted">جارٍ التحميل…</span> : !shown.length ? <span className="muted">لم تُسجّل علامات حيوية</span> : (
        <div className="vitals">
          {shown.map(([k, label]) => {
            const last = rows.find((r) => typeof r.values[k] === 'number')!;
            const v = last.values;
            const text = k === 'bpSys' && v.bpDia ? `${v.bpSys}/${v.bpDia}` : String(v[k]);
            const warn = abnormal(k, v[k] as number) || (k === 'bpSys' && !!v.bpDia && abnormal('bpDia', v.bpDia));
            return (
              <div className={`vital${warn ? ' warn' : ''}`} key={k}>
                <b>{text}</b><span>{label}</span>
                <Trend rows={rows} k={k} />
              </div>
            );
          })}
        </div>
      )}
      {!!rows?.length && <p className="muted small vitals-count">{lang() === 'en' ? `${rows.length} readings on file` : `${rows.length} قياس مسجّل`}</p>}
    </section>
  );
}

function Aside({ data }: { data: Timeline }) {
  const f = fmt();
  const h = data.header || {};
  const p = data.patient;
  const info: Array<[string, string]> = [
    ['تاريخ الميلاد', p.dateOfBirth ? f.date(p.dateOfBirth) : '—'], ['الهاتف', p.phone || '—'], ['العنوان', p.address || '—'],
    ['فصيلة الدم', p.bloodType || '—'], ['تاريخ التسجيل', p.createdAt ? f.date(p.createdAt) : '—']
  ];
  const ec = p.emergencyContact;
  if (ec?.name || ec?.phone) info.push(['للطوارئ', [ec.name, ec.relation && `(${ec.relation})`, ec.phone].filter(Boolean).join(' ')]);
  const upcoming = data.upcoming || [];
  return (
    <aside>
      {data.clinical && (
        <section className="panel">
          <div className="section-head"><h2>التشخيصات</h2></div>
          <div className="tag-list">{h.diagnoses?.length ? h.diagnoses.map((d) => <span key={d} className="tag" translate="no">{d}</span>) : <span className="muted">لا تشخيصات مسجّلة</span>}</div>
        </section>
      )}
      {data.clinical && <VitalsCard patientId={p.id} fallback={h.vitals} />}
      <section className="panel">
        <div className="section-head"><h2>الملف الصحي</h2></div>
        <dl className="kv health">
          <div><dt>الحساسية</dt><dd>{p.allergies?.length ? p.allergies.map((a) => <span key={a} className="tag danger"><bdi>{a}</bdi></span>) : <span className="muted">لا يوجد</span>}</dd></div>
          <div><dt>أمراض مزمنة</dt><dd>{p.chronicConditions?.length ? p.chronicConditions.map((a) => <span key={a} className="tag"><bdi>{a}</bdi></span>) : <span className="muted">لا يوجد</span>}</dd></div>
          <div><dt>أدوية حالية</dt><dd>{p.currentMedications?.length ? p.currentMedications.map((a) => <span key={a} className="tag" translate="no"><bdi>{a}</bdi></span>) : <span className="muted">لا يوجد</span>}</dd></div>
        </dl>
      </section>
      <section className="panel">
        <div className="section-head"><h2>المواعيد القادمة</h2></div>
        {upcoming.length ? (
          <dl className="kv">{upcoming.slice(0, 5).map((a, i) => <div key={i}><dt>{a.specialty || ''}{a.doctor && <span>{` · ${a.doctor}`}</span>}</dt><dd>{`${f.date(a.at, { weekday: 'short', year: undefined })} ${f.time(a.at)}`}</dd></div>)}</dl>
        ) : <span className="muted">لا مواعيد قادمة</span>}
      </section>
      <PatientMessagesCard patientId={p.id} />
      <section className="panel">
        <div className="section-head"><h2>البيانات الأساسية</h2></div>
        <dl className="kv">{info.map(([k, v]) => <div key={k}><dt>{k}</dt><dd><bdi>{v}</bdi></dd></div>)}</dl>
      </section>
    </aside>
  );
}

function TimelineList({ events, onOpen }: { events: Event[]; onOpen(e: Event): void }) {
  const f = fmt();
  let month = '';
  const items: ReactNode[] = [];
  for (const e of events) {
    const d = new Date(e.at);
    const m = f.monthYear(d.getFullYear(), d.getMonth() + 1);
    if (m !== month) { month = m; items.push(<li key={`m-${m}`} className="tl-month">{m}</li>); }
    const clickable = CLICKABLE.includes(e.type);
    items.push(
      <li key={`${e.type}-${e.id}-${e.at}`} data-type={e.type} className={`tl-item${e.critical ? ' critical' : ''}${clickable ? ' clickable' : ''}`}
        {...(clickable ? { role: 'button', tabIndex: 0, onClick: () => onOpen(e), onKeyDown: (ev: KeyboardEvent) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onOpen(e); } } } : {})}>
        <span className="tl-icon"><Icon k={e.critical ? 'alert' : e.type} /></span>
        <div>
          <div className="tl-title">{e.title}</div>
          {e.detail && <div className="tl-detail" translate={FREE_TEXT.includes(e.type) ? 'no' : undefined}>{e.detail}</div>}
          {e.by && <div className="tl-by">{e.by}</div>}
        </div>
        <div className="tl-when">{e.amount != null && <div className="tl-amount">{f.money(e.amount)}</div>}<div>{f.date(e.at, { year: undefined })}</div><div>{f.time(e.at)}</div></div>
      </li>
    );
  }
  return <ol className="timeline" aria-live="polite">{items}</ol>;
}

export function Screen() {
  const [rec, setRec] = useState<Record_ | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [msg, setMsg] = useState<{ text: string; error?: boolean }>({ text: '' });
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const labCache = useRef<LabResult[] | null>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const fail = (text: string) => setMsg({ text, error: true });

  const openFile = useCallback(async (id: number) => {
    setMsg({ text: '' });
    try {
      const [data, contract] = await Promise.all([api<Timeline>(`/patients/${id}/timeline`), api<Contract>(`/patients/${id}/contract`).catch(() => null)]);
      labCache.current = null;
      history.replaceState(null, '', `?id=${id}`);
      setRec({ id, data, contract });
      rememberRecent({ id, fullName: data.patient.fullName, mrn: data.patient.mrn });
      window.scrollTo({ top: 0 });
    } catch (e) { fail((e as Error).message); }
  }, []);
  const back = () => { setRec(null); setFilter('all'); history.replaceState(null, '', location.pathname); };

  useEffect(() => {
    const id = Number(new URLSearchParams(location.search).get('id'));
    if (id) Promise.resolve().then(() => openFile(id));
  }, [openFile]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && drawer) { closeDrawer(); return; }
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) {
        e.preventDefault();
        if (rec) back(); else document.getElementById('pf-q')?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  useEffect(() => { if (drawer) closeRef.current?.focus(); }, [drawer]);

  const openDrawer = (d: Drawer) => { lastFocus.current = document.activeElement as HTMLElement; setDrawer(d); };
  function closeDrawer() { setDrawer(null); lastFocus.current?.focus(); }

  const openEvent = async (e: Event) => {
    const f = fmt();
    if (!rec) return;
    if (e.type === 'invoice') {
      const inv = await api<Invoice>(`/invoices/${e.id}`);
      const kv: Array<[string, string]> = [['الحالة', e.detail || ''], ['التاريخ', f.dateTime(inv.createdAt || e.at)], ['الإجمالي', f.money(inv.total)], ['المدفوع', f.money(inv.paidAmount || 0)]];
      if (Number(inv.companyShare)) kv.push(['على شركة التعاقد', f.money(inv.companyShare)]);
      if (inv.patientShare != null) kv.push(['على المريض', f.money(inv.patientShare)]);
      const items = inv.items || [];
      openDrawer({
        title: e.title,
        onPrint: () => print('printInvoice', inv),
        body: <>
          <dl className="kv">{kv.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          {!!items.length && <><h3 className="drawer-sub">البنود</h3>
            <ResultsTable head={['الخدمة', 'الكمية', 'القيمة']} rows={items.map((it) => [<bdi>{it.serviceName || it.description || it.name || ''}</bdi>, it.quantity || 1, f.money(it.lineTotal ?? it.total ?? it.unitPrice)])} /></>}
        </>
      });
    } else if (e.type === 'lab') {
      if (!labCache.current) labCache.current = await api<LabResult[]>(`/patients/${rec.id}/lab-results?limit=100`);
      const r = labCache.current.find((x) => Number(x.id) === Number(e.id));
      if (!r) return fail('النتيجة غير متاحة');
      openDrawer({
        title: e.title,
        onPrint: () => print('printLabReport', { ...r, patientName: rec.data.patient.fullName, mrn: rec.data.patient.mrn }),
        body: <>
          <p className="muted">{e.detail}{r.verifiedByName && <span>{` · اعتمدها ${r.verifiedByName}`}</span>}</p>
          <ResultsTable head={['الفحص', 'النتيجة', 'المعدل الطبيعي']} rows={(r.tests || []).map((t) => {
            const flag = String(t.flag || '').toLowerCase();
            const word = ({ low: 'منخفض', l: 'منخفض', high: 'مرتفع', h: 'مرتفع', abnormal: 'غير طبيعي', critical: 'حرج' } as Record<string, string>)[flag];
            const cls = flag.startsWith('h') ? 'flag-h' : flag.startsWith('l') ? 'flag-l' : '';
            return [t.name || t.code || '', <span className={cls}><bdi>{t.value ?? ''}</bdi> <bdi>{t.unit || ''}</bdi>{word && <> <span className="badge danger">{word}</span></>}</span>, <bdi>{t.referenceRange || ''}</bdi>];
          })} />
        </>
      });
    } else {
      openDrawer({
        title: e.title,
        body: <><p className="muted">{f.dateTime(e.at)}{e.by && <span>{` · ${e.by}`}</span>}</p><p className="free-text" translate="no">{e.detail || ''}</p></>
      });
    }
  };

  const events = (rec?.data.events || []).filter((e) => filter === 'all' || GROUPS[filter].includes(e.type));
  const filters: Array<[Filter, string]> = [['all', 'الكل'], ['clinical', 'الكشوف والزيارات'], ...(rec?.data.clinical ? [['results', 'التحاليل والأشعة'] as [Filter, string]] : []), ['money', rec?.data.financial === false ? 'الصيدلية' : 'المالية والصيدلية']];

  return (
    <div className="pf">
      <p className={`pf-msg${msg.text ? (msg.error ? ' error' : ' ok') : ''}`} role="status">{msg.text}</p>
      {!rec ? <Finder onOpen={(id) => void openFile(id)} /> : (
        <>
          <Header rec={rec} onBack={back} onError={fail} onEdited={() => { setMsg({ text: 'تم تعديل بيانات المريض' }); void openFile(rec.id); }} />
          <div className="record-body">
            <section className="panel">
              <div className="section-head">
                <h2>{rec.data.financial === false ? 'السجل الطبي' : 'السجل الطبي والمالي'}</h2>
                <ExportButtons title={rec.data.financial === false ? 'السجل الطبي' : 'السجل الطبي والمالي'} subtitle={`${rec.data.patient.fullName} · ${rec.data.patient.mrn}`} meta={[['التصنيف', filters.find(([k]) => k === filter)?.[1]]]} rows={events} columns={[
                  { label: 'التاريخ', value: (e) => fmt().dateTime(e.at) }, { label: 'الحدث', value: (e) => e.title }, { label: 'التفاصيل', value: (e) => e.detail },
                  { label: 'بواسطة', value: (e) => e.by }, ...(rec?.data.financial === false ? [] : [{ label: 'المبلغ', type: 'money' as const, total: true, value: (e: Event) => e.amount ?? '' }])
                ]} />
                <div className="seg" role="group" aria-label="تصفية السجل">
                  {filters.map(([k, l]) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>)}
                </div>
              </div>
              {events.length ? <TimelineList events={events} onOpen={(e) => void openEvent(e).catch((err: Error) => fail(err.message))} />
                : <p className="tl-empty">{filter === 'all' ? 'لا يوجد سجل لهذا المريض بعد' : 'لا شيء في هذا التصنيف'}</p>}
            </section>
            <Aside data={rec.data} />
          </div>
        </>
      )}
      {drawer && <div className="drawer-scrim" onClick={closeDrawer} />}
      <div className={`drawer${drawer ? ' open' : ''}`} data-no-search role="dialog" aria-modal="true" aria-labelledby="pf-drawer-title" aria-hidden={!drawer}>
        <div className="drawer-head">
          <h2 id="pf-drawer-title">{drawer?.title || '—'}</h2>
          <div className="drawer-actions">
            {drawer?.onPrint && <button className="btn" type="button" onClick={drawer.onPrint}>طباعة</button>}
            <button ref={closeRef} className="btn btn-ghost" type="button" onClick={closeDrawer}>إغلاق</button>
          </div>
        </div>
        <div className="drawer-body">{drawer?.body}</div>
      </div>
    </div>
  );
}
