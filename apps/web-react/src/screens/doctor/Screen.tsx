import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ask, editRecord, hasRole, lang, patch, print, reasonField, toast, user } from '../../lib/legacy';
import { useAction, useListNav, useLive, useLoad } from '../../lib/hooks';
import { escapeHtml as esc } from '../../lib/html';
import { ExportButtons } from '../../components/ExportButtons';

type Visit = { id: number; patientId: number; patientName?: string; patientMrn?: string; visitNumber: string; specialty?: string; queueNumber?: number; queueStatus?: string; openedAt: string };
type Note = { id: number; doctorId?: number; doctorName?: string; createdAt: string; specialty?: string; chiefComplaint?: string; history?: string; examination?: string; diagnosis?: string[]; plan?: string; visitId?: number };
type Order = { id: number; orderType: string; priority: string; status: string; orderedByName?: string; items?: Array<{ name?: string; description?: string }> };
type Encounter = { visit: Visit; patient: { id: number; fullName: string; mrn: string; gender?: string; bloodType?: string; phone?: string; allergies?: string[] }; notes: Note[]; orders: Order[] };
type Alert = { severity: string; message: string };
type RxItem = { drugName: string; genericName?: string; strengthMg?: string; doseText?: string; timesPerDay?: string; durationDays?: string; quantity?: string; route: string; instructions?: string };
type Rx = { id: number; rxNumber: string; status: string; createdAt: string; prescriberName?: string; patientName: string; mrn?: string; allergies: string[]; notes?: string; alerts: Alert[]; items: RxItem[] };
type Line = { key: number; itemId?: number; drugName: string; genericName: string; strengthMg: string; timesPerDay: string; durationDays: string; quantity: string; qtyTouched?: boolean; route: string; instructions: string };
type Drug = { itemId: number; name: string; genericName?: string; inStock?: boolean };

const STATUS: Record<string, string> = { pending: 'بانتظار السداد', paid: 'مدفوع', in_progress: 'جارٍ التنفيذ', completed: 'مكتمل', cancelled: 'ملغي' };
const NEXT: Record<string, string> = { pending: 'paid', paid: 'in_progress', in_progress: 'completed' };
const ROUTE: Record<string, string> = { oral: 'بالفم', iv: 'وريدي', im: 'عضلي', sc: 'تحت الجلد', topical: 'موضعي', inhaled: 'استنشاق', rectal: 'شرجي', sublingual: 'تحت اللسان', ophthalmic: 'قطرة عين', otic: 'قطرة أذن', nasal: 'بالأنف', other: 'أخرى' };
const SEV: Record<string, [string, string]> = { contraindicated: ['ممنوع', 'danger'], major: ['خطير', 'danger'], moderate: ['متوسط', 'warning'], minor: ['بسيط', 'info'] };
const RX_STATUS: Record<string, [string, string]> = { active: ['نشطة', 'info'], partially_dispensed: ['صُرفت جزئياً', 'warning'], dispensed: ['صُرفت', 'success'], cancelled: ['ملغاة', 'danger'], completed: ['منتهية', ''] };
const SPECIALTIES = ['عام', 'باطنة', 'أطفال', 'عظام', 'نساء وتوليد', 'جراحة', 'جلدية'];
const dt = (d: string) => new Date(d).toLocaleString('ar-EG-u-nu-latn');
const split = (s: string) => s.split(/[،,]/).map((x) => x.trim()).filter(Boolean);
let lineSeq = 0;
const blankLine = (): Line => ({ key: ++lineSeq, drugName: '', genericName: '', strengthMg: '', timesPerDay: '', durationDays: '', quantity: '', route: 'oral', instructions: '' });
const toItems = (lines: Line[]) => lines.filter((l) => l.drugName.trim()).map((l) => ({
  itemId: l.itemId, drugName: l.drugName.trim(), genericName: l.genericName.trim() || undefined, strengthMg: l.strengthMg || undefined,
  timesPerDay: l.timesPerDay || undefined, durationDays: l.durationDays || undefined, quantity: l.quantity || undefined, route: l.route, instructions: l.instructions.trim() || undefined
}));
function rxDose(i: RxItem) {
  const en = lang() === 'en';
  return [i.strengthMg ? `${i.strengthMg} ${en ? 'mg' : 'مجم'}` : i.doseText, i.timesPerDay ? (en ? `${i.timesPerDay}× a day` : `${i.timesPerDay} مرات يومياً`) : '', i.durationDays ? (en ? `${i.durationDays} days` : `${i.durationDays} يوم`) : '']
    .filter(Boolean).map((x) => ` · ${x}`).join('');
}
function rxPrint(rx: Rx) {
  const rows = rx.items.map((i) => `<tr><td>${esc(i.drugName)}${i.genericName ? `<div class="sub">${esc(i.genericName)}</div>` : ''}</td>
    <td>${i.strengthMg ? `${esc(i.strengthMg)} مجم` : esc(i.doseText || '')}</td><td>${esc(ROUTE[i.route] || i.route)}</td>
    <td>${i.timesPerDay ? `${esc(i.timesPerDay)} مرات يومياً` : ''}</td><td>${i.durationDays ? `${esc(i.durationDays)} يوم` : ''}</td>
    <td>${esc(i.quantity)}</td><td>${esc(i.instructions || '')}</td></tr>`).join('');
  print('openPrintWindow', rx.rxNumber, `
    <div class="head"><div><div class="brand">وصفة طبية</div><div class="sub">${esc(rx.rxNumber)}</div></div>
      <div class="meta">${esc(dt(rx.createdAt))}<br>${esc(rx.prescriberName || '')}</div></div>
    <p><strong>${esc(rx.patientName)}</strong> · ${esc(rx.mrn || '')}${rx.allergies.length ? ` · <strong>حساسية: ${esc(rx.allergies.join('، '))}</strong>` : ''}</p>
    <table><thead><tr><th>الدواء</th><th>الجرعة</th><th>الطريقة</th><th>المرات</th><th>المدة</th><th>الكمية</th><th>تعليمات</th></tr></thead><tbody>${rows}</tbody></table>
    ${rx.notes ? `<p>${esc(rx.notes)}</p>` : ''}
    <div class="foot">توقيع الطبيب: ____________________</div>`);
}

function Prescription({ enc }: { enc: Encounter }) {
  const [lines, setLines] = useState<Line[]>(() => [blankLine()]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [override, setOverride] = useState('');
  const [notes, setNotes] = useState('');
  const [drugs, setDrugs] = useState<Drug[]>([]);
  const formulary = useRef(new Map<string, Drug>());
  const overrideRef = useRef<HTMLInputElement>(null);
  const list = useLoad(() => api<Rx[]>(`/prescriptions?patientId=${enc.patient.id}&limit=10`), String(enc.patient.id));
  const { busy, run } = useAction();
  const lookupTerm = lines.map((l) => l.drugName).join('\u0001');
  const lookup = useRef('');
  const serious = alerts.some((a) => a.severity === 'contraindicated' || a.severity === 'major');

  useEffect(() => {
    const items = toItems(lines);
    const id = setTimeout(() => {
      if (!items.length) { setAlerts([]); return; }
      api<Alert[]>('/prescriptions/check', { patientId: enc.patient.id, items }).then(setAlerts).catch(() => { /* a half-typed line is checked again on the next change */ });
    }, 500);
    return () => clearTimeout(id);
  }, [lines, enc.patient.id]);
  useEffect(() => {
    const q = lookup.current;
    if (q.length < 2) return;
    const id = setTimeout(() => {
      api<Drug[]>(`/prescriptions/formulary?q=${encodeURIComponent(q)}`).catch(() => [] as Drug[]).then((found) => { for (const d of found) formulary.current.set(d.name, d); setDrugs(found); });
    }, 250);
    return () => clearTimeout(id);
  }, [lookupTerm]);

  const update = (key: number, k: keyof Line, v: string) => setLines((ls) => ls.map((l) => {
    if (l.key !== key) return l;
    const n: Line = { ...l, [k]: v };
    if (k === 'quantity') n.qtyTouched = true;
    if ((k === 'timesPerDay' || k === 'durationDays') && !n.qtyTouched) { const t = Number(n.timesPerDay), d = Number(n.durationDays); if (t > 0 && d > 0) n.quantity = String(Math.ceil(t * d)); }
    if (k === 'drugName') {
      lookup.current = v.trim();
      const hit = formulary.current.get(v.trim());
      n.itemId = hit?.itemId;
      if (hit && !n.genericName) n.genericName = hit.genericName || '';
    }
    return n;
  }));
  const remove = (key: number) => setLines((ls) => { const rest = ls.filter((l) => l.key !== key); return rest.length ? rest : [blankLine()]; });
  const save = () => void run(async () => {
    const items = toItems(lines);
    if (!items.length) throw new Error('أضف دواءً واحدًا على الأقل');
    try {
      const rx = await api<Rx>('/prescriptions', { patientId: enc.patient.id, visitId: enc.visit.id, items, notes: notes.trim() || undefined, overrideReason: override.trim() || undefined });
      toast.success(`تم حفظ الوصفة ${rx.rxNumber}`);
      setLines([blankLine()]); setOverride(''); setNotes(''); setAlerts([]);
      await list.reload();
    } catch (err) {
      const a = (err as { details?: { alerts?: Alert[] } }).details?.alerts;
      if (a) { setAlerts(a); setTimeout(() => overrideRef.current?.focus()); }
      throw err;
    }
  });
  const cancel = (rx: Rx) => void run(async () => {
    const v = await ask({ title: 'إلغاء الوصفة', saveLabel: 'إلغاء الوصفة', fields: [reasonField('سبب إلغاء الوصفة')] });
    if (!v) return;
    await api(`/prescriptions/${rx.id}/cancel`, { reason: v.reason });
    toast.success('تم إلغاء الوصفة');
    await list.reload();
  });

  return (
    <section className="panel">
      <div className="panel-title"><span>الوصفة الطبية</span><button className="btn" type="button" onClick={() => setLines((ls) => [...ls, blankLine()])}>إضافة دواء</button></div>
      <datalist id="rx-formulary">{drugs.map((d) => <option key={d.itemId} value={d.name} label={[d.genericName, d.inStock ? 'متوفر' : 'غير متوفر بالصيدلية'].filter(Boolean).join(' · ')} />)}</datalist>
      <div className="rx-lines">
        {lines.map((l, i) => {
          const id = (k: string) => `rx${l.key}-${k}`;
          const input = (k: keyof Line, label: string, extra: Record<string, unknown> = {}) => (
            <div className="field"><label htmlFor={id(k)}>{label}</label><input id={id(k)} value={String(l[k] ?? '')} onChange={(e) => update(l.key, k, e.target.value)} {...extra} /></div>
          );
          return (
            <div className="rx-line" key={l.key}>
              {input('drugName', 'الدواء', { list: 'rx-formulary', maxLength: 200, autoComplete: 'off', autoFocus: i > 0 && i === lines.length - 1 })}
              {input('genericName', 'الاسم العلمي', { maxLength: 200, placeholder: 'مثال: amoxicillin' })}
              {input('strengthMg', 'التركيز (مجم)', { type: 'number', min: 0, step: 0.01, inputMode: 'decimal' })}
              {input('timesPerDay', 'مرات / يوم', { type: 'number', min: 0.25, max: 24, step: 0.25 })}
              {input('durationDays', 'المدة (يوم)', { type: 'number', min: 1, max: 365, step: 1 })}
              {input('quantity', 'الكمية', { type: 'number', min: 1, step: 1 })}
              <div className="field"><label htmlFor={id('route')}>طريقة الإعطاء</label><select id={id('route')} value={l.route} onChange={(e) => update(l.key, 'route', e.target.value)} data-no-search>{Object.entries(ROUTE).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></div>
              <button className="btn btn-ghost rx-remove" type="button" aria-label="حذف الدواء" onClick={() => remove(l.key)}>حذف</button>
              <div className="wide">{input('instructions', 'تعليمات للمريض', { maxLength: 300, placeholder: 'بعد الأكل' })}</div>
            </div>
          );
        })}
      </div>
      <div className="rx-alerts" role="status" aria-live="polite">
        {alerts.map((a, i) => { const [label, cls] = SEV[a.severity] || [a.severity, 'info']; return <div key={i} className={`flag ${cls}`}><span className="sev">{label}</span><span>{a.message}</span></div>; })}
      </div>
      {serious && <div className="field"><label htmlFor="rx-override">سبب تجاوز التنبيهات الخطيرة (يُحفظ في سجل المراجعة)</label><input id="rx-override" ref={overrideRef} maxLength={500} value={override} onChange={(e) => setOverride(e.target.value)} /></div>}
      <div className="field"><label htmlFor="rx-notes">ملاحظات للصيدلي</label><input id="rx-notes" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      <div className="actions"><button className="btn btn-primary" type="button" disabled={busy} onClick={save}>حفظ الوصفة</button></div>
      <div className="rx-list">
        {list.data?.map((rx) => {
          const [st, cls] = RX_STATUS[rx.status] || [rx.status, ''];
          return (
            <div className="rx-card" key={rx.id}>
              <div className="rx-card-head">
                <div><strong><bdi>{rx.rxNumber}</bdi></strong> <span className="muted">{`${dt(rx.createdAt)} · ${rx.prescriberName || ''}`}</span></div>
                <div><span className={`flag ${cls}`}>{st}</span>{!!rx.alerts.length && <> <span className="flag warning">{`${rx.alerts.length} تنبيه`}</span></>}</div>
              </div>
              <ul>{rx.items.map((i, j) => <li key={j}><bdi translate="no">{i.drugName}</bdi>{rxDose(i)}</li>)}</ul>
              <div className="actions">
                <button className="btn" type="button" onClick={() => rxPrint(rx)}>طباعة</button>
                {rx.status === 'active' && <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => cancel(rx)}>إلغاء</button>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function EncounterView({ visitId, onClosed, onVisits }: { visitId: number; onClosed(): void; onVisits(): Promise<unknown> }) {
  const canWrite = hasRole('doctor', 'general_manager');
  const canPrescribe = hasRole('doctor', 'medical_director');
  const lead = hasRole('medical_director');
  const myId = Number(user()?.id);
  const enc = useLoad(() => api<Encounter>(`/visits/${visitId}/encounter`), String(visitId));
  const history = useLoad(async () => (enc.data ? api<Note[]>(`/patients/${enc.data.patient.id}/notes?limit=10`) : null), `${visitId}-${enc.data?.patient.id}`);
  const { busy, run } = useAction();
  const [noteKey, setNoteKey] = useState(0);
  const [orderKey, setOrderKey] = useState(0);
  const e = enc.data;
  if (!e) return <section className="panel">{enc.error ? <p className="message error">{enc.error.message}</p> : <div className="muted">جارٍ التحميل…</div>}</section>;
  const { visit, patient } = e;

  const saveNote = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    const v = (k: string) => String(f.get(k) || '').trim();
    void run(async () => {
      const diagnosis = split(v('diagnosis'));
      if (!v('chiefComplaint') && !diagnosis.length) throw new Error('أدخل الشكوى أو التشخيص على الأقل');
      await api('/emr/notes', { visitId: visit.id, chiefComplaint: v('chiefComplaint'), history: v('history'), examination: v('examination'), diagnosis, plan: v('plan'), specialty: v('specialty') || visit.specialty || 'عام' });
      toast.success('تم حفظ ملاحظة الزيارة');
      setNoteKey((k) => k + 1);
      await enc.reload();
    });
  };
  const editNote = (n: Note) => void run(async () => {
    const done = await editRecord({
      title: 'تعديل الملاحظة الطبية', values: n,
      fields: [{ key: 'chiefComplaint', label: 'الشكوى', type: 'textarea' }, { key: 'history', label: 'التاريخ المرضي', type: 'textarea' }, { key: 'examination', label: 'الفحص', type: 'textarea' }, { key: 'diagnosis', label: 'التشخيص (افصل بفاصلة)', type: 'tags', wide: true }, { key: 'plan', label: 'الخطة', type: 'textarea' }],
      save: (p) => patch(`/emr/notes/${n.id}`, p)
    });
    if (done) await enc.reload();
  });
  const createOrder = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    void run(async () => {
      const names = split(String(f.get('items') || ''));
      if (!names.length) throw new Error('أدخل فحصاً واحداً على الأقل');
      await api('/emr/orders', { visitId: visit.id, orderType: f.get('type'), items: names.map((name) => ({ name })), priority: f.get('priority'), notes: String(f.get('notes') || '').trim() });
      toast.success('تم إرسال الطلب');
      setOrderKey((k) => k + 1);
      await enc.reload();
    });
  };
  const advance = (o: Order, next: string) => void run(async () => { await api(`/orders/${o.id}/status`, { status: next }); toast.success('تم تحديث حالة الطلب'); await enc.reload(); });
  const cancelOrder = (o: Order) => void run(async () => {
    const v = await ask({ title: 'إلغاء الطلب', saveLabel: 'إلغاء الطلب', fields: [reasonField('سبب الإلغاء')] });
    if (!v) return;
    await api(`/orders/${o.id}/status`, { status: 'cancelled', note: v.reason.trim() });
    toast.success('تم إلغاء الطلب');
    await enc.reload();
  });
  const complete = () => void run(async () => { await api(`/visits/${visit.id}/complete`, {}); toast.success('تم إنهاء الزيارة'); onClosed(); await onVisits(); });

  return (
    <div>
      <section className="panel">
        <div className="patient-head">
          <div>
            <h2>{patient.fullName}</h2>
            <div className="muted">{[patient.mrn, patient.gender === 'male' ? 'ذكر' : patient.gender === 'female' ? 'أنثى' : '', patient.bloodType ? `فصيلة ${patient.bloodType}` : '', patient.phone || ''].filter(Boolean).join(' · ')}</div>
          </div>
          <div className="muted">{`${visit.visitNumber} · ${visit.specialty || 'عام'} · ${dt(visit.openedAt)}`}</div>
        </div>
        {!!patient.allergies?.length && <div className="allergy">{`حساسية: ${patient.allergies.join('، ')}`}</div>}
        <div className="actions head-actions">
          <button className="btn btn-primary" type="button" disabled={busy} onClick={complete}>إنهاء الزيارة</button>
          <button className="btn" type="button" onClick={() => print('printEncounter', e)}>طباعة ملخص الزيارة</button>
        </div>
        <details className="history">
          <summary className="muted">{`التاريخ المرضي السابق (${history.data?.length ?? 0})`}</summary>
          <div className="history-list">
            {history.data && !history.data.length && <div className="muted">لا يوجد تاريخ سابق</div>}
            {history.data?.map((n) => (
              <div className="note" key={n.id}>
                <div className="head">{`${n.doctorName || ''} · ${new Date(n.createdAt).toLocaleDateString('ar-EG-u-nu-latn')}`}</div>
                {n.chiefComplaint && <div>{`الشكوى: ${n.chiefComplaint}`}</div>}
                {!!n.diagnosis?.length && <div translate="no">{`التشخيص: ${n.diagnosis.join('، ')}`}</div>}
              </div>
            ))}
          </div>
        </details>
        <div className="panel-title sub">ملاحظة الزيارة</div>
        <form onSubmit={saveNote} key={noteKey}>
          <div className="row2">
            <div className="field"><label htmlFor="d-cc">الشكوى الرئيسية</label><textarea id="d-cc" name="chiefComplaint" /></div>
            <div className="field"><label htmlFor="d-sp">التخصص</label><input id="d-sp" name="specialty" defaultValue={visit.specialty || 'عام'} /></div>
          </div>
          <div className="field"><label htmlFor="d-hx">التاريخ المرضي</label><textarea id="d-hx" name="history" /></div>
          <div className="field"><label htmlFor="d-ex">الفحص الإكلينيكي</label><textarea id="d-ex" name="examination" /></div>
          <div className="row2">
            <div className="field"><label htmlFor="d-dx">التشخيص (ICD-10، افصل بفاصلة)</label><input id="d-dx" name="diagnosis" placeholder="J06.9، R50.9" /></div>
            <div className="field"><label htmlFor="d-plan">الخطة العلاجية</label><input id="d-plan" name="plan" /></div>
          </div>
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy || !canWrite}>حفظ الملاحظة</button></div>
        </form>
        <div className="visit-notes">
          {!e.notes.length ? <div className="muted">لا توجد ملاحظات لهذه الزيارة بعد.</div> : e.notes.map((n) => (
            <div className="note" key={n.id}>
              <div className="head">
                <span>{`${n.doctorName || 'طبيب'} · ${dt(n.createdAt)}`}</span><span>{n.specialty || ''}</span>
                {(!n.doctorId || Number(n.doctorId) === myId || lead) && <button className="btn btn-sm" type="button" onClick={() => editNote(n)}>تعديل</button>}
              </div>
              {n.chiefComplaint && <div>{`الشكوى: ${n.chiefComplaint}`}</div>}
              {!!n.diagnosis?.length && <div translate="no">{`التشخيص: ${n.diagnosis.join('، ')}`}</div>}
              {n.plan && <div>{`الخطة: ${n.plan}`}</div>}
            </div>
          ))}
        </div>
      </section>

      <section className="panel">
        <div className="panel-title"><span>الطلبات (معمل / أشعة / إجراء)</span>
          <ExportButtons title="طلبات المعمل والأشعة والإجراءات" subtitle={`${e.patient.fullName} · ${e.patient.mrn} · ${e.visit.visitNumber}`} rows={e.orders} columns={[
            { label: 'النوع', tr: true, value: (o) => (o.orderType === 'lab' ? 'معمل' : o.orderType === 'radiology' ? 'أشعة' : 'إجراء') },
            { label: 'الفحوصات', value: (o) => (o.items || []).map((i) => i.name || i.description).filter(Boolean).join('، ') },
            { label: 'الأولوية', tr: true, value: (o) => (o.priority === 'stat' ? 'فورية' : o.priority === 'urgent' ? 'عاجلة' : 'عادية') },
            { label: 'الطبيب', value: (o) => o.orderedByName }, { label: 'الحالة', tr: true, value: (o) => STATUS[o.status] || o.status }
          ]} /></div>
        <form onSubmit={createOrder} key={orderKey}>
          <div className="row2">
            <div className="field"><label htmlFor="o-type">نوع الطلب</label><select id="o-type" name="type" data-no-search><option value="lab">معمل</option><option value="radiology">أشعة</option><option value="procedure">إجراء</option></select></div>
            <div className="field"><label htmlFor="o-pri">الأولوية</label><select id="o-pri" name="priority" data-no-search><option value="normal">عادية</option><option value="urgent">عاجلة</option><option value="stat">فورية</option></select></div>
          </div>
          <div className="row2">
            <div className="field"><label htmlFor="o-items">الفحوصات (افصل بفاصلة)</label><input id="o-items" name="items" placeholder="CBC، CRP" /></div>
            <div className="field"><label htmlFor="o-notes">ملاحظات</label><input id="o-notes" name="notes" /></div>
          </div>
          <div className="actions"><button className="btn" type="submit" disabled={busy || !canWrite}>إرسال الطلب</button></div>
        </form>
        <div className="order-list">
          {!e.orders.length ? <div className="muted">لا توجد طلبات.</div> : e.orders.map((o) => {
            const next = NEXT[o.status];
            return (
              <div className="order" key={o.id}>
                <div>
                  <div className="items">{`${o.orderType === 'lab' ? 'معمل' : o.orderType === 'radiology' ? 'أشعة' : 'إجراء'} — `}<bdi translate="no">{(o.items || []).map((i) => i.name || i.description || '').filter(Boolean).join('، ')}</bdi></div>
                  <div className="muted">{`${o.priority === 'stat' ? 'فورية' : o.priority === 'urgent' ? 'عاجلة' : 'عادية'} · ${o.orderedByName || ''}`}</div>
                </div>
                <div className="order-actions">
                  <span className={`status status-${o.status}`}>{STATUS[o.status] || o.status}</span>
                  {next && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => advance(o, next)}>{STATUS[next]}</button>}
                  {o.status !== 'completed' && o.status !== 'cancelled' && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => cancelOrder(o)}>إلغاء</button>}
                </div>
              </div>
            );
          })}
        </div>
      </section>
      {canPrescribe && <Prescription enc={e} />}
    </div>
  );
}

export function Screen() {
  const visits = useLoad(() => api<Visit[]>('/visits/open?limit=100'));
  const critical = useLoad(() => api<Array<{ patientName: string; mrn?: string; items: Array<{ name: string; value: string; unit?: string }> }>>('/lab/critical/pending').catch(() => []));
  useLive('queue', () => void visits.reload());
  useLive('lab', () => void critical.reload());
  useEffect(() => { const id = setInterval(() => { if (!document.hidden) void critical.reload(); }, 30000); return () => clearInterval(id); }, [critical.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, run } = useAction();
  const [current, setCurrent] = useState<number | null>(null);
  const [filter, setFilter] = useState('');
  const [specialty, setSpecialty] = useState('عام');
  const listRef = useRef<HTMLDivElement>(null);
  const rank = (v: Visit) => (v.queueStatus === 'waiting' ? 0 : v.queueStatus === 'called' ? 1 : 2);
  const term = filter.trim().toLowerCase();
  const list = (visits.data || []).filter((v) => !term || String(v.patientName || '').toLowerCase().includes(term) || String(v.visitNumber || '').toLowerCase().includes(term))
    .sort((a, b) => rank(a) - rank(b) || (a.queueNumber || 0) - (b.queueNumber || 0));
  useListNav(listRef, `${list.length}-${current}`);

  const callNext = () => void run(async () => {
    const v = await api<Visit>('/visits/queue/call-next', { specialty });
    toast.info(`نداء: ${v.patientName || v.visitNumber || ''} · دور ${v.queueNumber || ''}`);
    await visits.reload();
    if (v.id) setCurrent(v.id);
  });

  return (
    <>
      {!!critical.data?.length && (
        <section className="panel critical" role="alert">
          <strong>نتائج معمل حرجة</strong>
          {critical.data.map((c, i) => <div key={i}>{`${c.patientName} · ${c.mrn || ''} — ${c.items.map((x) => `${x.name} ${x.value} ${x.unit || ''}`).join('، ')}`}</div>)}
        </section>
      )}
      {visits.error && <p className="message error" role="alert">{visits.error.message}</p>}
      <div className="ld doctor-grid">
        <section className="panel">
          <div className="panel-title"><span>قائمة الانتظار</span>
            <ExportButtons title="قائمة الانتظار" meta={filter.trim() ? [['بحث', filter]] : []} rows={list} columns={[
              { label: 'الدور', type: 'number', value: (v) => v.queueNumber }, { label: 'المريض', value: (v) => v.patientName || `#${v.patientId}` },
              { label: 'الرقم الطبي', value: (v) => v.patientMrn }, { label: 'الزيارة', value: (v) => v.visitNumber }, { label: 'التخصص', value: (v) => v.specialty || 'عام' },
              { label: 'الحالة', tr: true, value: (v) => (v.queueStatus === 'waiting' ? 'بانتظار' : v.queueStatus === 'called' ? 'تم النداء' : v.queueStatus || '') },
              { label: 'وقت الفتح', value: (v) => dt(v.openedAt) }
            ]} />
            <span className="title-actions">
              <button className="btn btn-sm" type="button" disabled={busy} onClick={callNext}>نداء التالي</button>
              <button className="btn btn-sm" type="button" onClick={() => void visits.reload()}>تحديث</button>
            </span>
          </div>
          <div className="field"><label htmlFor="d-callsp">تخصص النداء</label><select id="d-callsp" value={specialty} onChange={(e) => setSpecialty(e.target.value)} data-no-search>{SPECIALTIES.map((s) => <option key={s}>{s}</option>)}</select></div>
          <div className="field"><input id="d-filter" aria-label="بحث بالاسم أو رقم الزيارة" placeholder="بحث بالاسم أو رقم الزيارة" value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
          <div ref={listRef}>
            {!visits.data ? <div className="muted">جارٍ التحميل…</div> : !list.length ? <div className="muted">لا توجد زيارات مفتوحة — بعد تحصيل فاتورة الكشف يظهر المريض هنا</div> : list.map((v) => {
              const q = v.queueStatus === 'waiting' ? 'بانتظار' : v.queueStatus === 'called' ? 'تم النداء' : (v.queueStatus || '');
              return (
                <div key={v.id} className={`visit-row ld-row stack${current === v.id ? ' active' : ''}`} onClick={() => setCurrent(v.id)}>
                  <div className="name">{v.patientName || `مريض #${v.patientId}`}</div>
                  <div className="meta"><bdi>{v.visitNumber}</bdi>{` · ${v.specialty || 'عام'}${v.queueNumber ? ` · دور ${v.queueNumber}` : ''} · ${q}`}{v.patientMrn && <> · <bdi>{v.patientMrn}</bdi></>}</div>
                </div>
              );
            })}
          </div>
        </section>
        {current ? <EncounterView key={current} visitId={current} onClosed={() => setCurrent(null)} onVisits={visits.reload} />
          : <section className="panel"><div className="muted">اختر زيارة من القائمة لبدء الفحص.</div></section>}
      </div>
    </>
  );
}
