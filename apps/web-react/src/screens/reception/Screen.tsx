import { useEffect, useRef, useState } from 'react';
import { useAction, useLive, useLoad } from '../../lib/hooks';
import { api, ask, editPatient, newKey, toast, type ApiError } from '../../lib/legacy';
import { Bill, EMPTY_BILL, lineKey, type BillFields, type ReferralSource } from './Bill';
import { ClinicForm, type ClinicHandle } from './ClinicForm';
import { doctorBody, doctorName, focusMissingDoctor, useDoctorBook } from './Doctors';
import { ErCases, ErForm } from './Er';
import { PatientBox, dueTag, type Tag } from './PatientBox';
import { Side, printQueueTicket, type DaySummary, type Pane } from './Side';
import {
  OTHER_TITLES, UNPAID, contractPctText, daysAgo, isProcedure, itemDoctorKey, lineSpecialty, money, todayLocal,
  type Appointment, type Contract, type DraftLine, type Invoice, type OpenVisit, type Patient, type Service, type Tab
} from './shared';

type PatientState = { p: Patient; contract: Contract | null; prices: Record<number, number>; due: number; last: Invoice | null };
type Online = { id: number; fullName: string; phone?: string; specialty?: string };

const TABS: Array<[Tab, string, string]> = [['clinic', 'عيادات خارجية', 'F3'], ['lab', 'معمل', 'Alt+2'], ['radiology', 'أشعة', 'Alt+3'], ['procedure', 'إجراءات', 'Alt+4'], ['emergency', 'طوارئ', 'F1']];

const FALLBACK_SPECIALTIES = ['عام', 'باطنة', 'أطفال', 'جراحة', 'عظام', 'نساء وتوليد', 'جلدية'];

function useInterval(fn: () => void, ms: number) {
  const ref = useRef(fn);
  useEffect(() => { ref.current = fn; });
  useEffect(() => { const id = setInterval(() => { if (!document.hidden) ref.current(); }, ms); return () => clearInterval(id); }, [ms]);
}

async function loadInvoices() {
  const q = (s: string) => api<Invoice[]>(`/invoices?${s}limit=40`).catch(() => []);
  const [sent, returned, paid, partial, approved, all] = await Promise.all([q('status=sent&'), q('status=returned&'), q('status=paid&'), q('status=partial&'), q('status=approved&'), q('')]);
  const map = new Map<number, Invoice>();
  [...returned, ...sent, ...partial, ...approved, ...paid, ...all].forEach((i) => map.set(i.id, i));
  const rank = (s: string) => (s === 'returned' ? 0 : s === 'sent' ? 1 : s === 'partial' ? 2 : 3);
  return [...map.values()].sort((a, b) => rank(a.status) - rank(b.status) || (b.id || 0) - (a.id || 0));
}

export function Screen() {
  const services = useLoad(() => api<Service[]>('/services').catch(() => []));
  const visits = useLoad(() => api<OpenVisit[]>('/visits/open?limit=100').catch(() => []));
  const invoices = useLoad(loadInvoices);
  const [apptDate, setApptDate] = useState(todayLocal);
  const appts = useLoad(() => api<Appointment[]>(`/appointments?date=${encodeURIComponent(apptDate || todayLocal())}`).catch(() => []), apptDate);
  const online = useLoad(() => api<Online[]>('/appointments/online?status=pending').catch(() => []));
  const specMaster = useLoad(() => api<string[]>('/specialties').catch(() => []));
  const specialties = specMaster.data?.length ? specMaster.data : FALLBACK_SPECIALTIES;
  const book = useDoctorBook();
  const referrals = useLoad(() => api<ReferralSource[]>('/invoices/referral-sources').catch(() => []));
  const today = useLoad(() => api<DaySummary>('/invoices/today-summary').catch(() => null));

  const [pane, setPane] = useState<Pane>('queue');
  const [tab, setTab] = useState<Tab>('clinic');
  const [ps, setPs] = useState<PatientState | null>(null);
  const [draft, setDraft] = useState<DraftLine[]>([]);
  const [bill, setBill] = useState<BillFields>(EMPTY_BILL);
  const [editing, setEditing] = useState<Invoice | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [erOpen, setErOpen] = useState<Set<number>>(() => new Set());
  const [erVersion, setErVersion] = useState(0);
  const current = useRef<number | null>(null);
  const clinicRef = useRef<ClinicHandle>(null);
  const bills = useAction();

  useLive('queue', () => { void visits.reload(); });
  useLive(['billing', 'er'], () => { void invoices.reload(); void today.reload(); });
  useLive('appointments', () => { void appts.reload(); });
  useInterval(() => { void invoices.reload(); void visits.reload(); void today.reload(); }, 12000);

  const svcList = services.data || [];
  const prices = ps?.prices || {};
  const unitPrice = (s: Service) => (prices[s.id] != null ? prices[s.id] : Number(s.price));

  // ---- patient ----
  async function loadHistory(p: Patient) {
    const list = await api<Invoice[]>(`/invoices?patientId=${p.id}&limit=50`).catch(() => []);
    const last = list.find((i) => i.status !== 'voided');
    const detail = last ? await api<Invoice>(`/invoices/${last.id}`).catch(() => null) : null;
    if (current.current !== p.id) return;
    const due = list.filter((i) => UNPAID.includes(i.status)).reduce((sum, i) => sum + Number(i.remaining || 0), 0);
    setPs((s) => (s && s.p.id === p.id ? { ...s, due, last: detail } : s));
  }
  async function selectPatient(p: Patient | null) {
    // The contract is chosen for this visit only: a new patient starts without one,
    // reloading the same patient (after editing their data) keeps the one picked.
    const same = p != null && current.current === p.id;
    current.current = p?.id ?? null;
    setPs((s) => (p ? { p, contract: same && s ? s.contract : null, prices: same && s ? s.prices : {}, due: 0, last: null } : null));
    if (!p) return;
    // Search results carry no birth date
    const full: Patient = p.dateOfBirth === undefined ? { ...p, ...(await api<Patient>(`/patients/${p.id}`).catch(() => null)) } : p;
    if (current.current !== p.id) return;
    setPs((s) => (s && s.p.id === p.id ? { ...s, p: full } : s));
    await loadHistory(full);
  }

  /** Pick (or drop, with null) the contract for this visit; it is sent with the invoice and not saved on the patient. */
  async function chooseContract(contract: Contract | null) {
    const id = current.current;
    const agreed: Record<number, number> = {};
    if (contract) {
      try {
        (await api<Array<{ serviceId: number; price: string }>>(`/contracts/${contract.id}/prices`)).forEach((r) => { agreed[r.serviceId] = Number(r.price); });
      } catch { /* no permission: preview falls back to catalog prices */ }
    }
    setPs((s) => (s && s.p.id === id ? { ...s, contract, prices: agreed } : s));
  }

  const tags: Tag[] = [];
  if (ps) {
    const { p } = ps;
    if (Array.isArray(p.allergies) && p.allergies.length) tags.push({ cls: 'er', text: 'حساسية:', value: p.allergies.join('، ') });
    if ((visits.data || []).some((v) => v.patientId === p.id)) tags.push({ cls: 'ok', text: 'زيارة مفتوحة اليوم' });
    if ((appts.data || []).some((a) => a.patientId === p.id && a.status === 'booked')) tags.push({ cls: 'wr', text: 'عنده موعد محجوز اليوم' });
    if (ps.contract) tags.push({ cls: 'ok', text: `تأمين ${ps.contract.companyName || ''} · ${contractPctText(ps.contract)}` });
    const end = ps.contract?.endDate ? Math.ceil((new Date(String(ps.contract.endDate).slice(0, 10)).getTime() - new Date(todayLocal()).getTime()) / 86400000) : null;
    if (end != null && end <= 7) tags.push({ cls: 'wr', text: end <= 0 ? 'التعاقد ينتهي اليوم' : `التعاقد ينتهي خلال ${end} يوم` });
    if (p.bloodType) tags.push({ cls: 'info', text: 'فصيلة الدم:', value: String(p.bloodType) });
    const openEr = (visits.data || []).find((v) => v.patientId === p.id && v.specialty === 'طوارئ');
    if (openEr) tags.push({ cls: 'er', text: 'حالة طوارئ مفتوحة' });
    const due = dueTag(ps.due);
    if (due) tags.push(due);
  }
  const last = ps?.last;
  // Last visit: specialty, its doctor (or the doctors who performed its procedures) and how long ago
  const lastDoctors = last ? [...new Set([last.doctorName, ...(last.items || []).map((i) => i.doctorName)].filter(Boolean))] : [];
  const lastText = last ? [last.specialty || '—', lastDoctors.join('، '), daysAgo(last.createdAt)].filter(Boolean).join(' · ') : null;

  async function repeatLastVisit() {
    if (!last) return;
    const lines = (last.items || []).map((item) => ({ item, svc: svcList.find((x) => x.id === item.serviceId && x.isActive !== false) })).filter((l) => l.svc) as Array<{ item: NonNullable<Invoice['items']>[number]; svc: Service }>;
    const clinic = lines.find((l) => l.svc.category === 'clinic');
    if (clinic) {
      setTab('clinic');
      clinicRef.current?.repeat({ specialty: last.specialty || '', doctorName: last.doctorName, visitKind: clinic.svc.visitKind });
      return;
    }
    const fixed = lines.filter((l) => l.svc.priceMode !== 'open');
    if (!fixed.length) throw new Error('خدمات آخر زيارة تحتاج إضافة يدوية');
    setDraft(fixed.map(({ item, svc }) => ({ key: lineKey(), serviceId: svc.id, variable: svc.priceMode === 'variable', nameAr: svc.nameAr, price: unitPrice(svc), quantity: Number(item.quantity), specialty: item.doctorSpecialty || svc.specialty || null, doctor: itemDoctorKey(item) })));
    const kind = fixed[0].svc.category || '';
    setTab(OTHER_TITLES[kind] ? (kind as Tab) : 'procedure');
    if (fixed.length < (last.items || []).length) toast.error('بعض الخدمات لم تُنسخ، راجع البنود');
  }

  // ---- invoice edit (returned by the cashier) ----
  async function startInvoiceEdit(inv: Invoice) {
    const full = await api<Invoice>(`/invoices/${inv.id}`);
    await selectPatient(await api<Patient>(`/patients/${full.patientId}`));
    // The edit keeps the contract the invoice was issued under (the server enforces it); show it in the preview
    const own = full.contractId ? ((await api<Contract[]>('/contracts').catch(() => [])) || []).find((c) => String(c.id) === String(full.contractId)) || null : null;
    await chooseContract(own);
    const lines: DraftLine[] = (full.items || []).map((it) => {
      const svc = svcList.find((s) => s.id === it.serviceId);
      if (it.priceSource === 'doctor') {
        return { key: lineKey(), serviceId: it.serviceId, nameAr: it.description, quantity: Number(it.quantity), specialty: it.doctorSpecialty || svc?.specialty || null, open: true, doctor: itemDoctorKey(it),
          minPrice: svc?.minPrice, maxPrice: svc?.maxPrice, price: Number(it.amount), priceDoctor: it.priceDoctorKey, priceDoctorName: it.priceDoctorName, priceNote: it.priceNote };
      }
      return { key: lineKey(), serviceId: it.serviceId, doctorWaived: Boolean(it.doctorWaived), revenueTo: it.revenueTo === 'hospital' ? 'hospital' : 'doctor', variable: svc?.priceMode === 'variable', nameAr: it.description, price: Number(it.amount), quantity: Number(it.quantity), specialty: it.doctorSpecialty || svc?.specialty || null, doctor: itemDoctorKey(it) };
    });
    if (lines.some((d) => !d.serviceId)) throw new Error('هذه الفاتورة قديمة ولا تحتوي على رموز الخدمات، اطلب إلغاءها وأنشئ فاتورة جديدة');
    setEditing(full);
    setDraft(lines);
    setBill({ ...EMPTY_BILL, discount: String(full.discountPercent || 0), reason: full.discountReason || '' });
    const kind = svcList.find((s) => s.id === lines[0]?.serviceId)?.category || '';
    setTab(OTHER_TITLES[kind] ? (kind as Tab) : 'procedure');
    setTimeout(() => document.getElementById('draftList')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
    toast.info(`تعديل ${full.invoiceNumber}: عدّل البنود ثم اضغط «حفظ وإعادة الإرسال»`);
  }
  function endInvoiceEdit() {
    setEditing(null);
    setDraft([]);
    setBill(EMPTY_BILL);
  }

  async function sendBill() {
    const p = ps?.p;
    if (!p) throw new Error('اختر مريضاً أولاً');
    if (!draft.length) throw new Error('أضف خدمة واحدة على الأقل');
    if (!svcList.length) throw new Error('لا توجد خدمات في النظام');
    // Every procedure needs the doctor who performs it, one per specialty
    const noDoctor = [...new Set(draft.filter((d) => isProcedure(d, svcList) && !d.doctor).map(lineSpecialty))];
    if (noDoctor.length) {
      setTimeout(focusMissingDoctor, 0);
      throw new Error(`اختر الطبيب المنفذ لإجراءات: ${noDoctor.join('، ')}`);
    }
    const proc = (d: DraftLine) => (isProcedure(d, svcList) ? doctorBody(d.doctor, lineSpecialty(d)) : {});
    const revenue = (d: DraftLine) => (d.revenueTo === 'hospital' ? { revenueTo: 'hospital' } : {});
    const percent = Number(bill.discount || 0);
    const payload: Record<string, unknown> = {
      patientId: p.id,
      specialty: draft.find((d) => d.specialty)?.specialty || 'عام',
      contractId: ps?.contract?.id ?? null,
      items: draft.map((d) => (d.open
        ? { serviceId: d.serviceId, quantity: d.quantity, unitPrice: String(d.price), priceDoctor: d.priceDoctor, priceNote: d.priceNote, ...proc(d), ...revenue(d) }
        : { serviceId: d.serviceId, quantity: d.quantity, doctorWaived: Boolean(d.doctorWaived), ...(d.variable ? { unitPrice: String(d.price) } : {}), ...proc(d), ...revenue(d) }))
    };
    // A supervisor can approve a discount above the limit and/or a doctor price outside the allowed range
    const approver = bill.approver.trim();
    const otp = bill.code.trim();
    if (approver) { payload.priceApprovalUsername = approver; payload.priceApprovalPassword = bill.pass; if (otp) payload.priceApprovalCode = otp; }
    if (percent > 0) {
      payload.discountPercent = percent;
      payload.discountReason = bill.reason.trim();
      if (approver) { payload.approvalUsername = approver; payload.approvalPassword = bill.pass; if (otp) payload.approvalCode = otp; }
    }
    if (bill.referral) {
      const [kind, id] = bill.referral.split(':');
      payload.referral = { kind, employeeId: Number(id) };
    }
    let inv: Invoice;
    try {
      if (editing) {
        const { patientId: _p, specialty: _s, contractId: _c, ...changes } = payload;
        void _p; void _s; void _c;
        const edited = await api<Invoice>(`/invoices/${editing.id}`, { discountPercent: 0, ...changes }, { method: 'PATCH', idempotencyKey: newKey(), ifMatch: editing.version });
        inv = await api<Invoice>(`/invoices/${edited.id}/resend`, {}, { idempotencyKey: newKey(), ifMatch: edited.version });
        setEditing(null);
      } else {
        inv = await api<Invoice>('/invoices', payload, { idempotencyKey: newKey() });
      }
    } catch (e) {
      if ((e as ApiError).details?.requiresApproval) setBill((b) => ({ ...b, approvalOpen: true }));
      throw e;
    }
    if (!inv?.id) throw new Error('الخادم لم يُرجع فاتورة');
    setDraft([]);
    setBill(EMPTY_BILL);
    const who = [...new Set(draft.filter((d) => d.doctor).map((d) => doctorName(book, d.doctor)))].filter(Boolean);
    if ((inv as Invoice & { heldForService?: boolean }).heldForService) toast.success(`أُرسل الطلب ${inv.invoiceNumber} للمعمل/الأشعة، وتذهب الفاتورة للخزنة عندما يرسلها القسم`);
    else toast.success(`تم إرسال ${inv.invoiceNumber} للخزنة · ${money(inv.total)}${who.length ? ` · ${who.join('، ')}` : ''}`);
    await Promise.all([invoices.reload(), loadHistory(p)]);
  }

  // ---- keyboard ----
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keys.current = (e: KeyboardEvent) => {
      const tg = ((e.target as HTMLElement)?.tagName || '').toLowerCase();
      const focus = (id: string) => setTimeout(() => document.getElementById(id)?.focus(), 0);
      if (e.key === 'F1') { e.preventDefault(); setTab('emergency'); focus('erComplaint'); }
      else if (e.key === 'F3') { e.preventDefault(); setTab('clinic'); focus('visitDoctor'); }
      else if (e.key === 'F2') { e.preventDefault(); focus('searchQ'); }
      else if (e.key === 'F4') { e.preventDefault(); setNewOpen(true); focus('npName'); }
      else if (e.altKey && !e.ctrlKey && /^Digit[1-5]$/.test(e.code)) {
        e.preventDefault();
        const next = TABS[Number(e.code.slice(5)) - 1][0];
        setTab(next);
        focus(next === 'clinic' ? 'visitDoctor' : next === 'emergency' ? 'erComplaint' : 'svcFilter');
      } else if (e.altKey && !e.ctrlKey && e.code === 'KeyD') {
        e.preventDefault();
        if (!focusMissingDoctor()) toast.info('لا توجد قائمة طبيب في هذه الشاشة');
      }
      else if (e.key === 'Enter' && e.ctrlKey) {
        e.preventDefault();
        if (tab === 'clinic') (document.getElementById('consultForm') as HTMLFormElement | null)?.requestSubmit();
        else if (tab === 'emergency') (document.getElementById('erForm') as HTMLFormElement | null)?.requestSubmit();
        else document.getElementById('sendBill')?.click();
      } else if (e.key === 'Escape' && !['input', 'select', 'textarea'].includes(tg) && !document.querySelector('dialog[open]')) {
        if (editing) endInvoiceEdit(); else setDraft([]);
      }
    };
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, []);

  // Opened from the patient file ("new visit"): start with that patient selected.
  const presetDone = useRef(false);
  useEffect(() => {
    if (presetDone.current) return;
    presetDone.current = true;
    const preset = Number(new URLSearchParams(location.search).get('patientId'));
    if (!preset) return;
    void api<Patient>(`/patients/${preset}`).then(async (p) => {
      await selectPatient(p);
      if (location.hash === '#book') document.getElementById('modeBook')?.click();
    }).catch((e: Error) => toast.error(e.message));
  });

  const returned = (invoices.data || []).filter((i) => i.status === 'returned').length;
  // A newly returned invoice: alert tone, toast and a count in the tab title, so it is not missed
  const seenReturned = useRef<number | null>(null);
  useEffect(() => {
    if (!invoices.data) return;
    if (seenReturned.current != null && returned > seenReturned.current) {
      // The app's sound engine (sound.js): the alert tone, silent right after this desk's own save
      window.sound?.alert();
      toast.warning(`رجعت فاتورة من الخزنة (${returned} تحتاج تعديلاً)`, { silent: true });
    }
    seenReturned.current = returned;
    const base = document.title.replace(/^\(\d+\)\s*/, '');
    document.title = returned ? `(${returned}) ${base}` : base;
  }, [invoices.data, returned]);

  /** Barcode on the patient card or the booking message: select the patient and offer today's check-in. */
  async function scanned(p: Patient) {
    await selectPatient(p);
    const booked = (await api<Appointment[]>(`/appointments?date=${encodeURIComponent(todayLocal())}`).catch(() => []))
      .find((a) => a.patientId === p.id && a.status === 'booked');
    if (!booked) return;
    const ok = await ask({ title: 'تسجيل وصول', saveLabel: 'تسجيل الوصول وطباعة الدور', fields: [],
      message: `${p.fullName} له موعد اليوم ${booked.specialty || ''}${booked.doctorName ? ` مع ${booked.doctorName}` : ''}. تسجيل وصوله الآن؟` });
    if (!ok) return;
    const res = await api<{ visitNumber?: string; queueNumber?: number }>(`/appointments/${booked.id}/check-in`, {});
    toast.success(`تم الوصول · دور ${res.queueNumber || ''}`);
    printQueueTicket({ ...booked, ...res });
    await Promise.all([appts.reload(), visits.reload()]);
  }
  const er = tab === 'emergency';
  const billPane = (
    <Bill
      referrals={referrals.data || []}
      title={er ? 'خدمات الطوارئ' : OTHER_TITLES[tab] || ''} category={er ? 'all' : tab} er={er}
      patientName={ps?.p.fullName || null} book={book}
      services={svcList} contract={ps?.contract || null} unitPrice={unitPrice}
      draft={draft} setDraft={setDraft} bill={bill} setBill={setBill}
      editingNumber={editing?.invoiceNumber || null} busy={bills.busy}
      onSend={() => { void bills.run(sendBill); }}
      onClear={() => { if (editing) endInvoiceEdit(); else setDraft([]); }}
      onCancelEdit={() => { endInvoiceEdit(); toast.info('أُلغي تعديل الفاتورة'); }}
    />
  );

  return (
    <>
      {returned > 0 && (
        <div className="retbar" role="button" tabIndex={0}
          onClick={() => { setPane('inv'); setTimeout(() => document.getElementById('invList')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 0); }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.click(); }}>
          {`${returned} فاتورة مرتجعة من الخزنة تحتاج تعديلاً وإعادة إرسال`}
        </div>
      )}
      <div className="desk">
        <section className="panel">
          <PatientBox
            patient={ps?.p || null} contract={ps?.contract || null} tags={tags} lastText={lastText}
            newOpen={newOpen} setNewOpen={setNewOpen}
            onPick={selectPatient} onScan={scanned} onClear={() => { void selectPatient(null); }}
            onEdit={async () => {
              const p = ps?.p;
              if (!p) throw new Error('اختر المريض أولاً');
              await editPatient(p.id, async () => {
                const updated = await api<Patient>(`/patients/${p.id}`);
                await selectPatient({ ...p, ...updated });
                toast.success(`تم تعديل بيانات ${updated.fullName}`);
              });
            }}
            onRepeat={repeatLastVisit}
            onContract={chooseContract}
          />
          <div className="box-section">
            <div className="svc-tabs" role="tablist" aria-label="نوع الخدمة">
              {TABS.map(([key, label, kbd]) => (
                <button key={key} className={`svc-tab${key === 'emergency' ? ' er' : ''}`} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>
                  {label}{kbd && <> <kbd>{kbd}</kbd></>}
                </button>
              ))}
            </div>
          </div>
          <ClinicForm
            ref={clinicRef} active={tab === 'clinic'} patient={ps?.p || null} services={svcList} contract={ps?.contract || null} unitPrice={unitPrice} visits={visits.data || []}
            onSent={async () => { await selectPatient(null); await invoices.reload(); }}
            onBooked={appts.reload}
          />
          <ErForm active={er} patient={ps?.p || null} draft={draft} services={svcList} book={book}
            onDone={async ({ failedTicketId }) => {
              if (failedTicketId) setErOpen((s) => new Set(s).add(failedTicketId));
              setDraft([]);
              await selectPatient(null);
              setErVersion((v) => v + 1);
              await visits.reload();
            }}>
            {billPane}
          </ErForm>
          {OTHER_TITLES[tab] && billPane}
          {er && <ErCases book={book} services={svcList} version={erVersion} open={erOpen} setOpen={setErOpen} onSent={invoices.reload} />}
        </section>
        <Side
          today={today.data}
          pane={pane} setPane={setPane}
          visits={visits.data} reloadQueue={visits.reload}
          appts={appts.data} apptDate={apptDate} setApptDate={setApptDate} reloadAppts={appts.reload}
          invoices={invoices.data} reloadInvoices={invoices.reload} onEditInvoice={startInvoiceEdit}
          online={online.data} reloadOnline={online.reload}
          specialties={specialties}
        />
      </div>
    </>
  );
}
