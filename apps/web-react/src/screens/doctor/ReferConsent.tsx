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
};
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

export function printConsent(c: Consent, patient: { fullName: string; mrn: string }) {
  const f = fmt();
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
      <tr><th>الشاهد</th><td>${esc(c.witnessName || '—')}</td></tr>
      <tr><th>الطبيب</th><td>${esc(c.doctorName || '')}</td></tr>
      <tr><th>التوقيع</th><td>${c.signature ? `<img src="${esc(c.signature)}" alt="" style="height:70px">` : '____________________'}</td></tr>
    </tbody></table>
    ${c.withdrawnAt ? `<p><strong>سُحبت الموافقة ${esc(f.dateTime(c.withdrawnAt))}: ${esc(c.withdrawnReason || '')}</strong></p>` : ''}`);
}

/** Informed consent for a procedure, signed on screen by the patient or a guardian. */
export function ConsentSheet({ open, onClose, visitId, patient, onSaved }: { open: boolean; onClose(): void; visitId: number; patient: { fullName: string; mrn: string }; onSaved(): void }) {
  const [decision, setDecision] = useState<'consented' | 'refused'>('consented');
  const [signature, setSignature] = useState('');
  const [relation, setRelation] = useState('المريض');
  const { busy, run } = useAction();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const v = (k: string) => String(f.get(k) || '').trim();
    void run(async () => {
      if (!signature) throw new Error('يجب توقيع المريض أو ولي الأمر');
      const c = await api<Consent>('/consents', {
        visitId, procedureName: v('procedure'), risksExplained: v('risks'), alternatives: v('alternatives') || undefined, decision,
        signerName: v('signer'), signerRelation: relation, witnessName: v('witness') || undefined, signature
      });
      toast.success(decision === 'consented' ? 'تم تسجيل الموافقة' : 'تم تسجيل الرفض');
      printConsent({ ...c, signature }, patient);
      setSignature('');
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
        <SignaturePad onChange={setSignature} />
        <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ وطباعة</button><button className="btn" type="button" onClick={onClose}>إلغاء</button></div>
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
        <ul className="ref-list">{consents.map((c) => (
          <li key={c.id}>
            <div className="ref-head"><strong>{c.procedureName}</strong>
              <span className={`flag ${c.withdrawnAt ? 'warning' : c.decision === 'consented' ? 'success' : 'danger'}`}>{c.withdrawnAt ? 'سُحبت' : c.decision === 'consented' ? 'موافقة' : 'رفض'}</span>
              <span className="muted">{`${f.date(c.signedAt)} · ${c.signerName}`}</span></div>
            <div className="actions">
              <button className="btn btn-sm" type="button" disabled={busy} onClick={() => reprint(c)}>طباعة</button>
              {c.decision === 'consented' && !c.withdrawnAt && <button className="btn btn-sm btn-ghost" type="button" disabled={busy} onClick={() => withdraw(c)}>سحب الموافقة</button>}
            </div>
          </li>
        ))}</ul>
      </>}
    </div>
  );
}
