import { useAction } from '../../lib/hooks';
import { ExportButtons } from '../../components/ExportButtons';
import { api, ask, formDialog, newKey, print, reasonField, toast } from '../../lib/legacy';
import { APPT_STATUS, INV_STATUS, clock, loadProviders, money, stamp, type Appointment, type Invoice, type OpenVisit } from './shared';

export type Pane = 'queue' | 'appts' | 'inv' | 'online';
type Online = { id: number; fullName: string; phone?: string; specialty?: string };

/** A button with its own busy state, so one slow row does not lock the others. */
function Act({ label, primary, title, onRun }: { label: string; primary?: boolean; title?: string; onRun(): Promise<unknown> }) {
  const { busy, run } = useAction();
  return (
    <button className={`btn${primary ? ' btn-primary' : ''}`} type="button" title={title} disabled={busy} aria-busy={busy || undefined} onClick={() => run(onRun)}>{label}</button>
  );
}

const Empty = ({ text }: { text: string }) => <div className="muted">{text}</div>;

function Queue({ visits, reload }: { visits: OpenVisit[] | undefined; reload(): Promise<void> }) {
  const cols: Array<[string, string]> = [['waiting', 'ينتظر'], ['called', 'في العيادة'], ['in_service', 'قيد الخدمة']];
  return (
    <>
      <div className="pane-tools">
        <ExportButtons title="طابور العيادات" rows={visits} columns={[
          { label: 'الدور', type: 'number', value: (v) => v.queueNumber }, { label: 'المريض', value: (v) => v.patientName }, { label: 'التخصص', value: (v) => v.specialty },
          { label: 'الحالة', tr: true, value: (v) => cols.find(([k]) => k === v.queueStatus)?.[1] || v.queueStatus }, { label: 'وقت الفتح', value: (v) => stamp(v.openedAt) }
        ]} />
        <Act label="تحديث" onRun={reload} />
      </div>
      <div className="qboard">
        {!visits ? <Empty text="—" /> : cols.map(([key, label]) => {
          const rows = visits.filter((v) => v.queueStatus === key);
          return (
            <div key={key}>
              <h4><span>{label}</span><span className="qcount">{rows.length}</span></h4>
              {!rows.length && <div className="qempty">لا يوجد</div>}
              {rows.slice(0, 8).map((v) => (
                <div className="qcard" key={v.id}>
                  <span className="qavatar" aria-hidden="true">{String(v.patientName || '?').trim().charAt(0) || '?'}</span>
                  <div className="qmeta">
                    <b dir="auto" translate="no">{v.patientName || ''}</b>
                    <div className="muted">{v.specialty || ''}{v.queueNumber ? <> · دور <bdi>{v.queueNumber}</bdi></> : null}</div>
                  </div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </>
  );
}

function apptParts(iso: string) {
  const d = new Date(iso);
  return { date: d.toLocaleDateString('en-CA'), time: d.toTimeString().slice(0, 5) };
}

export function printQueueTicket(r: { patientName?: string; patientMrn?: string; specialty?: string; doctorName?: string; queueNumber?: unknown; visitNumber?: unknown }) {
  print('printSlip', {
    title: 'تذكرة دور', big: r.queueNumber,
    rows: [['المريض', r.patientName], ['الرقم الطبي', r.patientMrn], ['العيادة', r.specialty], ['الطبيب', r.doctorName], ['رقم الزيارة', r.visitNumber]],
    note: 'انتظر النداء على رقمك'
  });
}

function printAppointment(a: Appointment) {
  const { date, time } = apptParts(a.scheduledAt);
  print('printSlip', {
    title: 'تأكيد حجز موعد',
    rows: [['المريض', a.patientName], ['الرقم الطبي', a.patientMrn], ['التخصص', a.specialty], ['الطبيب', a.doctorName], ['التاريخ', date], ['الوقت', time]],
    note: 'يرجى الحضور قبل الموعد بـ 15 دقيقة'
  });
}

async function editAppointment(a: Appointment, specialties: string[], done: () => Promise<void>) {
  const { date, time } = apptParts(a.scheduledAt);
  const providers = await loadProviders();
  const current = a.doctorEmployeeId ? `employee:${a.doctorEmployeeId}` : a.doctorId ? `user:${a.doctorId}` : '';
  if (current && !providers.some((d) => d.key === current)) providers.push({ key: current, fullName: `${a.doctorName || 'طبيب'} — غير نشط` });
  const specs = [...new Set([...specialties, a.specialty || ''])].filter(Boolean);
  await formDialog({
    title: `تعديل موعد ${a.patientName || ''}`,
    fields: [
      { name: 'date', label: 'التاريخ', type: 'date', required: true, value: date },
      { name: 'time', label: 'الوقت', type: 'time', required: true, value: time },
      { name: 'specialty', label: 'التخصص', type: 'select', options: specs.map((s): [string, string] => [s, s]), value: a.specialty },
      { name: 'provider', label: 'الطبيب', type: 'select', options: [['', 'بدون'], ...providers.map((d): [string, string] => [d.key, d.fullName])], value: current },
      { name: 'notes', label: 'ملاحظات', type: 'textarea', maxLength: 1000, value: a.notes || '' }
    ],
    onSave: async (v) => {
      const body: Record<string, unknown> = {};
      if (v.date !== date || v.time !== time) body.scheduledAt = new Date(`${v.date}T${v.time}`).toISOString();
      if (v.specialty !== a.specialty) body.specialty = v.specialty;
      if (v.provider !== current) {
        const [kind, rawId] = v.provider ? v.provider.split(':') : ['', ''];
        if (kind === 'employee') body.doctorEmployeeId = Number(rawId);
        else body.doctorId = rawId ? Number(rawId) : null;
      }
      if (v.notes !== (a.notes || '')) body.notes = v.notes;
      if (!Object.keys(body).length) return;
      await api(`/appointments/${a.id}`, body, { method: 'PATCH' });
      toast.success('تم تعديل الموعد');
      await done();
    }
  });
}

function Appts({ list, date, setDate, reload, specialties }: { list: Appointment[] | undefined; date: string; setDate(d: string): void; reload(): Promise<void>; specialties: string[] }) {
  return (
    <>
      <div className="pane-tools">
        <input type="date" aria-label="تاريخ المواعيد" value={date} onChange={(e) => setDate(e.target.value)} />
        <ExportButtons title="المواعيد" subtitle={date} rows={list} columns={[
          { label: 'الموعد', value: (a) => stamp(a.scheduledAt) }, { label: 'المريض', value: (a) => a.patientName }, { label: 'الرقم الطبي', value: (a) => a.patientMrn },
          { label: 'التخصص', value: (a) => a.specialty }, { label: 'الطبيب', value: (a) => a.doctorName }, { label: 'الحالة', tr: true, value: (a) => APPT_STATUS[a.status] || a.status }
        ]} />
        <Act label="تحديث" onRun={reload} />
      </div>
      <div>
        {!list ? <Empty text="—" /> : !list.length ? <Empty text="لا مواعيد لهذا اليوم" /> : list.slice(0, 30).map((a) => (
          <div className="svc-item" key={a.id}>
            <div>
              <div><bdi>{a.scheduledAt ? clock(a.scheduledAt) : ''}</bdi> · <span dir="auto" translate="no">{a.patientName || ''}</span> · {a.specialty || ''}</div>
              <div className="muted">حالة: {APPT_STATUS[a.status] || a.status || ''}{a.doctorName ? <> · <span translate="no">{a.doctorName}</span></> : null}</div>
            </div>
            {a.status === 'booked' && (
              <>
                <button className="btn" type="button" onClick={() => printAppointment(a)}>طباعة</button>
                <div className="row-actions">
                  <Act label="تسجيل وصول" primary onRun={async () => {
                    const res = await api<{ visitNumber?: string; queueNumber?: number }>(`/appointments/${a.id}/check-in`, {});
                    toast.success(`تم الوصول · زيارة ${res.visitNumber || ''} · دور ${res.queueNumber || ''}`);
                    printQueueTicket({ ...a, ...res });
                    await reload();
                  }} />
                  <Act label="تعديل" onRun={() => editAppointment(a, specialties, reload)} />
                  <Act label="لم يحضر" onRun={async () => {
                    await api(`/appointments/${a.id}/no-show`, {});
                    toast.success('سُجّل عدم الحضور');
                    await reload();
                  }} />
                  <Act label="إلغاء" onRun={async () => {
                    const vals = await ask({ title: 'إلغاء الموعد', saveLabel: 'إلغاء الموعد', fields: [reasonField('سبب الإلغاء')] });
                    if (!vals) return;
                    await api(`/appointments/${a.id}/cancel`, { reason: vals.reason });
                    toast.success('تم إلغاء الموعد');
                    await reload();
                  }} />
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

function Invoices({ list, reload, onEdit }: { list: Invoice[] | undefined; reload(): Promise<void>; onEdit(inv: Invoice): Promise<void> }) {
  return (
    <>
      <div className="pane-tools">
        <ExportButtons title="فواتير الاستقبال" rows={list} columns={[
          { label: 'الفاتورة', value: (i) => i.invoiceNumber }, { label: 'المريض', value: (i) => i.patientName }, { label: 'التخصص', value: (i) => i.specialty },
          { label: 'الطبيب', value: (i) => i.doctorName }, { label: 'التاريخ', value: (i) => stamp(i.sentAt || i.createdAt) },
          { label: 'الحالة', tr: true, value: (i) => INV_STATUS[i.status] || i.status },
          { label: 'الإجمالي', type: 'money', total: true, value: (i) => i.total }, { label: 'المدفوع', type: 'money', total: true, value: (i) => i.paidAmount ?? 0 }
        ]} />
        <Act label="تحديث" onRun={reload} />
      </div>
      <div className="inv-list" id="invList">
        {!list ? <Empty text="—" /> : !list.length ? <Empty text="لا فواتير بعد" /> : list.slice(0, 25).map((inv) => {
          const paid = inv.status === 'paid' || Number(inv.paidAmount) > 0;
          const pending = inv.cancelRequest?.status === 'pending';
          const canCancel = ['sent', 'approved', 'partial', 'returned', 'paid'].includes(inv.status) && !pending;
          return (
            <div className="inv-item" key={inv.id}>
              <div>
                <div><strong translate="no"><bdi>{inv.invoiceNumber}</bdi></strong> · <bdi>{money(inv.total)}</bdi></div>
                <div className="muted">
                  <span translate="no">{inv.patientName || ''}</span>
                  {inv.status === 'returned' && inv.returnReason ? <> · سبب الإرجاع: <span dir="auto">{inv.returnReason}</span></> : inv.sentAt ? <> · <bdi>{stamp(inv.sentAt)}</bdi></> : null}
                </div>
              </div>
              <span className={`badge${inv.status === 'paid' ? ' paid' : inv.status === 'returned' ? ' returned' : ''}`}>{INV_STATUS[inv.status] || inv.status}</span>
              {canCancel && (
                <Act label={paid ? 'طلب إلغاء/استرداد' : 'طلب إلغاء'} title={paid ? 'الفاتورة مدفوعة: يرسل طلب للخزنة للاسترداد ثم الإلغاء' : 'يرسل للخزنة للموافقة'} onRun={async () => {
                  const vals = await ask({ title: paid ? 'طلب إلغاء/استرداد' : 'طلب إلغاء', saveLabel: 'إرسال الطلب', message: paid ? 'الفاتورة مدفوعة وسيتم إرجاع المبلغ من الخزنة.' : undefined, fields: [reasonField('سبب الطلب')] });
                  if (!vals) return;
                  await api(`/invoices/${inv.id}/cancel-request`, { reason: vals.reason }, { idempotencyKey: newKey() });
                  toast.success(paid ? 'تم إرسال طلب الإلغاء/الاسترداد للخزنة' : 'تم إرسال طلب الإلغاء للخزنة');
                  await reload();
                }} />
              )}
              {pending && <span className="muted">بانتظار قرار الخزنة</span>}
              <Act label="طباعة" onRun={async () => { print('printInvoice', await api(`/invoices/${inv.id}`)); }} />
              {inv.status === 'returned' && !(Number(inv.paidAmount) > 0) && <Act label="تعديل البنود" onRun={() => onEdit(inv)} />}
              {inv.status === 'returned' && (
                <Act label="إعادة إرسال للخزنة" primary onRun={async () => {
                  await api(`/invoices/${inv.id}/resend`, {}, { idempotencyKey: newKey(), ifMatch: inv.version });
                  toast.success(`أُعيد إرسال ${inv.invoiceNumber} للخزنة`);
                  await reload();
                }} />
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

function OnlineList({ list, reload, onAccepted }: { list: Online[] | undefined; reload(): Promise<void>; onAccepted(): Promise<void> }) {
  return (
    <>
      <div className="pane-tools">
        <ExportButtons title="طلبات الحجز الأونلاين" rows={list} columns={[
          { label: 'الاسم', value: (r) => r.fullName }, { label: 'الهاتف', value: (r) => r.phone }, { label: 'التخصص', value: (r) => r.specialty }
        ]} />
        <Act label="تحديث" onRun={reload} />
      </div>
      <div>
        {!list ? <Empty text="—" /> : !list.length ? <Empty text="لا طلبات" /> : list.map((r) => (
          <div className="svc-item" key={r.id}>
            <div>
              <strong dir="auto" translate="no">{r.fullName}</strong>
              <div className="muted"><bdi>{r.phone || ''}</bdi> · {r.specialty || ''}</div>
            </div>
            <div className="row-actions">
              <Act label="قبول" primary onRun={async () => {
                await api(`/appointments/online/${r.id}/decide`, { decision: 'accepted' });
                toast.success('تم قبول الطلب');
                await Promise.all([reload(), onAccepted()]);
              }} />
              <Act label="رفض" onRun={async () => {
                const vals = await ask({ title: 'رفض طلب الحجز', saveLabel: 'رفض', fields: [{ name: 'note', label: 'سبب الرفض (اختياري)', type: 'textarea', maxLength: 500 }] });
                if (!vals) return;
                await api(`/appointments/online/${r.id}/decide`, { decision: 'rejected', note: vals.note });
                toast.success('تم رفض الطلب');
                await reload();
              }} />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

type SideProps = {
  pane: Pane; setPane(p: Pane): void;
  visits: OpenVisit[] | undefined; reloadQueue(): Promise<void>;
  appts: Appointment[] | undefined; apptDate: string; setApptDate(d: string): void; reloadAppts(): Promise<void>;
  invoices: Invoice[] | undefined; reloadInvoices(): Promise<void>; onEditInvoice(inv: Invoice): Promise<void>;
  online: Online[] | undefined; reloadOnline(): Promise<void>;
  specialties: string[];
};

export function Side(p: SideProps) {
  const count = (n: number | undefined) => <span className="count">{n ? <bdi>{n}</bdi> : null}</span>;
  const tabs: Array<[Pane, string, number | undefined]> = [
    ['queue', 'الانتظار', p.visits?.filter((v) => v.queueStatus === 'waiting').length],
    ['appts', 'المواعيد', p.appts?.length],
    ['inv', 'الخزنة', p.invoices?.filter((i) => i.status === 'sent' || i.status === 'returned').length],
    ['online', 'أونلاين', p.online?.length]
  ];
  return (
    <aside className="panel side" aria-label="متابعة اليوم">
      <div className="segmented" role="tablist">
        {tabs.map(([key, label, n]) => (
          <button key={key} type="button" role="tab" aria-selected={p.pane === key} onClick={() => p.setPane(key)}>{label}{count(n)}</button>
        ))}
      </div>
      {p.pane === 'queue' && <Queue visits={p.visits} reload={p.reloadQueue} />}
      {p.pane === 'appts' && <Appts list={p.appts} date={p.apptDate} setDate={p.setApptDate} reload={p.reloadAppts} specialties={p.specialties} />}
      {p.pane === 'inv' && <Invoices list={p.invoices} reload={p.reloadInvoices} onEdit={p.onEditInvoice} />}
      {p.pane === 'online' && <OnlineList list={p.online} reload={p.reloadOnline} onAccepted={p.reloadAppts} />}
    </aside>
  );
}
