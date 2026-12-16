import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ask, toast } from '../../lib/legacy';
import { DoctorSelect, autoDoctor, doctorName, type DoctorBook } from './Doctors';
import { askOpenPrice, isProcedure, lineSpecialty, money, shareLabel, splitShares, type Contract, type DraftLine, type Service } from './shared';

export type BillFields = { discount: string; reason: string; approver: string; pass: string; code: string; approvalOpen: boolean; referral: string };
export const EMPTY_BILL: BillFields = { discount: '0', reason: '', approver: '', pass: '', code: '', approvalOpen: false, referral: '' };

export type ReferralSource = { id: number; code: string; name: string; isDoctor: boolean };

/** Arabic spelling variants compare equal (أحمد / احمد, ة / ه, ى / ي), and Arabic digits as Latin. */
const fold = (v: unknown) => String(v ?? '').toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/\s+/g, ' ').trim();

/** Searchable service list that opens under its input (combobox): by name, code or specialty; arrows + Enter. */
function ServicePicker({ services, category, onPick }: { services: Service[]; category: string; onPick(s: Service): void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);
  const words = fold(q).split(' ').filter(Boolean);
  const list = services.filter((s) => (category === 'all' || s.category === category)
    && (!words.length || ((hay) => words.every((w) => hay.includes(w)))(fold(`${s.nameAr || ''} ${s.nameEn || ''} ${s.code || ''} ${s.specialty || ''}`))));
  const shown = list.slice(0, 40);
  const cur = Math.min(active, Math.max(shown.length - 1, 0));
  useEffect(() => { document.getElementById(`svc-opt-${cur}`)?.scrollIntoView({ block: 'nearest' }); }, [cur, open]);
  const pick = (s: Service) => { setQ(''); setOpen(false); setActive(0); onPick(s); };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { setOpen(false); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (shown.length) setActive((cur + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length);
      return;
    }
    if (e.key === 'Enter' && open && shown[cur]) { e.preventDefault(); pick(shown[cur]); }
  };
  return (
    <div className={`svc-combo${open ? ' open' : ''}`} ref={box}>
      <div className="field">
        <label htmlFor="svcFilter">بحث خدمة</label>
        <input id="svcFilter" placeholder="اكتب اسم الخدمة أو التخصص…" autoComplete="off" role="combobox" aria-expanded={open} aria-controls="svcList"
          aria-autocomplete="list" aria-activedescendant={open && shown.length ? `svc-opt-${cur}` : undefined} value={q}
          onChange={(e) => { setQ(e.target.value); setActive(0); setOpen(true); }} onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
          onKeyDown={onKey} />
      </div>
      <div className="svc-list" id="svcList" role="listbox" aria-label="الخدمات">
        {!services.length ? <div className="muted">لا توجد خدمات. ادخل كمدير وافتح «الإعدادات» ثم «استيراد البيانات من Excel» أو «إدارة الخدمات والأسعار».</div>
          : !list.length ? <div className="muted">لا نتائج لهذا التصنيف</div>
            : shown.map((s, i) => (
              <div className={`svc-item${i === cur ? ' is-active' : ''}`} key={s.id} id={`svc-opt-${i}`} role="option" aria-selected={i === cur}
                onMouseEnter={() => setActive(i)} onClick={() => pick(s)}>
                <div>
                  <div dir="auto">{s.nameAr}</div>
                  <div className="muted">
                    {s.specialty ? `${s.specialty} · ` : ''}{s.category || ''} · <bdi>{s.code || ''}</bdi>
                    {s.priceMode === 'open' && ' · سعر يحدده الطبيب'}
                    {s.priceMode === 'variable' && ' · قيمة متغيرة'}
                  </div>
                </div>
                <div className="price"><bdi>{s.priceMode === 'open' ? `${money(s.minPrice)} – ${money(s.maxPrice)}` : money(s.price)}</bdi></div>
              </div>
            ))}
        {list.length > shown.length && <div className="muted">{`و${list.length - shown.length} خدمة أخرى — اكتب أكثر لتضييق البحث`}</div>}
      </div>
    </div>
  );
}

type Bundle = { name: string; category: string; items: Array<{ serviceId: number; quantity: number }> };
const BUNDLES_KEY = 'hms.reception.bundles';
function readBundles(): Bundle[] {
  try { const v = JSON.parse(localStorage.getItem(BUNDLES_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

/** Ready sets of services ordered together (e.g. dressing + injection), kept on this workstation. */
function Bundles({ category, services, draft, onAdd }: { category: string; services: Service[]; draft: DraftLine[]; onAdd(items: Bundle['items']): void }) {
  const [list, setList] = useState<Bundle[]>(readBundles);
  const save = (next: Bundle[]) => { setList(next); localStorage.setItem(BUNDLES_KEY, JSON.stringify(next)); };
  const mine = list.filter((b) => b.category === category);
  const savable = draft.filter((d) => !d.open);
  async function saveCurrent() {
    if (!savable.length) throw new Error('أضف خدمات بسعر ثابت أولاً ثم احفظها كباقة');
    const vals = await ask({ title: 'حفظ البنود كباقة جاهزة', saveLabel: 'حفظ', message: savable.map((d) => `${d.nameAr} × ${d.quantity}`).join('، '),
      fields: [{ name: 'name', label: 'اسم الباقة', type: 'text', required: true, maxLength: 40 }] });
    const name = vals?.name?.trim();
    if (!name) return;
    save([...list.filter((b) => !(b.category === category && b.name === name)), { name, category, items: savable.map((d) => ({ serviceId: d.serviceId, quantity: d.quantity })) }]);
    toast.success(`حُفظت الباقة «${name}»`);
  }
  if (!mine.length && !savable.length) return null;
  return (
    <div className="bundles" aria-label="باقات جاهزة">
      <span className="muted">باقات جاهزة:</span>
      {mine.map((b) => {
        const missing = b.items.some((i) => !services.some((s) => s.id === i.serviceId && s.isActive !== false));
        return (
          <span className="bundle" key={b.name}>
            <button type="button" className="chip" disabled={missing} title={missing ? 'إحدى خدمات الباقة أُوقفت' : b.items.map((i) => services.find((s) => s.id === i.serviceId)?.nameAr).join('، ')}
              onClick={() => onAdd(b.items)}>{b.name}</button>
            <button type="button" className="bundle-x" aria-label={`حذف باقة ${b.name}`} onClick={() => save(list.filter((x) => x !== b))}>×</button>
          </span>
        );
      })}
      {savable.length > 0 && <button type="button" className="chip" onClick={() => { saveCurrent().catch((e: Error) => toast.error(e.message)); }}>حفظ البنود كباقة</button>}
    </div>
  );
}

type Props = {
  referrals: ReferralSource[];
  title: string; category: string; er: boolean; patientName: string | null; book: DoctorBook; services: Service[]; contract: Contract | null; unitPrice(s: Service): number;
  draft: DraftLine[]; setDraft(fn: (d: DraftLine[]) => DraftLine[]): void;
  bill: BillFields; setBill(fn: (b: BillFields) => BillFields): void;
  editingNumber: string | null; busy: boolean; onSend(): void; onClear(): void; onCancelEdit(): void;
};

let lineSeq = 0;
export const lineKey = () => `l${++lineSeq}`;

/** The display price of a draft line: fixed lines follow the catalog (or the patient's contract) price. */
export function linePrice(d: DraftLine, services: Service[], unitPrice: (s: Service) => number) {
  const svc = services.find((x) => x.id === d.serviceId);
  return !d.open && !d.variable && svc ? unitPrice(svc) : d.price;
}

/**
 * Lab and radiology requests go to the department first; their invoice reaches the treasury when the
 * department finishes the service. Only a bill of lab/radiology lines alone is held that way.
 */
function sendLabel(draft: DraftLine[], services: Service[], category: string) {
  const cats = new Set(draft.map((d) => services.find((s) => s.id === d.serviceId)?.category || 'clinic'));
  const only = (...c: string[]) => cats.size > 0 && [...cats].every((x) => c.includes(x));
  if (only('lab')) return 'إرسال للمعمل';
  if (only('radiology')) return 'إرسال للأشعة';
  if (only('lab', 'radiology')) return 'إرسال للمعمل والأشعة';
  if (!cats.size && category === 'lab') return 'إرسال للمعمل';
  if (!cats.size && category === 'radiology') return 'إرسال للأشعة';
  return 'إرسال الفاتورة للخزنة';
}

export function Bill({ referrals, title, category, er, patientName, book, services, contract, unitPrice, draft, setDraft, bill, setBill, editingNumber, busy, onSend, onClear, onCancelEdit }: Props) {
  const send = sendLabel(draft, services, category);
  async function add(s: Service) {
    if (s.priceMode === 'open') {
      // Each open-price line has its own price, doctor and note, so lines are never merged
      const got = await askOpenPrice(s);
      if (!got) return;
      setDraft((d) => {
        const line: DraftLine = { key: lineKey(), serviceId: s.id, nameAr: s.nameAr, quantity: 1, specialty: s.specialty || null, open: true, minPrice: s.minPrice, maxPrice: s.maxPrice, ...got };
        const mate = s.category === 'procedure' ? d.find((x) => x.doctor && isProcedure(x, services) && lineSpecialty(x) === lineSpecialty(line)) : undefined;
        const doctor = s.category === 'procedure' ? mate?.doctor || autoDoctor(book, lineSpecialty(line)) : undefined;
        return [...d, doctor ? { ...line, doctor } : line];
      });
      return;
    }
    addFixed(s, 1);
  }
  /** A new procedure line joins its specialty's group and takes the doctor already chosen for it. */
  function addFixed(s: Service, quantity: number) {
    setDraft((d) => {
      if (d.some((x) => x.serviceId === s.id && !x.open)) return d.map((x) => (x.serviceId === s.id && !x.open ? { ...x, quantity: x.quantity + quantity } : x));
      const line: DraftLine = { key: lineKey(), serviceId: s.id, variable: s.priceMode === 'variable', nameAr: s.nameAr, price: unitPrice(s), quantity, specialty: s.specialty || null };
      const mate = s.category === 'procedure' ? d.find((x) => x.doctor && isProcedure(x, services) && lineSpecialty(x) === lineSpecialty(line)) : undefined;
      // A new specialty group starts with its doctor on shift now, when there is exactly one
      const doctor = s.category === 'procedure' ? mate?.doctor || autoDoctor(book, lineSpecialty(line)) : undefined;
      return [...d, doctor ? { ...line, doctor } : line];
    });
  }
  function addBundle(items: Array<{ serviceId: number; quantity: number }>) {
    let skipped = 0;
    for (const it of items) {
      const s = services.find((x) => x.id === it.serviceId && x.isActive !== false);
      if (!s || s.priceMode === 'open') { skipped++; continue; }
      addFixed(s, it.quantity);
    }
    if (skipped) toast.error('بعض خدمات الباقة لم تُضف، راجع البنود');
  }
  const setGroupDoctor = (spec: string, key: string) =>
    setDraft((d) => d.map((x) => (isProcedure(x, services) && lineSpecialty(x) === spec ? { ...x, doctor: key || undefined } : x)));
  const update = (key: string, patch: Partial<DraftLine>) => setDraft((d) => d.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const remove = (key: string) => setDraft((d) => d.filter((x) => x.key !== key));

  let total = 0;
  let vatRaw = 0;
  const pct = Math.min(100, Math.max(0, Number(bill.discount || 0)));
  const shareLines: Array<{ amount: number; category?: string | null }> = [];
  for (const d of draft) {
    const svc = services.find((x) => x.id === d.serviceId);
    const line = linePrice(d, services, unitPrice) * d.quantity;
    total += line;
    vatRaw += line * Number(svc?.vatRate || 0) / 100;
    shareLines.push({ amount: line * (100 - pct) / 100 * (1 + Number(svc?.vatRate || 0) / 100), category: svc?.category });
  }
  const disc = total * pct / 100;
  const vat = vatRaw * (100 - pct) / 100;
  const net = total - disc + vat;
  const sh = splitShares(contract, shareLines);
  const sum: Array<[string, string, string?]> = [];
  if (disc) sum.push([`خصم ${pct}%`, '−' + money(disc)]);
  if (vat) sum.push(['الضريبة', '+' + money(vat)]);
  if (sh && contract) {
    sum.push(['إجمالي الفاتورة', money(net)]);
    sum.push([shareLabel('حصة جهة التعاقد', sh.companyPct), '−' + money(sh.company)]);
    if (sh.hospital) sum.push([shareLabel('حصة المستشفى', sh.hospitalPct), '−' + money(sh.hospital)]);
  }
  sum.push(['المستحق على المريض', money(sh ? sh.patient : net), 'tot']);

  const row = (d: DraftLine): ReactNode => {
    const price = linePrice(d, services, unitPrice);
    return (
      <div className="draft-item" key={d.key}>
        <div dir="auto">
          {d.nameAr}
          {d.open && <div className="muted">سعر الطبيب: <bdi>{money(d.price)}</bdi> · <span translate="no">{d.priceDoctorName || ''}</span> · {d.priceNote || ''}</div>}
        </div>
        <div className="step">
          <button type="button" aria-label="إنقاص" onClick={() => (d.quantity <= 1 ? remove(d.key) : update(d.key, { quantity: d.quantity - 1 }))}>−</button>
          <b><bdi>{d.quantity}</bdi></b>
          <button type="button" aria-label="زيادة" onClick={() => update(d.key, { quantity: d.quantity + 1 })}>+</button>
        </div>
        {d.variable
          ? <input type="number" min="0.01" step="0.01" className="draft-price" aria-label={`قيمة ${d.nameAr}`} defaultValue={d.price}
            onChange={(e) => { if (Number(e.target.value) > 0) update(d.key, { price: Number(e.target.value) }); }} />
          : <div><bdi>{money(price * d.quantity)}</bdi></div>}
        {d.open && (
          <button className="btn" type="button" onClick={() => {
            askOpenPrice({ nameAr: d.nameAr, minPrice: d.minPrice, maxPrice: d.maxPrice }, d)
              .then((got) => { if (got) update(d.key, got); })
              .catch((e: Error) => toast.error(e.message || 'تعذر تعديل السعر'));
          }}>تعديل السعر</button>
        )}
        <button className={`btn rev-toggle${d.revenueTo === 'hospital' ? ' hospital' : ''}`} type="button" aria-pressed={d.revenueTo === 'hospital'}
          title="الإيراد على الطبيب (نصيبه حسب النسبة) أو على الإدارة بالكامل"
          onClick={() => update(d.key, { revenueTo: d.revenueTo === 'hospital' ? 'doctor' : 'hospital' })}>
          {d.revenueTo === 'hospital' ? 'الإيراد: الإدارة' : 'الإيراد: الطبيب'}
        </button>
        <button className="btn" type="button" onClick={() => remove(d.key)}>حذف</button>
      </div>
    );
  };
  // Procedures are grouped by specialty, one doctor for each group (not in the ER: the ticket has its doctor)
  const grouped = !er;
  const plain = grouped ? draft.filter((d) => !isProcedure(d, services)) : draft;
  const groupMap = new Map<string, DraftLine[]>();
  if (grouped) for (const d of draft) if (isProcedure(d, services)) groupMap.set(lineSpecialty(d), [...(groupMap.get(lineSpecialty(d)) || []), d]);
  const groups = [...groupMap.entries()];
  /** The group's doctor when every line has the same one; '' when none or mixed (then it must be chosen). */
  const groupDoctor = (lines: DraftLine[]) => (lines.every((l) => l.doctor && l.doctor === lines[0].doctor) ? lines[0].doctor! : '');
  const missingDoctor = groups.filter(([, lines]) => !groupDoctor(lines)).map(([spec]) => spec);
  const doctorsText = groups.filter(([, lines]) => groupDoctor(lines)).map(([spec, lines]) => `${spec}: ${doctorName(book, groupDoctor(lines))}`);

  return (
    <div className="box-section">
      <div className="panel-title"><span>{title}</span></div>
      <Bundles category={category} services={services} draft={draft} onAdd={addBundle} />
      <ServicePicker services={services} category={category} onPick={(s) => { add(s).catch((e: Error) => toast.error(e.message || 'تعذر إضافة الخدمة')); }} />

      <h3 className="draft-title" id="draftTitle">{editingNumber ? `تعديل بنود ${editingNumber}` : 'بنود الفاتورة'}</h3>
      <div className="draft-list" id="draftList">
        {!draft.length && <div className="muted">أضف خدمة من القائمة أعلاه</div>}
        {plain.map(row)}
        {groups.map(([spec, lines]) => (
          <div className={`proc-group${groupDoctor(lines) ? '' : ' needs-doctor'}`} key={spec} role="group" aria-label={`إجراءات ${spec}`}>
            <div className="proc-head">
              <div>
                <b>{spec}</b> <span className="muted">· <bdi>{lines.length}</bdi> {lines.length === 1 ? 'إجراء' : 'إجراءات'}</span>
              </div>
              <DoctorSelect id={`procDoctor-${spec}`} label="الطبيب المنفذ" required book={book} specialty={spec}
                value={groupDoctor(lines)} onChange={(key) => setGroupDoctor(spec, key)} />
            </div>
            {lines.map(row)}
          </div>
        ))}
      </div>
      <div className="totals"><span>الإجمالي قبل الخصم</span><span><bdi>{money(total)}</bdi></span></div>
      {draft.length > 0 && (
        <div className="sumbox">
          {sum.map(([k, v, cls]) => <div key={k} className={cls}><span>{k}</span><span><bdi>{v}</bdi></span></div>)}
        </div>
      )}
      {!er && (
        <div>
          <div className="field-row">
            <div className="field"><label htmlFor="discount">خصم %</label>
              <input id="discount" type="number" min="0" max="100" step="0.01" value={bill.discount} onChange={(e) => setBill((b) => ({ ...b, discount: e.target.value }))} />
            </div>
            <div className="field"><label htmlFor="discountReason">سبب الخصم</label>
              <input id="discountReason" maxLength={200} value={bill.reason} onChange={(e) => setBill((b) => ({ ...b, reason: e.target.value }))} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="referral">من طرف (اختياري)</label>
            <select id="referral" value={bill.referral} onChange={(e) => setBill((b) => ({ ...b, referral: e.target.value }))}>
              <option value="">بدون — المريض يدفع بنفسه</option>
              <optgroup label="أطباء">
                {referrals.filter((r) => r.isDoctor).map((r) => <option key={`d${r.id}`} value={`doctor:${r.id}`}>{r.name}</option>)}
              </optgroup>
              <optgroup label="موظفون">
                {referrals.filter((r) => !r.isDoctor).map((r) => <option key={`e${r.id}`} value={`employee:${r.id}`}>{r.name}</option>)}
              </optgroup>
            </select>
            {bill.referral && (
              <div className="muted" role="note">
                {bill.referral.startsWith('doctor:')
                  ? 'المريض لا يدفع في الخزنة. تُخصم الفاتورة من حساب الطبيب (لو هو المعالج يُخصم نصيب المستشفى فقط).'
                  : 'المريض لا يدفع في الخزنة. تُخصم الفاتورة كاملة من أول مرتب قادم للموظف.'}
              </div>
            )}
          </div>
          <details open={bill.approvalOpen} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; setBill((b) => (b.approvalOpen === o ? b : { ...b, approvalOpen: o })); }}>
            <summary className="muted">خصم أعلى من حدك؟ بيانات مشرف الاعتماد</summary>
            <div className="field-row">
              <div className="field"><label htmlFor="approver">مشرف</label>
                <input id="approver" name="approver-name" autoComplete="off" data-lpignore="true" value={bill.approver} onChange={(e) => setBill((b) => ({ ...b, approver: e.target.value }))} />
              </div>
              <div className="field"><label htmlFor="approverPass">كلمة المرور</label>
                <input id="approverPass" name="approver-code" type="password" autoComplete="one-time-code" data-lpignore="true" value={bill.pass} onChange={(e) => setBill((b) => ({ ...b, pass: e.target.value }))} />
              </div>
              <div className="field"><label htmlFor="approverOtp">رمز التحقق (لو مفعّل)</label>
                <input id="approverOtp" name="approver-otp" inputMode="numeric" maxLength={20} autoComplete="off" data-lpignore="true" value={bill.code} onChange={(e) => setBill((b) => ({ ...b, code: e.target.value }))} />
              </div>
            </div>
          </details>
          <div className="actions confirm-bar">
            {draft.length > 0 && (
              <div className="send-check" aria-live="polite">
                <div><span className="muted">المريض</span> <b dir="auto" translate="no">{patientName || 'لم يُختر بعد'}</b></div>
                {doctorsText.length > 0 && <div><span className="muted">الأطباء</span> <span translate="no">{doctorsText.join(' · ')}</span></div>}
                {missingDoctor.length > 0 && <div className="warn-text">اختر الطبيب المنفذ لـ: {missingDoctor.join('، ')} <kbd>Alt+D</kbd></div>}
                <div><span className="muted">المستحق على المريض</span> <b><bdi>{money(sh ? sh.patient : net)}</bdi></b></div>
                {!editingNumber && send !== 'إرسال الفاتورة للخزنة' && <div className="muted">يصل الطلب للقسم الآن، وتذهب الفاتورة للخزنة عندما يرسلها القسم</div>}
              </div>
            )}
            <button className="btn btn-primary" type="button" id="sendBill" disabled={busy} onClick={onSend}>{editingNumber ? 'حفظ وإعادة الإرسال للخزنة' : send}</button>
            <button className="btn" type="button" onClick={onClear}>تفريغ البنود</button>
            {editingNumber && <button className="btn" type="button" onClick={onCancelEdit}>إلغاء تعديل الفاتورة</button>}
          </div>
        </div>
      )}
    </div>
  );
}
