import { useState, type ReactNode } from 'react';
import { useAction, useLoad } from '../../lib/hooks';
import { ExportButtons } from '../../components/ExportButtons';
import { amountField, api, ask, toast } from '../../lib/legacy';
import { DoctorSelect, autoDoctor, doctorBody, doctorName, type DoctorBook } from './Doctors';
import { ER_STATUS, money, type DraftLine, type Patient, type Service } from './shared';

type Ticket = { id: number; ticketNumber: string; patientName?: string; status: string; doctorName?: string | null; doctorSpecialty?: string | null; doctorId?: number | null; doctorEmployeeId?: number | null };
const ER_SPECIALTY = 'طوارئ';
type Charges = { charges: Array<{ id: number; serviceName: string; quantity: number; lineTotal: string | number; invoiceId?: number | null }>; runningTotal: string | number };

function addCharge(services: Service[], ticketId: number, serviceId: number, quantity: number, price: number | string | null) {
  const category = services.find((x) => x.id === serviceId)?.category;
  return api(`/er/tickets/${ticketId}/charges`, {
    serviceId, quantity, chargeType: category === 'lab' || category === 'radiology' ? category : 'service',
    ...(price ? { unitPrice: String(price) } : {})
  });
}

type FormProps = {
  children?: ReactNode; active: boolean; patient: Patient | null; draft: DraftLine[]; services: Service[]; book: DoctorBook;
  onDone(o: { failedTicketId?: number }): Promise<void>;
};

/** Opens an ER ticket; services already in the draft are charged and sent to the cashier at once. */
export function ErForm({ children, active, patient, draft, services, book, onDone }: FormProps) {
  const [triage, setTriage] = useState<number | null>(null);
  const [complaint, setComplaint] = useState('');
  const [companion, setCompanion] = useState('');
  const [unknown, setUnknown] = useState('');
  const [spec, setSpec] = useState('');
  const [picked, setDoctor] = useState('');
  const act = useAction();
  const specs = book.specialties.includes(ER_SPECIALTY) ? book.specialties : [ER_SPECIALTY, ...book.specialties];
  const specialty = spec || ER_SPECIALTY;
  // Until reception picks one, the specialty's only doctor on shift now is the choice
  const doctor = picked || autoDoctor(book, specialty) || '';

  async function send() {
    const text = complaint.trim();
    if (!text) throw new Error('الشكوى الرئيسية مطلوبة');
    if (!doctor) { document.getElementById('erDoctor')?.focus(); throw new Error('اختر طبيب الطوارئ المسؤول عن الحالة'); }
    let target = patient;
    if (!target) {
      if (!unknown) throw new Error('اختر مريضاً أو فعّل «مريض مجهول»');
      const t = new Date().toLocaleTimeString('en-GB');
      target = await api<Patient>('/patients', { fullName: `مريض مجهول ${t}`, phone: '00000000000', confirmNotDuplicate: true });
    }
    if (draft.some((d) => d.open)) throw new Error('خدمة «سعر الطبيب» لا تضاف على حالة طوارئ، فعّل لها «قيمة متغيرة» من قائمة الأسعار');
    const body: Record<string, unknown> = { patientId: target.id, complaint: text, ...doctorBody(doctor, specialty) };
    if (triage) body.triageLevel = triage;
    if (companion.trim()) body.companionName = companion.trim();
    const t = await api<Ticket>('/er/tickets', body);
    let sent = '';
    let failedTicketId: number | undefined;
    if (draft.length) {
      try {
        for (const d of draft) await addCharge(services, t.id, d.serviceId, d.quantity, d.variable ? d.price : null);
        const inv = await api<{ invoiceNumber: string; total: number }>(`/er/tickets/${t.id}/payment-request`, {});
        sent = ` · أُرسلت للخزنة ${inv.invoiceNumber} · ${money(inv.total)}`;
      } catch (e) {
        failedTicketId = t.id;
        toast.error(`فُتحت الحالة ${t.ticketNumber} لكن الخدمات لم تُرسل: ${(e as Error).message}`);
      }
    }
    toast.success(`تم فتح حالة طوارئ ${t.ticketNumber || ''} · ${target.fullName} · ${doctorName(book, doctor)}${sent}`);
    setComplaint(''); setCompanion(''); setUnknown(''); setTriage(null); setDoctor('');
    await onDone({ failedTicketId });
  }

  return (
    <>
      <form className="box-section" id="erForm" hidden={!active} onSubmit={(e) => { e.preventDefault(); act.run(send); }}>
        <span className="muted" id="triageLabel">درجة الفرز (1 الأخطر ← 5 الأخف)</span>
        <div className="triage" role="group" aria-labelledby="triageLabel">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" className={`t${n}`} aria-pressed={triage === n} onClick={() => setTriage(triage === n ? null : n)}>{n}</button>
          ))}
        </div>
        <div className="field-row">
          <div className="field"><label htmlFor="erSpecialty">التخصص *</label>
            <select id="erSpecialty" value={specialty} onChange={(e) => { setSpec(e.target.value); setDoctor(''); }}>
              {specs.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <DoctorSelect id="erDoctor" label="الطبيب المسؤول" required book={book} specialty={specialty} value={doctor} onChange={setDoctor} />
        </div>
        <div className="field"><label htmlFor="erComplaint">الشكوى الرئيسية *</label><input id="erComplaint" maxLength={2000} value={complaint} onChange={(e) => setComplaint(e.target.value)} /></div>
        <div className="field-row">
          <div className="field"><label htmlFor="erCompanion">اسم المرافق</label><input id="erCompanion" maxLength={160} value={companion} onChange={(e) => setCompanion(e.target.value)} /></div>
          <div className="field"><label htmlFor="erUnknown">مريض مجهول (بدون اختيار مريض)</label>
            <select id="erUnknown" value={unknown} onChange={(e) => setUnknown(e.target.value)}>
              <option value="">لا، المريض مختار فوق</option><option value="1">نعم، سجّله كمجهول</option>
            </select>
          </div>
        </div>
      </form>
      {active && children}
      {active && (
        <div className="actions confirm-bar">
          <div className="send-check" aria-live="polite">
            <div><span className="muted">المريض</span> <b dir="auto" translate="no">{patient?.fullName || (unknown ? 'مريض مجهول' : 'لم يُختر بعد')}</b></div>
            <div><span className="muted">الطبيب</span> {doctor ? <b translate="no">{doctorName(book, doctor)} · {specialty}</b> : <span className="warn-text">لم يُحدد بعد <kbd>Alt+D</kbd></span>}</div>
          </div>
          <button className="btn btn-primary" type="submit" form="erForm" disabled={act.busy}>تسجيل حالة طوارئ</button>
        </div>
      )}
    </>
  );
}

function CaseBody({ ticket, services, onSent }: { ticket: Ticket; services: Service[]; onSent(): Promise<void> }) {
  const { data, reload } = useLoad(() => api<Charges>(`/er/tickets/${ticket.id}/charges`));
  const [serviceId, setServiceId] = useState('');
  const [qty, setQty] = useState('1');
  const act = useAction();
  if (!data) return <div className="muted">…</div>;
  const pending = data.charges.filter((c) => !c.invoiceId);
  const active = services.filter((sv) => sv.isActive !== false);
  return (
    <div>
      {data.charges.map((c) => (
        <div key={c.id}>{c.serviceName} × <bdi>{c.quantity}</bdi> = <bdi>{c.lineTotal}</bdi>{c.invoiceId ? ' · أُرسلت للخزنة' : ' · لم تُرسل بعد'}</div>
      ))}
      <strong>الإجمالي: <bdi>{data.runningTotal}</bdi></strong>
      <div className="field-row er-add">
        <select aria-label="الخدمة" value={serviceId || String(active[0]?.id ?? '')} onChange={(e) => setServiceId(e.target.value)}>
          {active.map((sv) => <option key={sv.id} value={sv.id}>{`${sv.nameAr} — ${sv.price}`}</option>)}
        </select>
        <input type="number" min="1" className="qty-input" aria-label="الكمية" value={qty} onChange={(e) => setQty(e.target.value)} />
        <button className="btn" type="button" disabled={act.busy} onClick={() => act.run(async () => {
          const sid = Number(serviceId || active[0]?.id);
          const quantity = Number(qty);
          if (!sid) throw new Error('اختر الخدمة');
          if (!Number.isInteger(quantity) || quantity < 1) throw new Error('الكمية غير صحيحة');
          const svc = services.find((x) => x.id === sid);
          let price: string | null = null;
          if (svc?.priceMode === 'variable') {
            const vals = await ask({ title: `قيمة ${svc.nameAr}`, saveLabel: 'إضافة', fields: [amountField('القيمة (ج.م)', Number(svc.price).toFixed(2))] });
            if (!vals) return;
            price = vals.amount;
          }
          await addCharge(services, ticket.id, sid, quantity, price);
          await reload();
        })}>إضافة خدمة</button>
        <button className="btn btn-primary" type="button" disabled={act.busy || !pending.length} onClick={() => act.run(async () => {
          const inv = await api<{ invoiceNumber: string; total: number }>(`/er/tickets/${ticket.id}/payment-request`, {});
          toast.success(`أُرسل للخزنة ${inv.invoiceNumber} · ${money(inv.total)}`);
          await Promise.all([reload(), onSent()]);
        })}>{pending.length ? `تحويل للخزنة (${pending.length} بند جديد)` : 'تحويل للخزنة'}</button>
      </div>
    </div>
  );
}

/** Open ER cases: add services any time (even after payment) and send only the new items to the cashier. */
export function ErCases({ book, services, version, open, setOpen, onSent }: { book: DoctorBook; services: Service[]; version: number; open: Set<number>; setOpen(fn: (s: Set<number>) => Set<number>): void; onSent(): Promise<void> }) {
  const [recent, setRecent] = useState(false);
  const [changed, setChanged] = useState(0);
  const { data } = useLoad(() => api<Ticket[]>(`/er/tickets?status=${recent ? 'recent' : 'active'}`).catch(() => []), `${recent}|${version}|${changed}`);
  const act = useAction();
  /** Hand an open case to another doctor (shift change, referral to a specialty). */
  async function changeDoctor(t: Ticket) {
    const specs = book.specialties.includes(ER_SPECIALTY) ? book.specialties : [ER_SPECIALTY, ...book.specialties];
    const current = t.doctorEmployeeId ? `employee:${t.doctorEmployeeId}` : t.doctorId ? `user:${t.doctorId}` : '';
    const vals = await ask({
      title: `طبيب الحالة ${t.ticketNumber}`, saveLabel: 'حفظ',
      fields: [
        { name: 'specialty', label: 'التخصص', type: 'select', required: true, options: specs.map((s): [string, string] => [s, s]), value: t.doctorSpecialty || ER_SPECIALTY },
        { name: 'doctor', label: 'الطبيب', type: 'select', required: true, value: current,
          options: [['', 'اختر الطبيب'], ...book.doctors.map((d): [string, string] => [d.key, d.specialties.length ? `${d.fullName} — ${d.specialties.join('، ')}` : d.fullName])] }
      ]
    });
    if (!vals) return;
    if (!vals.doctor) throw new Error('اختر الطبيب');
    await api(`/er/tickets/${t.id}`, doctorBody(vals.doctor, vals.specialty), { method: 'PATCH' });
    toast.success(`الحالة ${t.ticketNumber} مع ${doctorName(book, vals.doctor)}`);
    setChanged((n) => n + 1);
  }
  const toggle = (id: number) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <div className="box-section">
      <div className="panel-title"><span>حالات الطوارئ المفتوحة</span>
        <ExportButtons title={recent ? 'حالات الطوارئ خلال 3 أيام' : 'حالات الطوارئ المفتوحة'} rows={data} columns={[
          { label: 'التذكرة', value: (t) => t.ticketNumber }, { label: 'المريض', value: (t) => t.patientName }, { label: 'الطبيب', value: (t) => t.doctorName }, { label: 'التخصص', value: (t) => t.doctorSpecialty }, { label: 'الحالة', tr: true, value: (t) => ER_STATUS[t.status] || t.status }
        ]} />
        <label className="muted"><input type="checkbox" className="inline-check" checked={recent} onChange={(e) => setRecent(e.target.checked)} /> أظهر المغلقة خلال 3 أيام</label>
      </div>
      <div>
        {!data ? <div className="muted">…</div> : !data.length ? <div className="muted">لا توجد حالات</div> : data.map((t) => (
          <div className="box-section" key={t.id}>
            <div className="panel-title">
              <div>
                <b dir="auto"><span translate="no">{t.patientName || ''}</span> · <bdi>{t.ticketNumber}</bdi> · {ER_STATUS[t.status] || t.status}</b>
                <div className="muted">{t.doctorName ? <><span translate="no">{t.doctorName}</span>{t.doctorSpecialty ? ` · ${t.doctorSpecialty}` : ''}</> : <span className="warn-text">لم يُحدد الطبيب</span>}</div>
              </div>
              <button type="button" className="btn btn-ghost" disabled={act.busy} onClick={() => act.run(() => changeDoctor(t))}>{t.doctorName ? 'تغيير الطبيب' : 'تحديد الطبيب'}</button>
              <button type="button" className="btn" aria-expanded={open.has(t.id)} onClick={() => toggle(t.id)}>{open.has(t.id) ? 'إخفاء' : 'الخدمات'}</button>
            </div>
            {open.has(t.id) && <CaseBody ticket={t} services={services} onSent={onSent} />}
          </div>
        ))}
      </div>
    </div>
  );
}
