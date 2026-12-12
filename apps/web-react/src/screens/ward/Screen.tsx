import { useState, type FormEvent } from 'react';
import { api, ask, confirmDialog, editRecord, fmt, hasRole, lang, patch, toast, user } from '../../lib/legacy';
import { Segmented } from '../../components/Segmented';
import { useAction, useLive, useLoad } from '../../lib/hooks';
import { PatientPicker, type PatientHit } from '../../components/PatientPicker';
import { withPrice } from '../../lib/format';
import { ExportButtons } from '../../components/ExportButtons';

type Bed = { id: number; code: string; status: string; unitType?: string; ward?: string; building?: string; floor?: string; room?: string; patientName?: string; currentAdmissionId?: number };
type Admission = { id: number; patientId: number; patientName: string; mrn: string; bedCode?: string; ward?: string; doctorName?: string; diagnosis?: string; admittedAt: string; allergies?: string[]; finalInvoiceId?: number | null };
type Service = { id: number; nameAr: string; price?: string; category: string };
type WCharge = { chargeDate?: string; serviceName: string; quantity: number; lineTotal?: string; invoiceId?: number; revenueTo?: string };
type Note = { nurseName?: string; createdAt: string; note: string; vitals?: { temp?: string; bp?: string; pulse?: number; spo2?: number } };
type MarItem = { id: number; drugName: string; doseText?: string; route?: string; timesPerDay?: number; instructions?: string; administrations: Array<{ status: string; givenAt: string; givenBy?: string; patientScanned?: boolean; drugScanned?: boolean; note?: string }>; rx: { rxNumber: string; prescriberName?: string } };

type HandoverItem = { admissionId: number; patientName: string; mrn: string; bed?: string | null; status: 'stable' | 'watch'; note: string };
type Handover = { id: number; shift: string; summary?: string; items: HandoverItem[]; createdBy?: number; createdByName?: string; createdAt: string; acknowledgedByName?: string; acknowledgedAt?: string };

const UNIT: Record<string, string> = { inpatient: 'جناح داخلي', icu: 'عناية مركزة', intermediate: 'عناية متوسطة', nursery: 'حضانة', dialysis: 'غسيل كلى' };
const SHIFT: Record<string, string> = { day: 'الصباحية', evening: 'المسائية', night: 'الليلية' };
const SHIFT_EN: Record<string, string> = { day: 'Day', evening: 'Evening', night: 'Night' };
const shiftTitle = (k: string) => (lang() === 'en' ? `${SHIFT_EN[k] || k} shift` : `الوردية ${SHIFT[k] || k}`);
/** Floors and rooms that were never named are left out instead of shown as "unspecified". */
const named = (v?: string) => !!v && !['غير محدد', 'غير محددة'].includes(v);
const shiftNow = () => { const h = new Date().getHours(); return h >= 7 && h < 15 ? 'day' : h >= 15 && h < 23 ? 'evening' : 'night'; };
const STATUS: Record<string, string> = { available: 'متاح', occupied: 'مشغول', reserved: 'محجوز', maintenance: 'صيانة', cleaning: 'تنظيف' };
const ROUTE: Record<string, string> = { oral: 'بالفم', iv: 'وريدي', im: 'عضلي', sc: 'تحت الجلد', topical: 'موضعي', inhaled: 'استنشاق', rectal: 'شرجي', sublingual: 'تحت اللسان', ophthalmic: 'قطرة عين', otic: 'قطرة أذن', nasal: 'بالأنف', other: 'أخرى' };
const MAR_ST: Record<string, string> = { given: 'أُعطيت', held: 'أُجّلت', refused: 'رفض المريض' };
const CHARGE_BY_CAT: Record<string, string> = { lab: 'lab', radiology: 'radiology', pharmacy: 'medication', nursing: 'nursing', procedure: 'surgery', clinic: 'doctor_visit' };
const CHARGE_TYPES: Array<[string, string]> = [['service', 'خدمة'], ['doctor_visit', 'زيارة طبيب'], ['nursing', 'تمريض'], ['medication', 'دواء'], ['supply', 'مستهلكات'], ['lab', 'مختبر'], ['radiology', 'أشعة'], ['surgery', 'عملية أو إجراء']];
const dt = (d: string) => new Date(d).toLocaleString('ar-EG-u-nu-latn');
const hm = (d: string) => new Date(d).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
const val = (f: FormData, k: string) => String(f.get(k) || '').trim();
const groupBy = <T,>(list: T[], key: (x: T) => string) => [...new Set(list.map(key))].map((k) => [k, list.filter((x) => key(x) === k)] as const);

function BedBoard({ beds, onBed }: { beds: Bed[]; onBed(b: Bed): void }) {
  if (!beds.length) return <div className="muted">لا توجد أسرّة — أعد نشر النظام لتشغيل seed الأسرة، أو أضفها من قاعدة البيانات</div>;
  return (
    <>
      {groupBy(beds, (b) => b.building || 'المبنى الرئيسي').map(([building, inB]) => (
        <div key={building}>
          <div className="ward-title">{building}</div>
          {groupBy(inB, (b) => b.floor || 'غير محدد').map(([floor, inF]) => (
            <div key={floor}>
              {named(floor) && <div className="ward-title">{`الدور: ${floor}`}</div>}
              {groupBy(inF, (b) => b.room || 'غير محددة').map(([room, inR]) => (
                <div key={room}>
                  {named(room) && <div className="muted">{`الغرفة: ${room}`}</div>}
                  <div className="beds">
                    {inR.map((bed) => (
                      <button type="button" key={bed.id} className={`bed ${bed.status}`} onClick={() => onBed(bed)}
                        title={bed.status === 'cleaning' ? 'اضغط لتحويل السرير إلى متاح بعد التنظيف' : bed.status === 'available' ? 'اضغط لتسجيل صيانة' : undefined}>
                        <div className="code"><bdi>{bed.code}</bdi></div>
                        <div>{STATUS[bed.status] || bed.status}</div>
                        <div className="muted">{bed.ward || UNIT[bed.unitType || 'inpatient'] || bed.unitType}</div>
                        {bed.patientName && <div className="who">{bed.patientName}</div>}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

function doseDue(item: MarItem, now: number) {
  const last = item.administrations.find((a) => a.status === 'given');
  return !last || now - new Date(last.givenAt).getTime() >= (24 / (Number(item.timesPerDay) || 1)) * 3600e3 * 0.9;
}

function MarItemCard({ item, canGive, patientScan, onDone }: { item: MarItem; canGive: boolean; patientScan: string; onDone(): Promise<unknown> }) {
  const [form, setForm] = useState<string | null>(null);
  const { busy, run } = useAction();
  const [now] = useState(() => Date.now());
  const due = doseDue(item, now);
  const dose = [item.doseText, item.route && (ROUTE[item.route] || item.route), item.timesPerDay ? `${item.timesPerDay} مرات يومياً` : '', item.instructions].filter(Boolean).join(' · ');
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const status = form!;
    void run(async () => {
      await api('/prescriptions/mar', { prescriptionItemId: item.id, status, patientBarcode: patientScan || undefined, drugBarcode: val(f, 'drug') || undefined, note: val(f, 'note') || undefined, doseText: item.doseText || undefined });
      toast.success(`تم تسجيل ${MAR_ST[status]}: ${item.drugName}`);
      setForm(null);
      await onDone();
    });
  };
  return (
    <div className={`mar-item${due ? ' due' : ''}`}>
      <div className="drug"><bdi translate="no">{item.drugName}</bdi> <span className={`mar-badge ${due ? 'due' : 'given'}`}>{due ? 'جرعة مستحقة' : 'أُعطيت في موعدها'}</span></div>
      {dose && <div className="dose muted">{dose}</div>}
      <div className="muted">{`${item.rx.rxNumber} · ${item.rx.prescriberName || ''}`}</div>
      {!!item.administrations.length && (
        <ul className="mar-hist">{item.administrations.slice(0, 4).map((a, i) => (
          <li key={i} className={a.status}>{`${hm(a.givenAt)} · ${MAR_ST[a.status]} · ${a.givenBy || ''} · ${a.patientScanned && a.drugScanned ? 'بالمسح' : 'بدون مسح'}${a.note ? ` · ${a.note}` : ''}`}</li>
        ))}</ul>
      )}
      {canGive && (
        <div className="actions">
          {([['given', 'إعطاء'], ['held', 'تأجيل'], ['refused', 'رفض المريض']] as const).map(([s, l]) => <button key={s} className={`btn${s === 'given' ? ' btn-primary' : ''}`} type="button" onClick={() => setForm(s)}>{l}</button>)}
        </div>
      )}
      {form && (
        <form className="mar-form" onSubmit={submit} key={form}>
          {form === 'given' && <div className="field"><label htmlFor={`mar${item.id}d`}>امسح باركود الدواء</label><input id={`mar${item.id}d`} name="drug" autoComplete="off" autoFocus /></div>}
          <div className="field"><label htmlFor={`mar${item.id}n`}>{form === 'given' ? 'ملاحظة (مطلوبة عند الإعطاء بدون مسح)' : 'السبب'}</label><input id={`mar${item.id}n`} name="note" autoFocus={form !== 'given'} /></div>
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>{form === 'given' ? 'تأكيد الإعطاء' : 'تسجيل'}</button><button className="btn" type="button" onClick={() => setForm(null)}>إلغاء</button></div>
        </form>
      )}
    </div>
  );
}

/** Shown beside the bed board when no patient is open: the ward at a glance and the shift handover. */
function ShiftPanel({ beds, admissions, onOpen }: { beds: Bed[]; admissions: Admission[]; onOpen(id: number): void }) {
  const canNurse = hasRole('nurse', 'doctor', 'medical_director');
  const list = useLoad(() => api<Handover[]>('/handovers?limit=5'));
  const { busy, run } = useAction();
  const [writing, setWriting] = useState(false);
  const [shift, setShift] = useState(shiftNow);
  const [marks, setMarks] = useState<Record<number, 'stable' | 'watch'>>({});
  const f = fmt();
  const count = (st: string) => beds.filter((b) => b.status === st).length;
  const latest = list.data?.[0];
  const me = user()?.id;
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void run(async () => {
      await api('/handovers', {
        shift, summary: val(form, 'summary') || undefined,
        items: admissions.map((a) => ({ admissionId: a.id, status: marks[a.id] || 'stable', note: val(form, `n${a.id}`) }))
      });
      toast.success('تم تسليم الوردية');
      setWriting(false); setMarks({});
      await list.reload();
    });
  };
  const receive = (h: Handover) => void run(async () => {
    await api(`/handovers/${h.id}/acknowledge`, {});
    toast.success('تم استلام الوردية');
    await list.reload();
  });
  return (
    <div>
      <section className="panel">
        <div className="panel-title"><span>القسم الآن</span></div>
        <div className="ward-stats">
          {([['occupied', 'مشغول'], ['available', 'متاح'], ['cleaning', 'تنظيف'], ['maintenance', 'صيانة']] as const).map(([k, l]) => (
            <div key={k} className={`ward-stat ${k}`}><b>{f.num(count(k))}</b><span>{l}</span></div>
          ))}
        </div>
        <p className="muted">{lang() === 'en' ? 'Pick a patient from the bed board or the admissions list to give medicines and write notes.' : 'اختر مريضاً من خريطة الأسرّة أو قائمة الإقامات لإعطاء الأدوية وكتابة الملاحظات.'}</p>
      </section>

      <section className="panel" aria-labelledby="ho-title">
        <div className="panel-title"><span id="ho-title">تسليم الوردية</span>
          {canNurse && !writing && <button className="btn btn-sm btn-primary" type="button" onClick={() => setWriting(true)}>تسليم جديد</button>}</div>
        {writing ? (
          <form className="ho-form" onSubmit={submit}>
            <Segmented label="الوردية" value={shift} onChange={setShift} options={Object.entries(SHIFT) as Array<[string, string]>} />
            {!admissions.length && <p className="muted">لا توجد إقامات نشطة. اكتب ملخص الوردية فقط.</p>}
            {admissions.map((a) => (
              <fieldset key={a.id} className={`ho-patient${marks[a.id] === 'watch' ? ' watch' : ''}`}>
                <legend><bdi>{a.patientName}</bdi>{a.bedCode && <span className="muted">{` · ${a.bedCode}`}</span>}</legend>
                <label className="ho-watch"><input type="checkbox" checked={marks[a.id] === 'watch'} onChange={(e) => setMarks((m) => ({ ...m, [a.id]: e.target.checked ? 'watch' : 'stable' }))} /> يحتاج متابعة</label>
                <textarea name={`n${a.id}`} aria-label={`ملاحظة التسليم: ${a.patientName}`} rows={2} maxLength={1000} placeholder="الحالة، ما أُعطي، ما المطلوب في الوردية القادمة" />
              </fieldset>
            ))}
            <div className="field"><label htmlFor="ho-sum">ملخص القسم</label><textarea id="ho-sum" name="summary" rows={2} maxLength={2000} /></div>
            <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>تسليم</button><button className="btn" type="button" onClick={() => setWriting(false)}>إلغاء</button></div>
          </form>
        ) : list.error ? <p className="message error">{list.error.message}</p> : !list.data ? <div className="muted">جارٍ التحميل…</div> : !latest ? <div className="muted">لم تُسلَّم أي وردية بعد.</div> : (
          <div className="ho-card">
            <div className="ho-head">
              <strong>{shiftTitle(latest.shift)}</strong>
              <span className="muted"><bdi>{latest.createdByName || ''}</bdi>{` · ${f.relative(latest.createdAt)}`}</span>
            </div>
            {latest.summary && <p className="ho-summary" dir="auto">{latest.summary}</p>}
            <ul className="ho-items">
              {latest.items.map((i) => (
                <li key={i.admissionId} className={i.status}>
                  <button type="button" className="ho-name" onClick={() => onOpen(i.admissionId)}><bdi>{i.patientName}</bdi>{i.bed && <span className="muted">{` · ${i.bed}`}</span>}</button>
                  {i.status === 'watch' && <span className="ho-flag">يحتاج متابعة</span>}
                  {i.note && <div dir="auto">{i.note}</div>}
                </li>
              ))}
            </ul>
            {latest.acknowledgedAt
              ? <div className="ho-ack">{lang() === 'en' ? `Received by ${latest.acknowledgedByName || ''} · ${f.relative(latest.acknowledgedAt)}` : `استلمها ${latest.acknowledgedByName || ''} · ${f.relative(latest.acknowledgedAt)}`}</div>
              : canNurse && latest.createdBy !== me
                ? <div className="actions"><button className="btn btn-primary" type="button" disabled={busy} onClick={() => receive(latest)}>استلام الوردية</button></div>
                : <div className="ho-pending">بانتظار استلام الوردية التالية</div>}
          </div>
        )}
        {!writing && list.data && list.data.length > 1 && (
          <details className="ho-older"><summary>تسليمات سابقة</summary>
            <ul>{list.data.slice(1).map((h) => <li key={h.id}>{lang() === 'en' ? `${shiftTitle(h.shift)} · ${h.createdByName || ''} · ${f.dateTime(h.createdAt)} · ${h.items.length} patients${h.acknowledgedAt ? '' : ' · not received'}` : `${shiftTitle(h.shift)} · ${h.createdByName || ''} · ${f.dateTime(h.createdAt)} · ${h.items.length} مريض${h.acknowledgedAt ? '' : ' · لم تُستلم'}`}</li>)}</ul>
          </details>
        )}
      </section>
    </div>
  );
}

function AdmissionDetail({ id, services, onChanged, onClosed }: { id: number; services: Service[]; onChanged(): Promise<unknown>; onClosed(): void }) {
  const canDischarge = hasRole('doctor', 'medical_director', 'general_manager');
  const canNurse = hasRole('nurse', 'doctor', 'medical_director');
  const canReadRx = hasRole('nurse', 'doctor', 'medical_director', 'pharmacist');
  const canGive = hasRole('nurse');
  const d = useLoad(() => api<Admission>(`/admissions/${id}`), String(id));
  const notes = useLoad(() => api<Note[]>(`/admissions/${id}/notes`), String(id));
  const charges = useLoad(() => api<{ charges: WCharge[]; runningTotal: string | null }>(`/admissions/${id}/charges`), String(id));
  const mar = useLoad(async () => {
    if (!canReadRx || !d.data) return [] as MarItem[];
    const list = await api<Array<{ rxNumber: string; prescriberName?: string; items: Omit<MarItem, 'rx'>[] }>>(`/prescriptions/mar?patientId=${d.data.patientId}`);
    return list.flatMap((rx) => rx.items.map((i) => ({ ...i, rx })));
  }, `${id}-${d.data?.patientId}`);
  useLive('rx', () => void mar.reload());
  const { busy, run } = useAction();
  const [scan, setScan] = useState('');
  const [checked, setChecked] = useState('');
  const chargeable = services.filter((s) => s.category !== 'room');
  const [svc, setSvc] = useState('');
  const [ctype, setCtype] = useState('');
  const [qty, setQty] = useState('1');
  const [revenueTo, setRevenueTo] = useState<'doctor' | 'hospital'>('doctor');
  const [dtype, setDtype] = useState('discharge');
  const svcId = svc || String(chargeable[0]?.id ?? '');
  const chargeType = ctype || CHARGE_BY_CAT[services.find((s) => String(s.id) === svcId)?.category || ''] || 'service';
  const a = d.data;

  if (!a) return <section className="panel">{d.error ? <p className="message error">{d.error.message}</p> : <div className="muted">جارٍ التحميل…</div>}</section>;
  const scanOk = checked && (checked === String(a.mrn) || checked === String(a.patientId));

  const discharge = () => void run(async () => {
    const v = await ask({ title: 'اعتماد الخروج', saveLabel: 'اعتماد الخروج', fields: [{ name: 'reason', label: 'سبب/ملخص الخروج', type: 'textarea', required: true, maxLength: 500, value: 'تحسن الحالة' }] });
    if (!v) return;
    const out = await api<{ finalInvoice?: { invoiceNumber: string; total?: string }; billingWarning?: string }>(`/admissions/${id}/discharge`, { reason: v.reason.trim(), type: dtype });
    toast.success(out.finalInvoice ? `تم اعتماد الخروج وإرسال الفاتورة النهائية ${out.finalInvoice.invoiceNumber}${out.finalInvoice.total ? ` (${out.finalInvoice.total})` : ''} للخزنة` : `تم اعتماد الخروج وتحويل السرير للتنظيف — ${out.billingWarning || 'لا توجد رسوم'}`);
    onClosed();
    await onChanged();
  });
  const addCharge = () => void run(async () => {
    const quantity = Number(qty);
    if (!Number.isInteger(quantity) || quantity < 1) throw new Error('الكمية غير صحيحة');
    await api(`/admissions/${id}/charges`, { serviceId: Number(svcId), quantity, chargeType, revenueTo });
    await charges.reload();
  });
  const addNote = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      if (!val(f, 'note')) throw new Error('اكتب الملاحظة');
      const vitals: Record<string, string | number> = {};
      if (val(f, 'temp')) vitals.temp = val(f, 'temp');
      if (val(f, 'bp')) vitals.bp = val(f, 'bp');
      if (val(f, 'pulse')) vitals.pulse = Number(val(f, 'pulse'));
      if (val(f, 'spo2')) vitals.spo2 = Number(val(f, 'spo2'));
      await api(`/admissions/${id}/notes`, { note: val(f, 'note'), vitals });
      toast.success('تم حفظ ملاحظة التمريض');
      form.reset();
      await notes.reload();
    });
  };

  return (
    <div>
      <section className="panel">
        <div className="panel-title"><span>{`${a.patientName} · ${a.mrn}`}</span></div>
        <div className="muted">{`${a.bedCode || ''} · ${a.ward || ''} · ${dt(a.admittedAt)} · ${a.doctorName || ''}`}</div>
        {!!a.allergies?.length && <div className="allergy">{`حساسية: ${a.allergies.join('، ')}`}</div>}
        <div className="actions">
          <select aria-label="نوع القرار" value={dtype} onChange={(e) => setDtype(e.target.value)} data-no-search><option value="discharge">خروج</option><option value="transfer">طلب تحويل</option></select>
          <button className="btn" type="button" disabled={busy || !canDischarge} onClick={discharge}>اعتماد وإرسال الحساب للخزنة</button>
        </div>
      </section>

      {canReadRx && (
        <section className="panel" aria-labelledby="mar-title">
          <div className="panel-title"><span id="mar-title">إعطاء الأدوية</span>
            <ExportButtons title="إعطاء الأدوية" subtitle={`${a.patientName} · ${a.mrn}`} rows={mar.data} columns={[
              { label: 'الدواء', value: (it) => it.drugName }, { label: 'الجرعة', value: (it) => it.doseText }, { label: 'الطريقة', tr: true, value: (it) => (it.route ? ROUTE[it.route] || it.route : '') },
              { label: 'مرات يومياً', type: 'number', value: (it) => it.timesPerDay }, { label: 'تعليمات', value: (it) => it.instructions },
              { label: 'آخر إعطاء', value: (it) => (it.administrations[0] ? `${MAR_ST[it.administrations[0].status] || it.administrations[0].status} · ${dt(it.administrations[0].givenAt)}${it.administrations[0].givenBy ? ` · ${it.administrations[0].givenBy}` : ''}` : '') }
            ]} /><button className="btn btn-sm" type="button" onClick={() => void mar.reload()}>تحديث</button></div>
          <div className="field mar-scan">
            <label htmlFor="mar-scan">امسح سوار المريض</label>
            <input id="mar-scan" autoComplete="off" placeholder="رقم الملف من السوار" value={scan} onChange={(e) => setScan(e.target.value)}
              onBlur={() => setChecked(scan.trim())} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setChecked(scan.trim()); } }} />
            <div role="status">{checked && <div className={`mar-state ${scanOk ? 'ok' : 'bad'}`}>{scanOk ? `تم التحقق من هوية المريض: ${a.patientName}` : 'السوار لا يطابق المريض المفتوح. توقف وتحقق من هوية المريض'}</div>}</div>
          </div>
          <div className="mar-list">
            {mar.error ? <p className="message error">{mar.error.message}</p> : !mar.data ? <div className="muted">…</div> : !mar.data.length ? <div className="muted">لا أدوية موصوفة نشطة لهذا المريض</div>
              : mar.data.map((it) => <MarItemCard key={it.id} item={it} canGive={canGive} patientScan={scan.trim()} onDone={mar.reload} />)}
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-title"><span>الرسوم التراكمية</span>
          <ExportButtons title="الرسوم التراكمية" subtitle={`${a.patientName} · ${a.mrn}`} rows={charges.data?.charges} columns={[
            { label: 'التاريخ', value: (c) => (c.chargeDate ? String(c.chargeDate).slice(0, 10) : '') }, { label: 'الخدمة', value: (c) => c.serviceName },
            { label: 'الكمية', type: 'number', value: (c) => c.quantity },
            ...(charges.data?.runningTotal != null ? [{ label: 'القيمة', type: 'money' as const, total: true, value: (c: WCharge) => c.lineTotal }] : []),
            { label: 'الحالة', tr: true, value: (c) => (c.invoiceId ? 'أُرسلت للخزنة' : '') }
          ]} /></div>
        <div className="row3">
          <div className="field"><label htmlFor="w-ct">نوع الرسم</label><select id="w-ct" value={chargeType} onChange={(e) => setCtype(e.target.value)} data-no-search>{CHARGE_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          <div className="field"><label htmlFor="w-svc">خدمة/دواء/مستهلك</label><select id="w-svc" value={svcId} onChange={(e) => { setSvc(e.target.value); setCtype(''); }}>{chargeable.map((s) => <option key={s.id} value={s.id}>{withPrice(s.nameAr, s.price)}</option>)}</select></div>
          <div className="field"><label htmlFor="w-qty">الكمية</label><input id="w-qty" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></div>
        </div>
        <div className="field"><label htmlFor="w-rev">الإيراد على</label><select id="w-rev" value={revenueTo} onChange={(e) => setRevenueTo(e.target.value as 'doctor' | 'hospital')} data-no-search><option value="doctor">الطبيب المعالج (نصيبه حسب النسبة)</option><option value="hospital">الإدارة (بدون نصيب طبيب)</option></select></div>
        <div className="actions"><button className="btn" type="button" disabled={busy} onClick={addCharge}>إضافة رسم</button></div>
        <div className="muted charges">
          {charges.data?.charges.map((c, i) => <div key={i}>{`${c.chargeDate ? String(c.chargeDate).slice(0, 10) : ''} · `}<bdi>{c.serviceName}</bdi>{` × ${c.quantity}${c.lineTotal != null ? ` = ${c.lineTotal}` : ''}`}{c.revenueTo === 'hospital' && <span className="muted"> · الإدارة</span>}{c.invoiceId && <span className="sent"> · أُرسلت للخزنة</span>}</div>)}
          {charges.data?.runningTotal != null && <strong>{`الإجمالي التراكمي: ${charges.data.runningTotal}`}</strong>}
        </div>
      </section>

      <section className="panel">
        <div className="panel-title"><span>ملاحظات التمريض</span>
          <ExportButtons title="ملاحظات التمريض" subtitle={`${a.patientName} · ${a.mrn}`} rows={notes.data} columns={[
            { label: 'الوقت', value: (n) => dt(n.createdAt) }, { label: 'الممرض', value: (n) => n.nurseName }, { label: 'الملاحظة', value: (n) => n.note },
            { label: 'حرارة', value: (n) => n.vitals?.temp }, { label: 'ضغط', value: (n) => n.vitals?.bp }, { label: 'نبض', type: 'number', value: (n) => n.vitals?.pulse },
            { label: 'أكسجين %', type: 'number', value: (n) => n.vitals?.spo2 }
          ]} /></div>
        {!notes.data ? <div className="muted">…</div> : !notes.data.length ? <div className="muted">لا توجد ملاحظات</div> : notes.data.map((n, i) => {
          const v = n.vitals || {};
          const parts = [v.temp && `حرارة ${v.temp}`, v.bp && `ضغط ${v.bp}`, v.pulse && `نبض ${v.pulse}`, v.spo2 && `أكسجين ${v.spo2}%`].filter((x): x is string => !!x);
          return (
            <div className="note" key={i}>
              <div className="head">{`${n.nurseName || 'تمريض'} · ${dt(n.createdAt)}`}</div>
              <div>{n.note}</div>
              {!!parts.length && <div className="muted">{parts.map((p, j) => <span key={p}>{j > 0 && ' · '}<span>{p}</span></span>)}</div>}
            </div>
          );
        })}
        <form onSubmit={addNote}>
          <div className="field note-field"><label htmlFor="w-note">ملاحظة جديدة</label><input id="w-note" name="note" /></div>
          <div className="row2">
            <div className="field"><label htmlFor="w-temp">الحرارة</label><input id="w-temp" name="temp" inputMode="decimal" /></div>
            <div className="field"><label htmlFor="w-bp">ضغط الدم</label><input id="w-bp" name="bp" placeholder="120/80" /></div>
          </div>
          <div className="row2">
            <div className="field"><label htmlFor="w-pulse">النبض</label><input id="w-pulse" name="pulse" inputMode="numeric" /></div>
            <div className="field"><label htmlFor="w-spo2">الأكسجين %</label><input id="w-spo2" name="spo2" inputMode="numeric" /></div>
          </div>
          <div className="actions"><button className="btn" type="submit" disabled={busy || !canNurse}>حفظ الملاحظة</button></div>
        </form>
      </section>
    </div>
  );
}

export function Screen() {
  const canAdmit = hasRole('doctor', 'medical_director', 'general_manager');
  const data = useLoad(async () => {
    const [beds, admissions, done] = await Promise.all([api<Bed[]>('/beds'), api<Admission[]>('/admissions?status=active'), canAdmit ? api<Admission[]>('/admissions?status=discharged') : Promise.resolve([])]);
    return { beds, admissions, unbilled: done.filter((a) => !a.finalInvoiceId) };
  });
  const catalog = useLoad(async () => ({ services: await api<Service[]>('/services').catch(() => [] as Service[]), doctors: await api<Array<{ id: number; fullName: string; specialties?: string[] }>>('/hr/doctors').catch(() => []) }));
  useLive(['beds', 'billing'], () => void data.reload());
  const { busy, run } = useAction();
  const [current, setCurrent] = useState<number | null>(null);
  const [patient, setPatient] = useState<PatientHit | null>(null);
  const [unit, setUnit] = useState('inpatient');
  const [formKey, setFormKey] = useState(0);
  const services = catalog.data?.services || [];
  const beds = data.data?.beds || [];
  const admissions = data.data?.admissions || [];

  const bedAction = (bed: Bed) => void run(async () => {
    if (bed.status === 'cleaning' || bed.status === 'maintenance') {
      await api(`/beds/${bed.id}/status`, { status: 'available' });
      toast.success(bed.status === 'cleaning' ? `السرير ${bed.code} أصبح متاحاً` : `السرير ${bed.code} عاد للخدمة`);
    } else if (bed.status === 'available') {
      if (!(await confirmDialog('صيانة السرير', `تحويل السرير ${bed.code} إلى صيانة؟`, 'تحويل'))) return;
      await api(`/beds/${bed.id}/status`, { status: 'maintenance' });
      toast.success(`السرير ${bed.code} تحت الصيانة`);
    } else if (bed.status === 'occupied' && bed.currentAdmissionId) {
      setCurrent(bed.currentAdmissionId);
      return;
    } else return;
    await data.reload();
  });
  const editAdmission = (a: Admission) => void run(async () => {
    const done = await editRecord({ title: 'تعديل بيانات الإقامة', values: a, fields: [{ key: 'diagnosis', label: 'التشخيص', type: 'textarea' }, { key: 'ward', label: 'القسم / الجناح', maxLength: 50 }], save: (p) => patch(`/admissions/${a.id}`, p) });
    if (done) { toast.success('تم تعديل الإقامة'); await data.reload(); }
  });
  const sendInvoice = (a: Admission) => void run(async () => {
    const inv = await api<{ invoiceNumber: string; total?: string }>(`/admissions/${a.id}/final-invoice`, {});
    toast.success(`أُرسلت الفاتورة ${inv.invoiceNumber}${inv.total ? ` (${inv.total})` : ''} للخزنة`);
    await data.reload();
  });
  const admit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      if (!patient) throw new Error('اختر المريض أولاً');
      if (!Number(val(f, 'bed'))) throw new Error('اختر السرير');
      if (!val(f, 'doctor')) throw new Error('اختر الطبيب المعالج');
      await api('/admissions', {
        patientId: patient.id, bedId: Number(val(f, 'bed')), diagnosis: val(f, 'diagnosis'),
        roomServiceId: val(f, 'room') ? Number(val(f, 'room')) : undefined, nursingServiceId: val(f, 'nursing') ? Number(val(f, 'nursing')) : undefined,
        admissionSource: val(f, 'source'), doctorEmployeeId: Number(val(f, 'doctor'))
      });
      toast.success('تم تسجيل الإدخال');
      setPatient(null); setFormKey((k) => k + 1);
      await data.reload();
    });
  };
  const freeBeds = beds.filter((b) => ['available', 'reserved'].includes(b.status) && (b.unitType || 'inpatient') === unit);

  return (
    <>
      <div className="page-header page-header-row"><h1 className="page-title">الأقسام الداخلية</h1><button className="btn" type="button" onClick={() => window.print()}>طباعة</button></div>
      {data.error && <p className="message error" role="alert">{data.error.message}</p>}
      <div className="ward-grid">
        <div>
          <section className="panel">
            <div className="panel-title"><span>خريطة الأسرّة</span>
              <ExportButtons title="خريطة الأسرّة" rows={beds} columns={[
                { label: 'السرير', value: (b) => b.code }, { label: 'المبنى', value: (b) => b.building }, { label: 'الدور', value: (b) => b.floor },
                { label: 'الغرفة', value: (b) => b.room }, { label: 'القسم', value: (b) => b.ward }, { label: 'الحالة', tr: true, value: (b) => STATUS[b.status] || b.status },
                { label: 'المريض', value: (b) => b.patientName }
              ]} /><button className="btn btn-sm" type="button" disabled={busy} onClick={() => void data.reload()}>تحديث</button>
              {hasRole('general_manager') && <a className="btn btn-sm" href="../settings/#beds">إضافة وتعديل الأسرّة</a>}</div>
            {!data.data ? <div className="muted">جارٍ التحميل…</div> : <BedBoard beds={beds} onBed={bedAction} />}
          </section>
          <section className="panel">
            <div className="panel-title"><span>الإقامات النشطة</span>
              <ExportButtons title="الإقامات النشطة" rows={admissions} columns={[
                { label: 'المريض', value: (x) => x.patientName }, { label: 'الرقم الطبي', value: (x) => x.mrn }, { label: 'السرير', value: (x) => x.bedCode },
                { label: 'القسم', value: (x) => x.ward }, { label: 'الطبيب المعالج', value: (x) => x.doctorName }, { label: 'التشخيص', value: (x) => x.diagnosis },
                { label: 'تاريخ الدخول', value: (x) => dt(x.admittedAt) }
              ]} /></div>
            {!data.data ? <div className="muted">—</div> : !admissions.length ? <div className="muted">لا توجد إقامات نشطة</div> : admissions.map((a) => (
              <div key={a.id} className={`adm${current === a.id ? ' active' : ''}`} role="button" tabIndex={0} onClick={() => setCurrent(a.id)} onKeyDown={(e) => { if (e.key === 'Enter') setCurrent(a.id); }}>
                <div className="grow">
                  <div className="name">{`${a.patientName} · ${a.mrn}`}</div>
                  <div className="muted">{`${a.bedCode || ''} · ${a.ward || ''} · ${a.doctorName || 'بدون طبيب معالج'}`}</div>
                </div>
                <button className="btn btn-sm" type="button" onClick={(e) => { e.stopPropagation(); editAdmission(a); }}>تعديل</button>
              </div>
            ))}
          </section>
          {!!data.data?.unbilled.length && (
            <section className="panel">
              <div className="panel-title"><span>خرجوا ولم يرسل حسابهم</span>
                <ExportButtons title="خرجوا ولم يرسل حسابهم" rows={data.data.unbilled} columns={[
                  { label: 'المريض', value: (x) => x.patientName }, { label: 'الرقم الطبي', value: (x) => x.mrn }, { label: 'القسم', value: (x) => x.ward },
                  { label: 'الطبيب المعالج', value: (x) => x.doctorName }, { label: 'تاريخ الدخول', value: (x) => dt(x.admittedAt) }
                ]} /></div>
              {data.data.unbilled.map((a) => (
                <div key={a.id} className="adm"><div className="grow name">{`${a.patientName} · ${a.mrn}`}</div><button className="btn btn-sm" type="button" disabled={busy} onClick={() => sendInvoice(a)}>إرسال للخزنة</button></div>
              ))}
            </section>
          )}
          <section className="panel">
            <div className="panel-title"><span>إدخال مريض</span></div>
            <form onSubmit={admit} key={formKey}>
              <PatientPicker label="بحث عن مريض (اسم أو MRN أو هاتف)" value={patient} onChange={setPatient} />
              <div className="row2">
                <div className="field"><label htmlFor="w-src">مصدر الدخول</label><select id="w-src" name="source" data-no-search><option value="clinic">العيادات الخارجية</option><option value="emergency">الطوارئ</option><option value="transfer">تحويل</option><option value="direct">دخول مباشر</option></select></div>
                <div className="field"><label htmlFor="w-unit">القسم</label><select id="w-unit" value={unit} onChange={(e) => setUnit(e.target.value)} data-no-search><option value="inpatient">جناح داخلي</option><option value="icu">عناية مركزة</option><option value="intermediate">عناية متوسطة</option><option value="nursery">حضانة</option><option value="dialysis">غسيل كلى</option></select></div>
              </div>
              <div className="field"><label htmlFor="w-doc">الطبيب المعالج</label><select id="w-doc" name="doctor"><option value="">— اختر الطبيب —</option>{catalog.data?.doctors.map((d) => <option key={d.id} value={d.id}>{d.specialties?.length ? `${d.fullName} · ${d.specialties.join('، ')}` : d.fullName}</option>)}</select>
                {catalog.data && !catalog.data.doctors.length && <p className="list-meta">لا أطباء مسجلين. أضف الأطباء من شاشة الموارد البشرية.</p>}</div>
              <div className="row2">
                <div className="field"><label htmlFor="w-bed">السرير</label><select id="w-bed" name="bed"><option value="">— اختر سريراً —</option>{freeBeds.map((b) => <option key={b.id} value={b.id}>{[b.code, b.ward, named(b.floor) ? b.floor : '', named(b.room) ? b.room : ''].filter(Boolean).join(' · ')}</option>)}</select></div>
                <div className="field"><label htmlFor="w-dx">التشخيص</label><input id="w-dx" name="diagnosis" /></div>
              </div>
              <div className="row2">
                <div className="field"><label htmlFor="w-room">رسم الغرفة اليومي</label><select id="w-room" name="room"><option value="">بدون رسم يومي</option>{services.filter((s) => s.category === 'room').map((s) => <option key={s.id} value={s.id}>{withPrice(s.nameAr, s.price)}</option>)}</select></div>
                <div className="field"><label htmlFor="w-nurs">رسم التمريض اليومي</label><select id="w-nurs" name="nursing"><option value="">بدون رسم يومي</option>{services.filter((s) => s.category === 'nursing').map((s) => <option key={s.id} value={s.id}>{withPrice(s.nameAr, s.price)}</option>)}</select></div>
              </div>
              <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy || !canAdmit}>تسجيل الإدخال</button></div>
            </form>
          </section>
        </div>
        {current ? <AdmissionDetail key={current} id={current} services={services} onChanged={data.reload} onClosed={() => setCurrent(null)} />
          : data.data && <ShiftPanel beds={beds} admissions={admissions} onOpen={setCurrent} />}
      </div>
    </>
  );
}
