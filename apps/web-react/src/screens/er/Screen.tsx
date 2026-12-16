import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import { can, api, newKey, toast, confirmDialog } from '../../lib/legacy';
import { useAction, useLive, useLoad } from '../../lib/hooks';
import { withPrice } from '../../lib/format';
import { ExportButtons } from '../../components/ExportButtons';
import { PatientPicker, type PatientHit } from '../../components/PatientPicker';

type Ticket = { id: number; ticketNumber: string; patientName: string; mrn: string; complaint: string; status: string; triageLevel?: number | null; doctorName?: string; doctorSpecialty?: string | null };
type TeamMember = { id: number; level: string; levelLabel: string; key: string; doctorId: number | null; doctorEmployeeId: number | null; name: string };
type ErDoctor = { key: string; name: string; specialties: string[] };
type Detail = Ticket & { team?: TeamMember[]; vitals: { temp?: string; bp?: string; pulse?: number; spo2?: number }; allergies?: string[]; manualTicketRef?: string; companion?: { name?: string; phone?: string; relation?: string } };
type Service = { id: number; nameAr: string; price?: string; category: string };
type Charge = { id: number; category?: string; serviceName: string; quantity: number; lineTotal?: string; invoiceId?: number | null; doctorId?: number | null; doctorEmployeeId?: number | null; doctorName?: string | null; revenueTo?: string };
type Charges = { charges: Charge[]; runningTotal: string | null };
type ChargeGroup = { key: string; kind: 'doctor' | 'hospital' | 'none'; label: string; items: Charge[] };

// Services of one ER ticket gathered under whoever gave them, so a long list never mixes doctors.
function groupCharges(list: Charge[]): ChargeGroup[] {
  const groups = new Map<string, ChargeGroup>();
  for (const c of list) {
    const kind = c.revenueTo === 'hospital' ? 'hospital' : c.doctorId || c.doctorEmployeeId ? 'doctor' : 'none';
    const key = kind === 'doctor' ? (c.doctorId ? `u${c.doctorId}` : `e${c.doctorEmployeeId}`) : kind;
    const label = kind === 'doctor' ? `د. ${c.doctorName || ''}` : kind === 'hospital' ? 'الإدارة (بدون نصيب طبيب)' : 'بدون طبيب محدد';
    const g = groups.get(key) || { key, kind, label, items: [] };
    g.items.push(c);
    groups.set(key, g);
  }
  return [...groups.values()];
}
const groupTotal = (g: ChargeGroup) => (g.items.every((c) => c.lineTotal != null) ? g.items.reduce((n, c) => n + Number(c.lineTotal), 0) : null);

// Who gave a service: a doctor of the case team, or nobody (the administration keeps the revenue).
const HOSPITAL = 'hospital';
const LEVEL_OPTIONS: [string, string][] = [['resident', 'مقيم'], ['specialist', 'أخصائي'], ['consultant', 'استشاري']];
const doctorBody = (key: string) => {
  const [kind, id] = key.split(':');
  return kind === 'user' ? { doctorId: Number(id) } : kind === 'employee' ? { doctorEmployeeId: Number(id) } : {};
};

const STATUS: Record<string, string> = { waiting: 'بانتظار الفرز', triaged: 'مفروز', in_treatment: 'تحت العلاج', admitted: 'داخل', discharged: 'خرج', left: 'انصرف' };
const LEVELS: [string, string][] = [['1', '1 — حرج'], ['2', '2 — عاجل جداً'], ['3', '3 — عاجل'], ['4', '4 — أقل إلحاحاً'], ['5', '5 — غير عاجل']];
const diagnosticCharge = (c: Charge) => ['lab', 'radiology'].includes(c.category || '');
const diagnostic = (s: Service) => ['lab', 'radiology'].includes(s.category);
const val = (f: FormData, k: string) => String(f.get(k) || '').trim();

function TicketDetail({ id, services, doctors, onChanged, onClosed }: { id: number; services: Service[]; doctors: ErDoctor[]; onChanged(): Promise<unknown>; onClosed(): void }) {
  const canTriage = can('er:triage');
  const canManage = can('er:manage');
  const d = useLoad(() => api<Detail>(`/er/tickets/${id}`), String(id));
  const ch = useLoad(() => api<Charges>(`/er/tickets/${id}/charges`), String(id));
  const { busy, run } = useAction();
  const [lab, setLab] = useState('');
  const [svc, setSvc] = useState('');
  const [qty, setQty] = useState('1');
  const [by, setBy] = useState('');
  const [newDoc, setNewDoc] = useState('');
  const [editing, setEditing] = useState<{ id: number; qty: string; by: string } | null>(null);
  const [newLevel, setNewLevel] = useState('resident');
  const labs = services.filter(diagnostic);
  const others = services.filter((s) => !diagnostic(s));
  const t = d.data;
  const team = t?.team || [];
  // With one doctor on the case he is the obvious choice; with several, the user must pick, so nothing lands on the first by accident.
  const byValue = by || (team.length === 0 ? HOSPITAL : team.length === 1 ? team[0].key : '');
  const reloadBoth = async () => { await Promise.all([d.reload(), onChanged()]); };

  const addCharge = (serviceId: number, quantity: number) => run(async () => {
    const s = services.find((x) => x.id === serviceId);
    if (!s) throw new Error('لا توجد تحاليل أو أشعة في قائمة الخدمات');
    if (!Number.isInteger(quantity) || quantity < 1) throw new Error('الكمية غير صحيحة');
    const who = byValue;
    if (!who) throw new Error('اختر من قدّم الخدمة أولاً');
    await api(`/er/tickets/${id}/charges`, { serviceId, quantity, chargeType: diagnostic(s) ? s.category : 'service',
      ...(who === HOSPITAL ? { revenueTo: 'hospital' } : { ...doctorBody(who), revenueTo: 'doctor' }) });
    if (diagnostic(s)) toast.success(`أُرسل طلب ${s.nameAr} للمعمل/الأشعة`);
    await ch.reload();
  });
  const keyOf = (c: Charge) => (c.revenueTo === 'hospital' ? HOSPITAL : c.doctorId ? `user:${c.doctorId}` : c.doctorEmployeeId ? `employee:${c.doctorEmployeeId}` : '');
  const startEdit = (c: Charge) => setEditing({ id: c.id, qty: String(c.quantity), by: keyOf(c) });
  const saveEdit = (c: Charge) => run(async () => {
    if (!editing) return;
    const qty = Number(editing.qty);
    const body: Record<string, unknown> = {};
    if (!diagnosticCharge(c) && qty !== c.quantity) {
      if (!Number.isInteger(qty) || qty < 1) throw new Error('الكمية غير صحيحة');
      body.quantity = qty;
    }
    if (editing.by && editing.by !== keyOf(c)) Object.assign(body, editing.by === HOSPITAL ? { revenueTo: 'hospital' } : { ...doctorBody(editing.by), revenueTo: 'doctor' });
    if (!Object.keys(body).length) { setEditing(null); return; }
    await api(`/er/tickets/${id}/charges/${c.id}`, body, { method: 'PATCH' });
    toast.success('تم تعديل الخدمة');
    setEditing(null);
    await ch.reload();
  });
  const removeCharge = (c: Charge) => run(async () => {
    if (!(await confirmDialog('حذف خدمة', `حذف "${c.serviceName}" من تذكرة الطوارئ؟${diagnosticCharge(c) ? ' سيُلغى طلبها في المعمل أو الأشعة.' : ''}`, 'حذف'))) return;
    await api(`/er/tickets/${id}/charges/${c.id}`, undefined, { method: 'DELETE' });
    toast.success('تم حذف الخدمة');
    if (editing?.id === c.id) setEditing(null);
    await ch.reload();
  });
  const addMember = () => run(async () => {
    if (!newDoc) throw new Error('اختر الطبيب');
    await api(`/er/tickets/${id}/team`, { ...doctorBody(newDoc), level: newLevel });
    toast.success('أُضيف الطبيب لفريق الحالة');
    setNewDoc('');
    await d.reload();
  });
  const removeMember = (m: TeamMember) => run(async () => {
    await api(`/er/tickets/${id}/team/${m.id}`, undefined, { method: 'DELETE' });
    if (by === m.key) setBy('');
    await d.reload();
  });
  const payRequest = () => run(async () => {
    const inv = await api<{ invoiceNumber: string; total?: string }>(`/er/tickets/${id}/payment-request`, {});
    toast.success(`أُرسل طلب السداد للخزنة — فاتورة ${inv.invoiceNumber}${inv.total ? ` بإجمالي ${inv.total}` : ''}`);
    await ch.reload();
  });
  const canPay = !!ch.data?.charges.some((c) => !c.invoiceId);
  const onChargeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' || (e.target as HTMLElement).tagName === 'BUTTON' || !canPay) return;
    e.preventDefault();
    void payRequest();
  };
  const triage = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      const vitals: Record<string, string | number> = {};
      if (val(f, 'temp')) vitals.temp = val(f, 'temp');
      if (val(f, 'bp')) vitals.bp = val(f, 'bp');
      if (val(f, 'pulse')) vitals.pulse = Number(val(f, 'pulse'));
      if (val(f, 'spo2')) vitals.spo2 = Number(val(f, 'spo2'));
      await api(`/er/tickets/${id}/triage`, { triageLevel: Number(val(f, 'level')), vitals });
      toast.success('تم تسجيل الفرز');
      await reloadBoth();
    });
  };
  const saveTicket = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      await api(`/er/tickets/${id}`, { complaint: val(f, 'complaint'), manualTicketRef: val(f, 'manualRef'), companionName: val(f, 'cName'), companionPhone: val(f, 'cPhone'), companionRelation: val(f, 'cRel') }, { method: 'PATCH' });
      toast.success('تم حفظ بيانات التذكرة');
      await reloadBoth();
    });
  };
  const close = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      await api(`/er/tickets/${id}/close`, { status: val(f, 'status'), disposition: val(f, 'disposition') });
      toast.success('تم إغلاق التذكرة');
      onClosed();
      await onChanged();
    });
  };

  if (!t) return <section className="panel">{d.error ? <p className="message error">{d.error.message}</p> : <div className="muted">جارٍ التحميل…</div>}</section>;
  const v = t.vitals || {};
  const vit = [v.temp && `حرارة ${v.temp}`, v.bp && `ضغط ${v.bp}`, v.pulse && `نبض ${v.pulse}`, v.spo2 && `أكسجين ${v.spo2}%`].filter((x): x is string => !!x);
  const comp = t.companion || {};

  return (
    <section className="panel" key={t.id}>
      <div className="panel-title"><span>{`${t.patientName} · ${t.mrn}`}</span><span className="badge"><bdi>{t.ticketNumber}</bdi> · <span>{STATUS[t.status] || t.status}</span></span></div>
      {!!t.allergies?.length && <div className="allergy">{`حساسية: ${t.allergies.join('، ')}`}</div>}
      <div className="muted vitals">{vit.length ? vit.map((x, i) => <span key={x}>{i > 0 && ' · '}<span>{x}</span></span>) : 'لا توجد علامات حيوية مسجلة'}</div>

      <div className="panel-title sub">الفرز</div>
      <form onSubmit={triage} key={`tr-${t.triageLevel}-${v.temp}-${v.bp}`}>
        <div className="row3">
          <div className="field"><label htmlFor="er-level">الدرجة</label><select id="er-level" name="level" defaultValue={String(t.triageLevel || 3)}>{['1', '2', '3', '4', '5'].map((n) => <option key={n}>{n}</option>)}</select></div>
          <div className="field"><label htmlFor="er-temp">حرارة</label><input id="er-temp" name="temp" inputMode="decimal" defaultValue={v.temp || ''} /></div>
          <div className="field"><label htmlFor="er-bp">ضغط</label><input id="er-bp" name="bp" defaultValue={v.bp || ''} /></div>
        </div>
        <div className="row3">
          <div className="field"><label htmlFor="er-pulse">نبض</label><input id="er-pulse" name="pulse" inputMode="numeric" defaultValue={v.pulse ?? ''} /></div>
          <div className="field"><label htmlFor="er-spo2">أكسجين %</label><input id="er-spo2" name="spo2" inputMode="numeric" defaultValue={v.spo2 ?? ''} /></div>
          <div className="field end"><button className="btn" type="submit" disabled={busy || !canTriage}>تسجيل الفرز</button></div>
        </div>
      </form>
      <div className="actions">
        <button className="btn" type="button" disabled={busy || !canManage} onClick={() => void run(async () => { await api(`/er/tickets/${id}/start`, {}); toast.success('بدأ العلاج'); await reloadBoth(); })}>بدء العلاج</button>
      </div>

      <details className="er-details">
        <summary>بيانات التذكرة والمرافق</summary>
        <form onSubmit={saveTicket}>
          <div className="row2">
            <div className="field"><label htmlFor="er-ec">الشكوى</label><input id="er-ec" name="complaint" defaultValue={t.complaint || ''} /></div>
            <div className="field"><label htmlFor="er-em">رقم التذكرة اليدوية</label><input id="er-em" name="manualRef" defaultValue={t.manualTicketRef || ''} /></div>
          </div>
          <div className="row3">
            <div className="field"><label htmlFor="er-cn">اسم المرافق</label><input id="er-cn" name="cName" defaultValue={comp.name || ''} /></div>
            <div className="field"><label htmlFor="er-cp">هاتف المرافق</label><input id="er-cp" name="cPhone" inputMode="tel" defaultValue={comp.phone || ''} /></div>
            <div className="field"><label htmlFor="er-cr">صلة القرابة</label><input id="er-cr" name="cRel" defaultValue={comp.relation || ''} /></div>
          </div>
          <div className="actions"><button className="btn" type="submit" disabled={busy}>حفظ البيانات</button></div>
        </form>
      </details>

      <div className="panel-title sub">أطباء الحالة</div>
      <ul className="er-team">
        {team.length ? team.map((m) => (
          <li key={`${m.level}-${m.id}`}>
            <span className={`badge lvl-${m.level}`}>{m.levelLabel}</span>
            <bdi translate="no">{m.name}</bdi>
            {m.level !== 'responsible' && <button className="btn btn-sm btn-ghost" type="button" disabled={busy} onClick={() => void removeMember(m)} aria-label={`إزالة ${m.name} من فريق الحالة`}>إزالة</button>}
          </li>
        )) : <li className="muted">لم يُحدد طبيب للحالة بعد</li>}
      </ul>
      <div className="row3">
        <div className="field"><label htmlFor="er-newdoc">إضافة طبيب</label><select id="er-newdoc" value={newDoc} onChange={(e) => setNewDoc(e.target.value)}><option value="">اختر الطبيب</option>{doctors.filter((x) => !team.some((m) => m.key === x.key)).map((x) => <option key={x.key} value={x.key}>{x.specialties.length ? `${x.name} — ${x.specialties.join('، ')}` : x.name}</option>)}</select></div>
        <div className="field"><label htmlFor="er-newlvl">الدرجة</label><select id="er-newlvl" value={newLevel} onChange={(e) => setNewLevel(e.target.value)} data-no-search>{LEVEL_OPTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="field end"><button className="btn" type="button" disabled={busy || !newDoc} onClick={() => void addMember()}>إضافة للفريق</button></div>
      </div>

      <div onKeyDown={onChargeKey}>
        <div className="field"><label htmlFor="er-by">الخدمة قدّمها</label>
          <select id="er-by" value={byValue} onChange={(e) => setBy(e.target.value)} data-no-search>
            {!byValue && <option value="">اختر من قدّم الخدمة</option>}
            {team.map((m) => <option key={m.key} value={m.key}>{`${m.name} (${m.levelLabel})`}</option>)}
            <option value={HOSPITAL}>الإدارة (الإيراد للمستشفى بدون نصيب طبيب)</option>
          </select>
        </div>
        <div className="panel-title sub">طلبات المعمل والأشعة</div>
        <div className="row3">
          <div className="field span2"><label htmlFor="er-lab">التحليل أو الأشعة</label><select id="er-lab" value={lab || String(labs[0]?.id ?? '')} onChange={(e) => setLab(e.target.value)}>{labs.map((s) => <option key={s.id} value={s.id}>{withPrice(s.nameAr, s.price)}</option>)}</select></div>
          <div className="field end"><button className="btn" type="button" disabled={busy} onClick={() => void addCharge(Number(lab || labs[0]?.id), 1)}>إضافة الطلب</button></div>
        </div>
        <div className="panel-title sub"><span>الخدمات المقدمة</span>
          <ExportButtons title="خدمات الطوارئ المقدمة" subtitle={`${t.patientName} · ${t.mrn} · ${t.ticketNumber}`} rows={ch.data?.charges} columns={[
            { label: 'الخدمة', value: (c) => c.serviceName }, { label: 'الكمية', type: 'number', value: (c) => c.quantity },
            { label: 'قدّمها', value: (c) => (c.revenueTo === 'hospital' ? 'الإدارة' : c.doctorName || '') },
            ...(ch.data?.runningTotal != null ? [{ label: 'القيمة', type: 'money' as const, total: true, value: (c: Charges['charges'][number]) => c.lineTotal }] : []), { label: 'الحالة', tr: true, value: (c) => (c.invoiceId ? 'أُرسلت للخزنة' : '') }
          ]} /></div>
        <div className="row3">
          <div className="field span2"><label htmlFor="er-svc">الخدمة</label><select id="er-svc" value={svc || String(others[0]?.id ?? '')} onChange={(e) => setSvc(e.target.value)}>{others.map((s) => <option key={s.id} value={s.id}>{withPrice(s.nameAr, s.price)}</option>)}</select></div>
          <div className="field"><label htmlFor="er-qty">الكمية</label><input id="er-qty" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></div>
        </div>
        <div className="actions">
          <button className="btn" type="button" disabled={busy} onClick={() => void addCharge(Number(svc || others[0]?.id), Number(qty))}>إضافة</button>
          <button className="btn btn-primary" type="button" disabled={busy || !canPay} onClick={() => void payRequest()}>إرسال طلب السداد للخزنة (Enter)</button>
        </div>
        <div className="muted charges">
          {groupCharges(ch.data?.charges || []).map((g) => {
            const sum = groupTotal(g);
            return (
              <section key={g.key} className={`charge-group ${g.kind}`} aria-label={g.label}>
                <div className="charge-group-head"><strong><bdi translate="no">{g.label}</bdi></strong><span>{`${g.items.length} خدمة${sum != null ? ` · ${sum}` : ''}`}</span></div>
                {g.items.map((c) => (
                  <div key={c.id} className="charge-line">
                    <div className="charge-row">
                      <span><bdi>{c.serviceName}</bdi>{` × ${c.quantity}${c.lineTotal != null ? ` = ${c.lineTotal}` : ''}`}{c.invoiceId && <span className="sent"> · أُرسلت للخزنة</span>}</span>
                      {!c.invoiceId && editing?.id !== c.id && can('er:create') && (
                        <span className="charge-actions">
                          <button className="btn btn-sm btn-ghost" type="button" disabled={busy} onClick={() => startEdit(c)} aria-label={`تعديل ${c.serviceName}`}>تعديل</button>
                          <button className="btn btn-sm btn-ghost danger" type="button" disabled={busy} onClick={() => void removeCharge(c)} aria-label={`حذف ${c.serviceName}`}>حذف</button>
                        </span>
                      )}
                    </div>
                    {editing?.id === c.id && (
                      <div className="charge-edit">
                        {!diagnosticCharge(c) && <div className="field"><label htmlFor={`er-eq-${c.id}`}>الكمية</label><input id={`er-eq-${c.id}`} inputMode="numeric" value={editing.qty} onChange={(e) => setEditing({ ...editing, qty: e.target.value })} /></div>}
                        <div className="field"><label htmlFor={`er-eb-${c.id}`}>قدّمها</label>
                          <select id={`er-eb-${c.id}`} value={editing.by} onChange={(e) => setEditing({ ...editing, by: e.target.value })} data-no-search>
                            {!editing.by && <option value="">اختر من قدّم الخدمة</option>}
                            {team.map((m) => <option key={m.key} value={m.key}>{`${m.name} (${m.levelLabel})`}</option>)}
                            <option value={HOSPITAL}>الإدارة (الإيراد للمستشفى بدون نصيب طبيب)</option>
                          </select>
                        </div>
                        <div className="actions"><button className="btn btn-primary btn-sm" type="button" disabled={busy} onClick={() => void saveEdit(c)}>حفظ</button><button className="btn btn-sm" type="button" disabled={busy} onClick={() => setEditing(null)}>إلغاء</button></div>
                      </div>
                    )}
                  </div>
                ))}
              </section>
            );
          })}
          {ch.data?.runningTotal != null && <strong>{`الإجمالي: ${ch.data.runningTotal}`}</strong>}
        </div>
      </div>

      <div className="panel-title sub">إغلاق التذكرة</div>
      <form onSubmit={close}>
        <div className="row2">
          <div className="field"><label htmlFor="er-cs">النتيجة</label><select id="er-cs" name="status"><option value="discharged">خروج من الطوارئ</option><option value="admitted">دخول المستشفى</option><option value="left">انصراف بدون علاج</option></select></div>
          <div className="field"><label htmlFor="er-disp">ملاحظات</label><input id="er-disp" name="disposition" /></div>
        </div>
        <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy || !canManage}>إغلاق</button></div>
      </form>
    </section>
  );
}

export function Screen() {
  const canCreate = can('er:create');
  const tickets = useLoad(() => api<Ticket[]>('/er/tickets'));
  const services = useLoad(() => api<Service[]>('/services').catch(() => [] as Service[]));
  const doctors = useLoad(() => api<ErDoctor[]>('/er/doctors').catch(() => [] as ErDoctor[]));
  const [current, setCurrent] = useState<number | null>(null);
  const [patient, setPatient] = useState<PatientHit | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [pickKey, setPickKey] = useState(0);
  const { busy, run } = useAction();
  useLive(['er', 'billing', 'orders', 'lab', 'radiology'], () => void tickets.reload());
  useEffect(() => { if (!window.session?.token) window.session?.logout(); }, []);

  const openTicket = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      if (!patient) throw new Error('اختر المريض أولاً');
      if (!val(f, 'complaint')) throw new Error('أدخل الشكوى');
      const manual = val(f, 'manualRef');
      const ticket = await api<Ticket>('/er/tickets', {
        patientId: patient.id, complaint: val(f, 'complaint'), triageLevel: val(f, 'level') ? Number(val(f, 'level')) : undefined,
        isManual: manual ? true : undefined, manualTicketRef: manual || undefined,
        companionName: val(f, 'cName') || undefined, companionPhone: val(f, 'cPhone') || undefined, companionRelation: val(f, 'cRel') || undefined
      });
      toast.success(`تم فتح تذكرة ${ticket.ticketNumber}`);
      form.reset(); setPatient(null); setPickKey((k) => k + 1);
      await tickets.reload();
      setCurrent(ticket.id);
    });
  };
  const newPatient = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body = Object.fromEntries([...new FormData(form)].filter(([, v]) => v !== ''));
    void run(async () => {
      const p = await api<PatientHit>('/patients', body, { idempotencyKey: newKey() });
      form.reset(); setShowNew(false); setPatient(p); setPickKey((k) => k + 1);
      document.getElementById('er-complaint')?.focus();
    });
  };

  return (
    <>
      <div className="page-header page-header-row">
        <h1 className="page-title">الطوارئ</h1>
      </div>
      {tickets.error && <p className="message error" role="alert">{tickets.error.message}</p>}
      <div className="er-grid">
        <div>
          <section className="panel">
            <div className="panel-title"><span>لوحة الطوارئ</span>
              <ExportButtons title="لوحة الطوارئ" rows={tickets.data} columns={[
                { label: 'التذكرة', value: (x) => x.ticketNumber }, { label: 'المريض', value: (x) => x.patientName }, { label: 'الرقم الطبي', value: (x) => x.mrn },
                { label: 'الشكوى', value: (x) => x.complaint }, { label: 'درجة الفرز', value: (x) => (x.triageLevel ? LEVELS.find(([k]) => k === String(x.triageLevel))?.[1] : '') },
                { label: 'الحالة', tr: true, value: (x) => STATUS[x.status] || x.status }, { label: 'الطبيب', value: (x) => x.doctorName }, { label: 'التخصص', value: (x) => x.doctorSpecialty }
              ]} /><button className="btn btn-sm" type="button" onClick={() => void tickets.reload()}>تحديث</button></div>
            {!tickets.data ? <div className="muted">جارٍ التحميل…</div> : tickets.data.length ? tickets.data.map((t) => (
              <div key={t.id} role="button" tabIndex={0} className={`ticket${current === t.id ? ' active' : ''}`} onClick={() => setCurrent(t.id)} onKeyDown={(e) => { if (e.key === 'Enter') setCurrent(t.id); }}>
                <div className={`triage t${t.triageLevel || 'n'}`}>{t.triageLevel || '—'}</div>
                <div className="grow">
                  <div className="name">{`${t.patientName} · ${t.mrn}`}</div>
                  <div className="meta"><span>{t.complaint}</span> · <span>{STATUS[t.status] || t.status}</span>{t.doctorName && <span>{` · د. ${t.doctorName}${t.doctorSpecialty ? ` (${t.doctorSpecialty})` : ''}`}</span>}</div>
                </div>
                <span className="badge">{t.ticketNumber}</span>
              </div>
            )) : <div className="muted">لا توجد حالات نشطة</div>}
          </section>

          <section className="panel">
            <div className="panel-title"><span>تذكرة جديدة</span></div>
            <PatientPicker key={pickKey} label="بحث عن مريض" value={patient} onChange={setPatient} />
            <div className="actions"><button className="btn" type="button" onClick={() => setShowNew(!showNew)}>مريض جديد</button></div>
            {showNew && (
              <form className="new-patient" onSubmit={newPatient}>
                <div className="row2">
                  <div className="field"><label htmlFor="np-name">الاسم الكامل *</label><input id="np-name" name="fullName" required maxLength={200} /></div>
                  <div className="field"><label htmlFor="np-phone">الهاتف *</label><input id="np-phone" name="phone" required maxLength={20} inputMode="tel" /></div>
                </div>
                <div className="row2">
                  <div className="field"><label htmlFor="np-nid">رقم الهوية</label><input id="np-nid" name="nationalId" maxLength={20} /></div>
                  <div className="field"><label htmlFor="np-dob">تاريخ الميلاد</label><input id="np-dob" name="dateOfBirth" type="date" /></div>
                </div>
                <div className="row2">
                  <div className="field"><label htmlFor="np-g">النوع</label><select id="np-g" name="gender"><option value="">—</option><option value="male">ذكر</option><option value="female">أنثى</option></select></div>
                  <div className="field"><label htmlFor="np-addr">العنوان</label><input id="np-addr" name="address" maxLength={500} /></div>
                </div>
                <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ المريض</button></div>
              </form>
            )}
            <form onSubmit={openTicket}>
              <div className="row2">
                <div className="field"><label htmlFor="er-complaint">الشكوى</label><input id="er-complaint" name="complaint" /></div>
                <div className="field"><label htmlFor="er-nl">درجة الفرز</label><select id="er-nl" name="level"><option value="">غير مفروز</option>{LEVELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
              </div>
              <div className="row2">
                <div className="field"><label htmlFor="er-cn2">اسم المرافق</label><input id="er-cn2" name="cName" /></div>
                <div className="field"><label htmlFor="er-cp2">هاتف المرافق</label><input id="er-cp2" name="cPhone" inputMode="tel" /></div>
              </div>
              <div className="row2">
                <div className="field"><label htmlFor="er-cr2">صلة القرابة</label><input id="er-cr2" name="cRel" /></div>
                <div className="field"><label htmlFor="er-mr">رقم التذكرة اليدوية (تمريض)</label><input id="er-mr" name="manualRef" /></div>
              </div>
              <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy || !canCreate}>فتح التذكرة</button></div>
            </form>
          </section>
        </div>

        {current && <TicketDetail key={current} id={current} services={services.data || []} doctors={doctors.data || []} onChanged={tickets.reload} onClosed={() => setCurrent(null)} />}
      </div>
    </>
  );
}
