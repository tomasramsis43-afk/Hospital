import { useEffect, useState, type FormEvent } from 'react';
import { can, api, editRecord, patch, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { AddButton, Sheet } from '../../components/Sheet';
import { PatientPicker, type PatientHit } from '../../components/PatientPicker';

type Unit = { id: number; bloodType: string; volumeMl: number; expiryDate?: string; donorId?: string; status: string };
const TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const UNIT_STATUS: Record<string, string> = { available: 'متاحة', issued: 'صُرفت', reserved: 'محجوزة', expired: 'منتهية', discarded: 'مستبعدة' };
type Crossmatch = { id: number; result: 'compatible' | 'incompatible'; testedAt: string };
const CM_RESULT: Record<string, string> = { compatible: 'متوافق', incompatible: 'غير متوافق' };

export function Screen() {
  const { data, error, loading, reload } = useLoad(() => Promise.all([
    api<Record<string, number>>('/blood/summary'),
    api<Unit[]>('/blood/units')
  ]));
  const { busy, run } = useAction();
  const [summary, units] = data || [{}, []];
  const [adding, setAdding] = useState(false);
  const [issuing, setIssuing] = useState<Unit | null>(null);
  const [patient, setPatient] = useState<PatientHit | null>(null);
  // Latest cross-match of the unit being issued with the chosen patient (issue needs a compatible one).
  const [emergency, setEmergency] = useState(false);
  const issuingId = issuing?.id;
  const patientId = patient?.id;
  const pair = issuingId && patientId ? `${issuingId}:${patientId}` : '';
  const [cmOf, setCmOf] = useState<{ pair: string; cm: Crossmatch | null } | null>(null);
  const cm = pair && cmOf?.pair === pair ? cmOf.cm : undefined;
  useEffect(() => {
    if (!issuingId || !patientId) return;
    const key = `${issuingId}:${patientId}`;
    let live = true;
    api<Crossmatch[]>(`/blood/crossmatches?unitId=${issuingId}&patientId=${patientId}`)
      .then((rows) => { if (live) setCmOf({ pair: key, cm: rows[0] || null }); })
      .catch(() => { if (live) setCmOf({ pair: key, cm: null }); });
    return () => { live = false; };
  }, [issuingId, patientId]);

  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      await api('/blood/units', {
        bloodType: f.get('bloodType'),
        volumeMl: Number(f.get('volumeMl') || 450),
        expiryDate: f.get('expiryDate'),
        donorId: f.get('donorId') || undefined
      });
      toast.success('تمت الإضافة');
      form.reset();
      setAdding(false);
      await reload();
    });
  };

  const issue = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!issuing) return;
    const f = new FormData(e.currentTarget);
    void run(async () => {
      if (!patient) throw new Error('اختر المريض أولاً');
      await api('/blood/issue', {
        unitId: issuing.id, patientId: patient.id,
        ...(emergency && { emergencyRelease: true, reason: String(f.get('reason') || '') })
      });
      toast.success(`تم صرف الوحدة #${issuing.id} إلى ${patient.fullName}`);
      setIssuing(null); setPatient(null); setEmergency(false);
      await reload();
    });
  };

  const recordCrossmatch = (result: 'compatible' | 'incompatible') => run(async () => {
    if (!issuing || !patient) throw new Error('اختر المريض أولاً');
    const saved = await api<Crossmatch>('/blood/crossmatches', { unitId: issuing.id, patientId: patient.id, result });
    setCmOf({ pair: `${issuing.id}:${patient.id}`, cm: saved });
    toast.success('تم تسجيل نتيجة اختبار التوافق');
  });

  const edit = (u: Unit) => run(async () => {
    const saved = await editRecord({
      title: 'تعديل وحدة الدم #' + u.id,
      values: u,
      fields: [
        { key: 'bloodType', label: 'الفصيلة', type: 'select', options: TYPES.map((b) => [b, b]) },
        { key: 'volumeMl', label: 'الحجم (مل)', type: 'number', min: 1, max: 600 },
        { key: 'expiryDate', label: 'تاريخ الصلاحية', type: 'date', required: true },
        { key: 'donorId', label: 'رقم المتبرع', maxLength: 80 },
        // Changing the group or pushing the expiry later needs the blood bank override permission and a reason.
        { key: 'reason', label: 'سبب تغيير الفصيلة أو مد الصلاحية', maxLength: 500 }
      ],
      save: (payload) => patch('/blood/units/' + u.id, payload)
    });
    if (saved) { toast.success('تم تعديل الوحدة'); await reload(); }
  });

  return (
    <>
      <div className="page-header"><h1 className="page-title">بنك الدم</h1></div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <div className="summary-grid">
        {Object.entries(summary).map(([k, v]) => <div className="sum-card" key={k}><span><bdi>{k}</bdi></span><strong>{v}</strong></div>)}
      </div>
      <section className="panel">
        <div className="panel-title"><span>الوحدات</span>
          <div className="title-actions">
            <button className="btn btn-sm" type="button" onClick={() => void reload()}>تحديث</button>
            {can('blood:manage') && <AddButton label="إضافة وحدة" onClick={() => setAdding(true)} />}
          </div>
        </div>
        <div className="scroll-y">
          <table className="plain-table">
            <thead><tr><th>#</th><th>فصيلة</th><th>حجم</th><th>صلاحية</th><th>المتبرع</th><th>حالة</th><th></th></tr></thead>
            <tbody>
              {loading && !data ? <tr><td colSpan={7}>جارٍ التحميل…</td></tr>
                : units.length ? units.map((u) => (
                  <tr key={u.id}>
                    <td className="num">{u.id}</td><td><bdi>{u.bloodType}</bdi></td><td className="num">{u.volumeMl}</td>
                    <td className="num">{u.expiryDate ? String(u.expiryDate).slice(0, 10) : '—'}</td><td><bdi>{u.donorId || '—'}</bdi></td><td>{UNIT_STATUS[u.status] || u.status}</td>
                    <td className="row-actions">{can('blood:manage') && u.status === 'available' && <>
                      <button className="btn btn-sm btn-primary" type="button" disabled={busy} onClick={() => { setPatient(null); setEmergency(false); setIssuing(u); }}>صرف</button>
                      <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void edit(u)}>تعديل</button>
                    </>}</td>
                  </tr>
                )) : <tr><td colSpan={7} className="empty-cell">لا توجد وحدات دم مسجلة. أضف أول وحدة من زر «إضافة وحدة».</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <Sheet title="إضافة وحدة دم" open={adding} onClose={() => setAdding(false)}>
        <form onSubmit={add}>
          <div className="field-row">
            <div className="field"><label htmlFor="bb-type">الفصيلة *</label><select id="bb-type" name="bloodType" data-no-search>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></div>
            <div className="field"><label htmlFor="bb-vol">الحجم (مل)</label><input id="bb-vol" name="volumeMl" type="number" defaultValue={450} min={50} max={600} /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="bb-exp">الصلاحية *</label><input id="bb-exp" name="expiryDate" type="date" required /></div>
            <div className="field"><label htmlFor="bb-donor">المتبرع</label><input id="bb-donor" name="donorId" /></div>
          </div>
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ</button><button className="btn" type="button" onClick={() => setAdding(false)}>إلغاء</button></div>
        </form>
      </Sheet>

      <Sheet title={issuing ? `صرف الوحدة #${issuing.id} · ${issuing.bloodType}` : ''} open={!!issuing} onClose={() => setIssuing(null)}>
        <form onSubmit={issue}>
          <PatientPicker required value={patient} onChange={setPatient} autoFocus />
          {patient && <div className="field">
            <span>اختبار التوافق (Cross-match): {cm === undefined ? '…' : cm ? <strong>{CM_RESULT[cm.result] || cm.result}</strong> : 'لم يُسجَّل'}</span>
            {can('blood:crossmatch') && <div className="title-actions">
              <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void recordCrossmatch('compatible')}>تسجيل: متوافق</button>
              <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void recordCrossmatch('incompatible')}>تسجيل: غير متوافق</button>
            </div>}
          </div>}
          <div className="field check-field"><label className="check"><input type="checkbox" checked={emergency} onChange={(e) => setEmergency(e.target.checked)} /> صرف طارئ بدون اختبار توافق (يحتاج صلاحية التجاوز، ويُسجَّل)</label></div>
          {emergency && <div className="field"><label htmlFor="bb-reason">سبب الصرف الطارئ *</label><textarea id="bb-reason" name="reason" rows={2} required minLength={5} maxLength={500} /></div>}
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy || !patient || (!emergency && cm?.result !== 'compatible')}>صرف</button><button className="btn" type="button" onClick={() => setIssuing(null)}>إلغاء</button></div>
        </form>
      </Sheet>
    </>
  );
}
