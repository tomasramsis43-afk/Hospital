import { useRef, useState, type FormEvent, type PointerEvent } from 'react';
import { api, ask, fmt, lang, print, toast, user } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { escapeHtml as esc } from '../../lib/html';
import { Segmented } from '../../components/Segmented';
import { Sheet } from '../../components/Sheet';

export type Referral = {
  id: number; patientId: number; patientName: string; mrn: string; visitId?: number; fromDoctorId?: number; fromDoctorName?: string; toSpecialty?: string; toDoctorName?: string;
  externalFacility?: string; urgency: string; reason: string; status: string; responseNote?: string; respondedByName?: string; createdAt: string;
};
export type Consent = {
  id: number; procedureName: string; risksExplained: string; alternatives?: string; decision: string; signerName: string; signerRelation: string;
  witnessName?: string; hasSignature: boolean; signature?: string; doctorName?: string; signedAt: string; withdrawnAt?: string; withdrawnReason?: string;
  /** electronic: drawn on screen; paper: signed by hand on the printed form, then a photo of it is attached. */
  signatureMethod?: 'electronic' | 'paper'; signatureStatus?: 'signed' | 'awaiting_paper' | 'unsigned';
  hasPaperScan?: boolean; paperScan?: string; paperScannedAt?: string; paperScannedByName?: string;
};
type ConsentMode = { signatureMode: 'electronic' | 'paper' };
type Doctor = { id: number; fullName: string; specialties?: string[] };

export const URGENCY: Record<string, [string, string]> = { routine: ['عادي', ''], urgent: ['عاجل', 'warning'], emergency: ['طارئ', 'danger'] };
export const REF_STATUS: Record<string, string> = { pending: 'بانتظار الرد', accepted: 'مقبول', completed: 'تم', declined: 'اعتذر', cancelled: 'ملغي' };
const destination = (r: Referral) => r.externalFacility || [r.toSpecialty, r.toDoctorName].filter(Boolean).join(' · ');
const doctors = () => api<Doctor[]>('/users/doctors');

/** Send the patient to another specialty, a named doctor, or an outside facility. */
export function ReferralSheet({ open, onClose, visitId, specialties, diagnosis }: { open: boolean; onClose(): void; visitId: number; specialties: string[]; diagnosis?: string }) {
  const [to, setTo] = useState<'specialty' | 'doctor' | 'external'>('specialty');
  const [urgency, setUrgency] = useState('routine');
  const list = useLoad(() => (open ? doctors() : Promise.resolve([] as Doctor[])), String(open));
  const { busy, run } = useAction();
  const me = user()?.id;
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const v = (k: string) => String(f.get(k) || '').trim();
    void run(async () => {
      await api('/referrals', {
        visitId, urgency, reason: v('reason'),
        toSpecialty: to === 'specialty' ? v('specialty') : undefined,
        toDoctorId: to === 'doctor' ? Number(v('doctor')) : undefined,
        externalFacility: to === 'external' ? v('facility') : undefined
      });
      toast.success('تم إرسال التحويل');
      onClose();
    });
  };
  return (
    <Sheet title="تحويل المريض" open={open} onClose={onClose}>
      <form onSubmit={submit} className="refer-form">
        <Segmented label="التحويل إلى" value={to} onChange={setTo} options={[['specialty', 'تخصص'], ['doctor', 'طبيب محدد'], ['external', 'جهة خارجية']]} />
        {to === 'specialty' && <div className="field"><label htmlFor="rf-sp">التخصص *</label><select id="rf-sp" name="specialty" required>{specialties.map((s) => <option key={s}>{s}</option>)}</select></div>}
        {to === 'doctor' && (
          <div className="field"><label htmlFor="rf-doc">الطبيب *</label>
            <select id="rf-doc" name="doctor" required defaultValue="">
              <option value="" disabled>{list.data ? 'اختر الطبيب' : 'جارٍ التحميل…'}</option>
              {(list.data || []).filter((d) => d.id !== me).map((d) => <option key={d.id} value={d.id}>{[d.fullName, d.specialties?.join('، ')].filter(Boolean).join(' · ')}</option>)}
            </select></div>
        )}
        {to === 'external' && <div className="field"><label htmlFor="rf-ext">الجهة *</label><input id="rf-ext" name="facility" required maxLength={200} placeholder="اسم المستشفى أو المركز" /></div>}
        <div className="field"><span className="label">الأولوية</span>
          <Segmented label="الأولوية" value={urgency} onChange={setUrgency} options={Object.entries(URGENCY).map(([k, [l]]) => [k, l] as [string, string])} /></div>
        <div className="field"><label htmlFor="rf-reason">سبب التحويل والمطلوب *</label>
          <textarea id="rf-reason" name="reason" required minLength={3} maxLength={2000} rows={4} defaultValue={diagnosis ? `التشخيص: ${diagnosis}\n` : ''} /></div>
        <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>إرسال التحويل</button><button className="btn" type="button" onClick={onClose}>إلغاء</button></div>
      </form>
    </Sheet>
  );
}

/** Finger or mouse signature on a canvas; empty until the first stroke. */
function SignaturePad({ onChange }: { onChange(dataUrl: string): void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);
  /** Size the bitmap to the canvas on first use: the sheet may still be closed (0px wide) when this mounts. */
  const ctx = (c: HTMLCanvasElement) => {
    const ratio = window.devicePixelRatio || 1;
    const w = Math.round(c.clientWidth * ratio), h = Math.round(c.clientHeight * ratio);
    const g = c.getContext('2d')!;
    if (c.width !== w || c.height !== h) {
      c.width = w; c.height = h;
      g.setTransform(ratio, 0, 0, ratio, 0, 0); g.lineWidth = 2.2; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#1d1d1f';
    }
    return g;
  };
  const at = (e: PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    const g = ctx(e.currentTarget);
    const [x, y] = at(e); g.beginPath(); g.moveTo(x, y);
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const g = ctx(e.currentTarget);
    const [x, y] = at(e); g.lineTo(x, y); g.stroke();
    if (empty) setEmpty(false);
  };
  const up = () => { if (!drawing.current) return; drawing.current = false; if (!empty) onChange(ref.current!.toDataURL('image/png')); };
  const clear = () => {
    const c = ref.current!; c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
    setEmpty(true); onChange('');
  };
  return (
    <div className="sig">
      <canvas ref={ref} className="sig-pad" aria-label="مساحة التوقيع" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} />
      <div className="sig-foot"><span className="muted">{empty ? 'وقّع هنا بالإصبع أو الماوس' : 'تم التوقيع'}</span><button className="btn btn-ghost btn-sm" type="button" onClick={clear} disabled={empty}>مسح</button></div>
    </div>
  );
}

// A photo or scan of the signed paper is shrunk in the browser: the API takes bodies up to 1 MB.
const MAX_SCAN = 880000;
/** Reads a photo of the signed paper or fingerprint as a JPEG data: URL, longest side 1800px or less, small enough to send. */
function readScan(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('الملف ليس صورة صالحة'));
    if (!file.type.startsWith('image/')) return fail();
    const reader = new FileReader();
    reader.onerror = fail;
    reader.onload = () => {
      const img = new Image();
      img.onerror = fail;
      img.onload = () => {
        let side = 1800;
        for (let i = 0; i < 6; i++) {
          const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.naturalWidth * k));
          c.height = Math.max(1, Math.round(img.naturalHeight * k));
          const g = c.getContext('2d');
          if (!g) return fail();
          g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
          g.drawImage(img, 0, 0, c.width, c.height);
          const out = c.toDataURL('image/jpeg', i < 3 ? 0.82 : 0.7);
          if (out.length <= MAX_SCAN) return resolve(out);
          side = Math.round(side * 0.8);
        }
        reject(new Error('الصورة كبيرة جدًا، صوّر الورقة بدقة أقل'));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

/** Optional photo of the signed paper or the fingerprint, picked from the camera or the files. */
function ScanPick({ label, value, onChange }: { label: string; value: string; onChange(scan: string): void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const pick = async (file?: File) => {
    if (!file) return;
    setReading(true);
    try { onChange(await readScan(file)); } catch (e) { toast.error((e as Error).message); } finally { setReading(false); if (ref.current) ref.current.value = ''; }
  };
  return (
    <div className="scan-pick">
      <span className="muted">{label}</span>
      <input ref={ref} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void pick(e.target.files?.[0])} />
      {value
        ? <><span className="flag success">تم إرفاق الصورة</span><button className="btn btn-ghost btn-sm" type="button" onClick={() => onChange('')}>إزالة</button></>
        : <button className="btn btn-sm" type="button" disabled={reading} onClick={() => ref.current?.click()}>{reading ? 'جارٍ التجهيز…' : 'إرفاق صورة'}</button>}
    </div>
  );
}

export function printConsent(c: Consent, patient: { fullName: string; mrn: string }) {
  const f = fmt();
  // Signed by hand: blank places for the signature, the fingerprint and the witness on the printed paper
  const byHand = !c.signature && c.signatureMethod === 'paper' && !c.hasPaperScan;
  const line = '<td style="height:52px"></td>';
  print('openPrintWindow', `إقرار ${c.procedureName}`, `
    <div class="head"><div><div class="brand">إقرار بالموافقة المستنيرة</div><div class="sub">${esc(c.procedureName)}</div></div>
      <div class="meta">${esc(f.dateTime(c.signedAt))}<br>${esc(c.doctorName || '')}</div></div>
    <p><strong>${esc(patient.fullName)}</strong> · ${esc(patient.mrn)}</p>
    <h3>الإجراء</h3><p>${esc(c.procedureName)}</p>
    <h3>المخاطر والمضاعفات المحتملة التي شُرحت</h3><p style="white-space:pre-wrap">${esc(c.risksExplained)}</p>
    ${c.alternatives ? `<h3>البدائل</h3><p style="white-space:pre-wrap">${esc(c.alternatives)}</p>` : ''}
    <p>أقر أنا الموقع أدناه بأن الطبيب شرح لي طبيعة الإجراء ومخاطره وبدائله، وأتيحت لي فرصة السؤال، وأنني
      <strong>${c.decision === 'consented' ? 'أوافق على إجرائه' : 'أرفض إجراءه'}</strong>.</p>
    <table><tbody>
      <tr><th>الموقّع</th><td>${esc(c.signerName)} (${esc(c.signerRelation)})</td></tr>
      <tr><th>الشاهد</th><td>${esc(c.witnessName || (byHand ? '' : '—'))}</td></tr>
      <tr><th>الطبيب</th><td>${esc(c.doctorName || '')}</td></tr>
      ${byHand ? '' : `<tr><th>التوقيع</th><td>${c.signature ? `<img src="${esc(c.signature)}" alt="" style="height:70px">`
        : c.hasPaperScan ? 'موقّع على الورق، وصورة الورقة محفوظة في ملف المريض' : '____________________'}</td></tr>`}
    </tbody></table>
    ${byHand ? `<table><tbody>
      <tr><th style="width:38%">توقيع ${esc(c.signerRelation === 'المريض' ? 'المريض' : `${c.signerRelation} (${c.signerName})`)}</th>${line}</tr>
      <tr><th>بصمة الإبهام</th><td><div style="width:30mm;height:30mm;border:1px solid #9a9a9a;border-radius:4px"></div></td></tr>
      <tr><th>اسم الشاهد وتوقيعه</th>${line}</tr>
      <tr><th>توقيع الطبيب</th>${line}</tr>
      <tr><th>التاريخ والوقت</th>${line}</tr>
    </tbody></table>` : ''}
    ${c.withdrawnAt ? `<p><strong>سُحبت الموافقة ${esc(f.dateTime(c.withdrawnAt))}: ${esc(c.withdrawnReason || '')}</strong></p>` : ''}`);
}

/**
 * Informed consent for a procedure, signed by the patient or a guardian: on screen (electronic, the default),
 * or by hand on the printed paper when the hospital's settings say so; the signed paper is attached later.
 */
export function ConsentSheet({ open, onClose, visitId, patient, onSaved }: { open: boolean; onClose(): void; visitId: number; patient: { fullName: string; mrn: string }; onSaved(): void }) {
  const [decision, setDecision] = useState<'consented' | 'refused'>('consented');
  const [signature, setSignature] = useState('');
  const [scan, setScan] = useState('');
  const [relation, setRelation] = useState('المريض');
  const settings = useLoad(() => (open ? api<ConsentMode>('/settings/consent').catch(() => ({ signatureMode: 'electronic' }) as ConsentMode) : Promise.resolve(undefined)), String(open));
  const paper = settings.data?.signatureMode === 'paper';
  const { busy, run } = useAction();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const v = (k: string) => String(f.get(k) || '').trim();
    void run(async () => {
      if (!paper && !signature && !scan) throw new Error('يجب توقيع المريض أو ولي الأمر، أو إرفاق صورة البصمة أو الورقة الموقّعة');
      const c = await api<Consent>('/consents', {
        visitId, procedureName: v('procedure'), risksExplained: v('risks'), alternatives: v('alternatives') || undefined, decision,
        signerName: v('signer'), signerRelation: relation, witnessName: v('witness') || undefined,
        signatureMethod: paper || !signature ? 'paper' : 'electronic', signature: paper ? undefined : signature || undefined, paperScan: scan || undefined
      });
      toast.success(c.signatureStatus === 'awaiting_paper'
        ? 'تم حفظ الإقرار بانتظار التوقيع الورقي. بعد التوقيع ارفع صورة الورقة من إقرارات الموافقة في ملف المريض.'
        : decision === 'consented' ? 'تم تسجيل الموافقة' : 'تم تسجيل الرفض');
      printConsent({ ...c, signature: paper ? undefined : signature || undefined }, patient);
      setSignature('');
      setScan('');
      onSaved();
      onClose();
    });
  };
  return (
    <Sheet title="إقرار موافقة مستنيرة" open={open} onClose={onClose} wide>
      <form onSubmit={submit} className="consent-form">
        <div className="field"><label htmlFor="cs-proc">الإجراء *</label><input id="cs-proc" name="procedure" required maxLength={200} placeholder="مثل: منظار معدة، خياطة جرح، تخدير موضعي" /></div>
        <div className="field"><label htmlFor="cs-risks">المخاطر والمضاعفات التي شُرحت للمريض *</label><textarea id="cs-risks" name="risks" required minLength={10} maxLength={4000} rows={3} /></div>
        <div className="field"><label htmlFor="cs-alt">البدائل</label><textarea id="cs-alt" name="alternatives" maxLength={2000} rows={2} /></div>
        <div className="field"><span className="label">القرار</span>
          <Segmented label="القرار" value={decision} onChange={setDecision} options={[['consented', 'يوافق'], ['refused', 'يرفض']]} /></div>
        <div className="field-row">
          <div className="field"><label htmlFor="cs-signer">اسم الموقّع *</label><input id="cs-signer" name="signer" required maxLength={160} defaultValue={relation === 'المريض' ? patient.fullName : ''} key={relation === 'المريض' ? 'p' : 'g'} /></div>
          <div className="field"><label htmlFor="cs-rel">الصفة</label>
            <select id="cs-rel" value={relation} onChange={(e) => setRelation(e.target.value)}>{['المريض', 'ولي الأمر', 'الزوج / الزوجة', 'الابن / الابنة', 'قريب آخر'].map((r) => <option key={r}>{r}</option>)}</select></div>
          <div className="field"><label htmlFor="cs-wit">الشاهد</label><input id="cs-wit" name="witness" maxLength={160} /></div>
        </div>
        {!settings.data && open ? <p className="muted">جارٍ التحميل…</p> : paper ? (
          <div className="paper-sign">
            <p>التوقيع في المستشفى على الورق: الإقرار سيُطبع وفيه خانات لتوقيع المريض أو ولي الأمر والبصمة والشاهد، ويُحفظ بحالة «بانتظار التوقيع الورقي» حتى تُرفع صورة الورقة الموقّعة.</p>
            <ScanPick label="الورقة موقّعة بالفعل؟ أرفق صورتها الآن (اختياري)" value={scan} onChange={setScan} />
          </div>
        ) : <>
          <SignaturePad onChange={setSignature} />
          <ScanPick label="أو أرفق صورة البصمة أو الورقة الموقّعة بدل الرسم" value={scan} onChange={setScan} />
        </>}
        <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy || (open && !settings.data)}>حفظ وطباعة</button><button className="btn" type="button" onClick={onClose}>إلغاء</button></div>
      </form>
    </Sheet>
  );
}

/** Referrals sent to this doctor (or their specialty) that still need an answer or a visit. */
export function IncomingReferrals({ specialty }: { specialty: string }) {
  const inbox = useLoad(() => api<Referral[]>(`/referrals?inbox=1&specialty=${encodeURIComponent(specialty)}`), specialty);
  const { busy, run } = useAction();
  const f = fmt();
  const act = (r: Referral, status: string) => void run(async () => {
    let note: string | undefined;
    if (status === 'declined' || status === 'completed') {
      const vals = await ask({ title: status === 'declined' ? 'الاعتذار عن التحويل' : 'إنهاء التحويل', saveLabel: status === 'declined' ? 'اعتذار' : 'تم',
        fields: [{ name: 'note', label: status === 'declined' ? 'السبب' : 'الرأي أو ما تم', type: 'textarea', required: status === 'declined', maxLength: 1000 }] });
      if (!vals) return;
      note = vals.note || undefined;
    }
    await api(`/referrals/${r.id}/status`, { status, note });
    toast.success(REF_STATUS[status]);
    await inbox.reload();
  });
  if (!inbox.data?.length) return null;
  return (
    <section className="panel referrals-in">
      <div className="panel-title"><span>{`تحويلات واردة (${inbox.data.length})`}</span></div>
      <ul className="ref-list">
        {inbox.data.map((r) => (
          <li key={r.id} className={`urg-${r.urgency}`}>
            <div className="ref-head">
              <a href={`../patient-file/?id=${r.patientId}`}><bdi>{r.patientName}</bdi></a>
              <span className={`flag ${URGENCY[r.urgency]?.[1] || ''}`}>{URGENCY[r.urgency]?.[0] || r.urgency}</span>
              <span className="muted">{`${REF_STATUS[r.status] || r.status} · ${f.relative(r.createdAt)}`}</span>
            </div>
            <div className="muted">{lang() === 'en' ? 'From ' : 'من '}<bdi>{r.fromDoctorName || ''}</bdi></div>
            <p dir="auto">{r.reason}</p>
            <div className="actions">
              {r.status === 'pending' && <>
                <button className="btn btn-sm btn-primary" type="button" disabled={busy} onClick={() => act(r, 'accepted')}>قبول</button>
                <button className="btn btn-sm" type="button" disabled={busy} onClick={() => act(r, 'declined')}>اعتذار</button>
              </>}
              {r.status === 'accepted' && <button className="btn btn-sm btn-primary" type="button" disabled={busy} onClick={() => act(r, 'completed')}>تم</button>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The patient's referrals and consents, for the history tab. */
export function PatientPapers({ patientId, patient, version }: { patientId: number; patient: { fullName: string; mrn: string }; version: number }) {
  const data = useLoad(() => Promise.all([
    api<Referral[]>(`/referrals?patientId=${patientId}`).catch(() => [] as Referral[]),
    api<Consent[]>(`/patients/${patientId}/consents`).catch(() => [] as Consent[])
  ]), `${patientId}-${version}`);
  const { busy, run } = useAction();
  const f = fmt();
  const [refs, consents] = data.data || [[], []];
  const withdraw = (c: Consent) => void run(async () => {
    const vals = await ask({ title: `سحب الموافقة: ${c.procedureName}`, saveLabel: 'سحب', fields: [{ name: 'reason', label: 'السبب', type: 'textarea', required: true, maxLength: 500 }] });
    if (!vals) return;
    await api(`/consents/${c.id}/withdraw`, { reason: vals.reason });
    toast.success('تم سحب الموافقة');
    await data.reload();
  });
  const me = Number(user()?.id);
  const cancel = (r: Referral) => void run(async () => {
    if (!(await ask({ title: 'إلغاء التحويل', message: destination(r), saveLabel: 'إلغاء التحويل', fields: [] }))) return;
    await api(`/referrals/${r.id}/status`, { status: 'cancelled' });
    toast.success('تم إلغاء التحويل');
    await data.reload();
  });
  const reprint = (c: Consent) => void run(async () => printConsent(await api<Consent>(`/consents/${c.id}`), patient));
  // One hidden file input for every row; the row whose button was pressed gets the photo
  const fileRef = useRef<HTMLInputElement>(null);
  const target = useRef<Consent | null>(null);
  const pickScan = (c: Consent) => { target.current = c; fileRef.current?.click(); };
  const uploadScan = (file?: File) => {
    const c = target.current;
    if (fileRef.current) fileRef.current.value = '';
    if (!file || !c) return;
    void run(async () => {
      await api(`/consents/${c.id}/paper-scan`, { scan: await readScan(file) });
      toast.success('تم رفع الورقة الموقّعة');
      await data.reload();
    });
  };
  const viewScan = (c: Consent) => void run(async () => {
    const full = await api<Consent>(`/consents/${c.id}`);
    if (!full.paperScan) throw new Error('لا توجد صورة مرفقة');
    print('openPrintWindow', `الورقة الموقّعة: ${c.procedureName}`, `
      <p><strong>${esc(patient.fullName)}</strong> · ${esc(patient.mrn)} · ${esc(c.procedureName)}</p>
      <img src="${esc(full.paperScan)}" alt="" style="max-width:100%">`);
  });
  if (!refs.length && !consents.length) return null;
  return (
    <div className="papers">
      {!!refs.length && <>
        <h3 className="panel-title sub">التحويلات</h3>
        <ul className="ref-list">{refs.map((r) => (
          <li key={r.id}>
            <div className="ref-head"><strong>{destination(r)}</strong><span className={`flag ${URGENCY[r.urgency]?.[1] || ''}`}>{URGENCY[r.urgency]?.[0]}</span>
              <span className="muted">{`${REF_STATUS[r.status] || r.status} · ${f.date(r.createdAt)}`}</span></div>
            <p dir="auto">{r.reason}</p>
            {r.responseNote && <p className="muted" dir="auto">{`${r.respondedByName || ''}: ${r.responseNote}`}</p>}
            {r.fromDoctorId === me && (r.status === 'pending' || r.status === 'accepted') && (
              <div className="actions"><button className="btn btn-sm btn-ghost" type="button" disabled={busy} onClick={() => cancel(r)}>إلغاء التحويل</button></div>
            )}
          </li>
        ))}</ul>
      </>}
      {!!consents.length && <>
        <h3 className="panel-title sub">إقرارات الموافقة</h3>
        <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden aria-label="صورة الورقة الموقّعة" onChange={(e) => uploadScan(e.target.files?.[0])} />
        <ul className="ref-list">{consents.map((c) => (
          <li key={c.id}>
            <div className="ref-head"><strong>{c.procedureName}</strong>
              <span className={`flag ${c.withdrawnAt ? 'warning' : c.decision === 'consented' ? 'success' : 'danger'}`}>{c.withdrawnAt ? 'سُحبت' : c.decision === 'consented' ? 'موافقة' : 'رفض'}</span>
              {c.signatureStatus === 'awaiting_paper' && <span className="flag warning">بانتظار التوقيع الورقي</span>}
              {c.hasPaperScan && <span className="flag">موقّع على الورق</span>}
              <span className="muted">{`${f.date(c.signedAt)} · ${c.signerName}`}</span></div>
            <div className="actions">
              {c.signatureStatus === 'awaiting_paper' && <button className="btn btn-sm btn-primary" type="button" disabled={busy} onClick={() => pickScan(c)}>رفع الورقة الموقّعة</button>}
              {c.hasPaperScan && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => viewScan(c)}>عرض الورقة الموقّعة</button>}
              <button className="btn btn-sm" type="button" disabled={busy} onClick={() => reprint(c)}>طباعة</button>
              {c.decision === 'consented' && !c.withdrawnAt && <button className="btn btn-sm btn-ghost" type="button" disabled={busy} onClick={() => withdraw(c)}>سحب الموافقة</button>}
            </div>
          </li>
        ))}</ul>
      </>}
    </div>
  );
}
