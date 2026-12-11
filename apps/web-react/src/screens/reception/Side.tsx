import { useState } from 'react';
import { useAction } from '../../lib/hooks';
import { ExportButtons } from '../../components/ExportButtons';
import { amountField, api, ask, formDialog, newKey, print, reasonField, toast } from '../../lib/legacy';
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

const minutesSince = (iso: string) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
const waitText = (m: number) => (m < 60 ? `${m} د` : `${Math.floor(m / 60)} س ${m % 60} د`);

/** Waiting patients by doctor: how many wait for each and the longest wait, to spread the load. */
function ByDoctor({ visits }: { visits: OpenVisit[] }) {
  const groups = new Map<string, { name: string; person: boolean; specialty: string; waiting: OpenVisit[]; inside: number }>();
  for (const v of visits) {
    const key = v.doctorName ? `${v.doctorName}|${v.specialty || ''}` : `—|${v.specialty || ''}`;
    // Department queues (procedures, lab...) have no visit doctor: they show under the department's name
    const g = groups.get(key) || { name: v.doctorName || v.specialty || 'بدون طبيب محدد', person: Boolean(v.doctorName), specialty: v.doctorName ? v.specialty || '' : '', waiting: [], inside: 0 };
    if (v.queueStatus === 'waiting') g.waiting.push(v); else g.inside++;
    groups.set(key, g);
  }
  const rows = [...groups.values()].map((g) => ({ ...g, longest: g.waiting.length ? Math.max(...g.waiting.map((v) => minutesSince(v.openedAt))) : 0 }))
    .sort((a, b) => b.waiting.length - a.waiting.length || b.longest - a.longest);
  if (!rows.length) return <Empty text="لا يوجد مرضى في الانتظار" />;
  return (
    <div className="bydoc">
      {rows.map((g) => (
        <div className={`bydoc-row${g.longest >= 45 ? ' late' : ''}`} key={`${g.name}|${g.specialty}`}>
          <div className="qmeta">
            <b translate={g.person ? 'no' : undefined}>{g.name}</b>
            <div className="muted">{[g.specialty, g.inside ? `${g.inside} داخل العيادة` : ''].filter(Boolean).join(' · ')}</div>
          </div>
          <div className="bydoc-num">
            <b><bdi>{g.waiting.length}</bdi></b> <span className="muted">ينتظر</span>
            {g.waiting.length > 0 && <div className="muted">أطول انتظار <bdi>{waitText(g.longest)}</bdi></div>}
          </div>
        </div>
      ))}
    </div>
  );
}

function Queue({ visits, reload }: { visits: OpenVisit[] | undefined; reload(): Promise<void> }) {
  const cols: Array<[string, string]> = [['waiting', 'ينتظر'], ['called', 'في العيادة'], ['in_service', 'قيد الخدمة']];
  const [view, setView] = useState<'status' | 'doctor'>(() => (localStorage.getItem('hms.reception.queueView') === 'doctor' ? 'doctor' : 'status'));
  const pick = (v: 'status' | 'doctor') => { setView(v); localStorage.setItem('hms.reception.queueView', v); };
  return (
    <>
      <div className="pane-tools">
        <div className="segmented small" role="group" aria-label="عرض الانتظار">
          <button type="button" aria-pressed={view === 'status'} onClick={() => pick('status')}>حسب الحالة</button>
          <button type="button" aria-pressed={view === 'doctor'} onClick={() => pick('doctor')}>حسب الطبيب</button>
        </div>
        <ExportButtons title="طابور العيادات" rows={visits} columns={[
          { label: 'الدور', type: 'number', value: (v) => v.queueNumber }, { label: 'المريض', value: (v) => v.patientName }, { label: 'التخصص', value: (v) => v.specialty },
          { label: 'الطبيب', value: (v) => v.doctorName || '' },
          { label: 'الحالة', tr: true, value: (v) => cols.find(([k]) => k === v.queueStatus)?.[1] || v.queueStatus }, { label: 'وقت الفتح', value: (v) => stamp(v.openedAt) }
        ]} />
        <Act label="تحديث" onRun={reload} />
      </div>
      {view === 'doctor' && visits && <ByDoctor visits={visits} />}
      <div className="qboard" hidden={view === 'doctor'}>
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
                    <div className="muted">{v.specialty || ''}{v.doctorName ? <> · <span translate="no">{v.doctorName}</span></> : null}{v.queueNumber ? <> · دور <bdi>{v.queueNumber}</bdi></> : null}{key === 'waiting' ? <> · <bdi>{waitText(minutesSince(v.openedAt))}</bdi></> : null}</div>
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

export function printQueueTicket(r: { patientName?: string; patientMrn?: string; specialty?: string; doctorName?: string; queueNumber?: unknown; visitNumber?: unknown; room?: string | null; hours?: string | null }) {
  print('printSlip', {
    title: 'تذكرة دور', big: r.queueNumber,
    rows: [['المريض', r.patientName], ['الرقم الطبي', r.patientMrn], ['العيادة', r.specialty], ['الطبيب', r.doctorName],
      ...(r.room ? [['الغرفة', r.room]] : []), ...(r.hours ? [['مواعيد العيادة', r.hours]] : []), ['رقم الزيارة', r.visitNumber]],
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

type RefundItem = { itemId: number; description: string; lineTotal: string; refundedAt?: string | null };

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
                <Act label={paid ? 'طلب إلغاء الفاتورة' : 'طلب إلغاء'} title={paid ? 'الفاتورة مدفوعة: يرسل طلب للخزنة لرد كل المدفوع وإلغاء الفاتورة' : 'يرسل للخزنة للموافقة'} onRun={async () => {
                  const vals = await ask({ title: paid ? 'طلب إلغاء/استرداد' : 'طلب إلغاء', saveLabel: 'إرسال الطلب', message: paid ? 'الفاتورة مدفوعة وسيتم إرجاع المبلغ من الخزنة.' : undefined, fields: [reasonField('سبب الطلب')] });
                  if (!vals) return;
                  await api(`/invoices/${inv.id}/cancel-request`, { reason: vals.reason }, { idempotencyKey: newKey() });
                  toast.success(paid ? 'تم إرسال طلب الإلغاء/الاسترداد للخزنة' : 'تم إرسال طلب الإلغاء للخزنة');
                  await reload();
                }} />
              )}
              {canCancel && Number(inv.paidAmount) > 0 && (
                <Act label="طلب استرداد مبلغ" title="رد خدمة من الفاتورة أو جزء من المدفوع مع بقاء الفاتورة. يرسل للخزنة للموافقة" onRun={async () => {
                  // A refund for one service takes back only that service's doctor share; an amount spreads over the invoice
                  const full = await api<{ items?: RefundItem[] }>(`/invoices/${inv.id}`);
                  const open = (full.items || []).filter((i) => !i.refundedAt);
                  const pick = open.length > 1 ? await ask({ title: 'طلب استرداد', saveLabel: 'التالي', message: `المدفوع ${money(inv.paidAmount)} ج.م. اختر الخدمة التي لم يأخذها المريض ليُرد ثمنها وتُحذف نسبة الطبيب منها وحدها.`,
                    fields: [{ name: 'itemId', label: 'الخدمة المستردة', type: 'select', value: '', options: [
                      ['', 'مبلغ يدوي (بدون تحديد خدمة)'], ...open.map((i): [string, string] => [String(i.itemId), `${i.description} · ${money(i.lineTotal)} ج.م`])] }] }) : { itemId: '' };
                  if (!pick) return;
                  const item = open.find((i) => String(i.itemId) === pick.itemId);
                  const vals = await ask({ title: item ? `استرداد: ${item.description}` : 'طلب استرداد مبلغ', saveLabel: 'إرسال الطلب',
                    message: item ? 'يُرد ما دفعه المريض لهذه الخدمة بعد موافقة الخزنة.' : `المدفوع ${money(inv.paidAmount)} ج.م. الخزنة ترد المبلغ بعد موافقتها.`,
                    fields: item ? [reasonField('سبب الاسترداد')] : [amountField('المبلغ المطلوب رده (ج.م)', ''), reasonField('سبب الاسترداد')] });
                  if (!vals) return;
                  await api(`/invoices/${inv.id}/cancel-request`, item ? { reason: vals.reason, itemId: item.itemId } : { reason: vals.reason, amount: String(vals.amount) }, { idempotencyKey: newKey() });
                  toast.success('تم إرسال طلب الاسترداد للخزنة');
                  await reload();
                }} />
              )}
              {pending && <span className="muted">{inv.cancelRequest?.kind === 'refund' ? 'طلب استرداد بانتظار الخزنة' : 'بانتظار قرار الخزنة'}</span>}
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

export type DaySummary = { patients: number; newPatients: number; invoices: number; mine: number; billed: string | number; returned: number; waitingCashier: number; collected: string | number };

/** Today at a glance for the desk; returned invoices open the cashier pane. */
function Today({ data, onReturned }: { data: DaySummary | null | undefined; onReturned(): void }) {
  if (!data) return null;
  const cells: Array<[string, string, string?]> = [
    ['مرضى اليوم', String(data.patients)], ['ملفات جديدة', String(data.newPatients)],
    ['فواتير اليوم', `${data.invoices} (منك ${data.mine})`], ['تنتظر الخزنة', String(data.waitingCashier)],
    ['مرتجعة', String(data.returned), data.returned ? 'warn' : ''], ['المحصّل', money(data.collected)]
  ];
  return (
    <div className="today-strip" aria-label="ملخص اليوم">
      {cells.map(([k, v, cls]) => (
        k === 'مرتجعة' && data.returned
          ? <button type="button" key={k} className={`today-cell ${cls}`} onClick={onReturned}><span className="muted">{k}</span><b><bdi>{v}</bdi></b></button>
          : <div key={k} className={`today-cell ${cls || ''}`}><span className="muted">{k}</span><b><bdi>{v}</bdi></b></div>
      ))}
    </div>
  );
}

type SideProps = {
  today?: DaySummary | null;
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
      <Today data={p.today} onReturned={() => p.setPane('inv')} />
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
