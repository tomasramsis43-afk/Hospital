import { useEffect, useRef, useState, type FormEvent } from 'react';
import { can, amountField, api, ask, confirmDialog, editRecord, newKey, patch, print, reasonField, toast, type ApiError } from '../../lib/legacy';
import { useAction, useLive, useLoad } from '../../lib/hooks';
import { Segmented } from '../../components/Segmented';
import { ExportButtons } from '../../components/ExportButtons';

type Drug = { id: number; sku: string; name: string; quantity: number; sellPrice: number; nearestExpiry?: string; isControlled?: boolean };
type CartLine = { itemId: number; name: string; quantity: number; unitPrice: number; max: number; rxItemId?: number };
type RxItem = { id: number; itemId?: number; drugName: string; quantity: number; dispensedQuantity: number; instructions?: string };
type Rx = { id: number; rxNumber: string; patientId: number; patientName: string; status: string; prescriberName?: string; createdAt: string; allergies: string[]; overrideReason?: string; notes?: string; items: RxItem[] };
type Sale = { id: number; invoiceNumber: string; total: number; status: string };
type Lot = { lotId: number; name: string; lotNumber: string; expiryDate: string; daysLeft: number; quantity: number; costValue: number; bucket: 'expired' | 'd30' | 'd60' | 'd90' };
type Tab = 'sales' | 'credit' | 'store' | 'expired' | 'low' | 'purchases' | 'counts' | 'reports';
type Shift = { drawer: string; expectedBalance: number; pharmacySales?: { cash: number } };
type Handover = { id: number; mine: boolean; userName: string };

const money = (v: unknown) => Number(v || 0).toFixed(2);
const day = (v?: string) => (v ? String(v).slice(0, 10) : '—');
const TABS: Array<[Tab, string]> = [['sales', 'المبيعات'], ['credit', 'الآجل'], ['store', 'المخزن'], ['expired', 'المنتهية'], ['low', 'النواقص'], ['purchases', 'المشتريات والموردين'], ['counts', 'الجرد'], ['reports', 'التقارير والجداول']];
const RX_ST: Record<string, string> = { active: 'جديدة', partially_dispensed: 'صُرفت جزئياً' };
const SALE_ST: Record<string, string> = { completed: 'مكتملة', voided: 'ملغاة' };
const BUCKET: Record<string, string> = { expired: 'منتهية', d30: 'خلال 30 يومًا', d60: 'خلال 60 يومًا', d90: 'خلال 90 يومًا' };
const MOVE: Record<string, string> = { in: 'دخول', out: 'خروج', adjustment: 'تسوية' };
const WO: Record<string, string> = { expired: 'منتهي الصلاحية', damaged: 'تالف', other: 'أخرى' };
const SCHED: Array<[string, string]> = [['none', 'عادي'], ['table1', 'جدول 1'], ['table2', 'جدول 2'], ['table3', 'جدول 3'], ['narcotic', 'مخدرات']];
const varianceField = { name: 'reason', label: 'سبب الفرق (إن وجد)', type: 'textarea', maxLength: 500 };
const tabFromHash = (): Tab => (TABS.some(([k]) => k === location.hash.slice(1)) ? (location.hash.slice(1) as Tab) : 'sales');
const Badge = ({ n }: { n?: number }) => (n ? <span className="tab-badge">{n}</span> : null);

function ShiftBar({ onChange }: { onChange(): void }) {
  const s = useLoad(() => Promise.all([api<{ shift: Shift | null }>('/shifts/current'), api<Handover[]>('/shifts/handovers')]));
  const { busy, run } = useAction();
  if (!s.data) return <section className="panel shift-bar"><strong>وردية الصيدلية</strong> <span className="list-meta">…</span></section>;
  const [{ shift }, pending] = s.data;
  const others = pending.filter((h) => !h.mine);
  const waiting = pending.some((h) => h.mine);
  const mine = shift && shift.drawer === 'pharmacy' ? shift : null;
  const done = async (m: string) => { toast.success(m); await s.reload(); onChange(); };
  const open = () => void run(async () => {
    const v = await ask({ title: 'فتح وردية الصيدلية', saveLabel: 'فتح الوردية', message: 'عُدّ النقدية الموجودة في درج الصيدلية الآن.', fields: [amountField('المبلغ المعدود'), varianceField] });
    if (!v) return;
    await api('/shifts/open', { countedBalance: String(v.amount), drawer: 'pharmacy', varianceReason: v.reason || undefined }, { idempotencyKey: newKey() });
    await done('تم فتح الوردية');
  });
  const handover = () => void run(async () => {
    const v = await ask({ title: 'تسليم وردية الصيدلية', saveLabel: 'تسليم', message: 'عُدّ الدرج. بعد التسليم يتوقف البيع النقدي حتى يستلم زميل الوردية أو يقفلها المشرف.', fields: [amountField('المبلغ المعدود')] });
    if (!v) return;
    await api('/shifts/handover', { countedBalance: String(v.amount) }, { idempotencyKey: newKey() });
    await done('تم تسليم الوردية');
  });
  const receive = () => void run(async () => {
    const h = others[0];
    const v = await ask({ title: `استلام وردية ${h.userName}`, saveLabel: 'استلام', message: 'عُدّ الدرج بنفسك قبل الاستلام.', fields: [amountField('المبلغ المعدود'), varianceField] });
    if (!v) return;
    await api(`/shifts/${h.id}/receive`, { countedBalance: String(v.amount), varianceReason: v.reason || undefined }, { idempotencyKey: newKey() });
    await done('تم استلام الوردية');
  });
  return (
    <section className="panel shift-bar" aria-label="وردية الصيدلية">
      <div><strong>وردية الصيدلية</strong>{' '}
        <span className={`list-meta${mine ? '' : ' warn-text'}`}>{mine ? `مفتوحة · الدرج المتوقع ${money(mine.expectedBalance)} ج.م · مبيعات نقدية ${money(mine.pharmacySales?.cash)} ج.م` : waiting ? 'سلّمت ورديتك وتنتظر الاستلام' : 'لا توجد وردية مفتوحة: البيع النقدي متوقف'}</span>
      </div>
      <div className="actions">
        {!shift && !others.length && !waiting && <button className="btn btn-primary" type="button" disabled={busy} onClick={open}>فتح وردية</button>}
        {!shift && !!others.length && <button className="btn" type="button" disabled={busy} onClick={receive}>استلام وردية</button>}
        {mine && <button className="btn" type="button" disabled={busy} onClick={handover}>تسليم الوردية</button>}
      </div>
    </section>
  );
}

function RxQueue({ list, onLoad }: { list: Rx[] | undefined; onLoad(rx: Rx): void }) {
  if (!list) return <div className="list-meta">…</div>;
  if (!list.length) return <div className="list-meta">لا وصفات بانتظار الصرف</div>;
  return (
    <div className="rx-queue">
      {list.map((rx) => (
        <div className="rx-q" key={rx.id}>
          <div className="rx-q-head"><strong><bdi>{rx.rxNumber}</bdi> · <span translate="no">{rx.patientName}</span></strong>
            <span className="list-meta"><span>{RX_ST[rx.status] || rx.status}</span>{rx.prescriberName && <> · <bdi>{rx.prescriberName}</bdi></>} · {new Date(rx.createdAt).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' })}</span></div>
          {!!rx.allergies.length && <div className="warn"><span>حساسية:</span> <span translate="no">{rx.allergies.join('، ')}</span></div>}
          {rx.overrideReason && <div className="note"><span>تجاوز الطبيب تنبيهات الأمان:</span> <span translate="no">{rx.overrideReason}</span></div>}
          <ul>{rx.items.map((i) => {
            const left = i.quantity - i.dispensedQuantity;
            return left <= 0
              ? <li key={i.id} className="list-meta"><bdi translate="no">{i.drugName}</bdi> · <span>صُرف بالكامل</span></li>
              : <li key={i.id}><bdi translate="no">{i.drugName}</bdi> · <span>{`المتبقي ${left}`}</span>{!i.itemId && <> <span className="list-meta">(غير مسجل بالدليل)</span></>}{i.instructions && <> · <span translate="no">{i.instructions}</span></>}</li>;
          })}</ul>
          {rx.notes && <div className="list-meta" translate="no">{rx.notes}</div>}
          <div className="actions"><button className="btn btn-primary" type="button" onClick={() => onLoad(rx)}>تحميل في السلة</button></div>
        </div>
      ))}
    </div>
  );
}

function Sales({ rx, reloadRx, refreshAll }: { rx: { data: Rx[] | undefined; error: ApiError | null }; reloadRx(): Promise<void>; refreshAll(): void }) {
  const { busy, run } = useAction();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Drug[] | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [activeRx, setActiveRx] = useState<Rx | null>(null);
  const [customer, setCustomer] = useState('');
  const [patientId, setPatientId] = useState('');
  const [discount, setDiscount] = useState('0');
  const [method, setMethod] = useState('cash');
  const cartRef = useRef<HTMLDivElement>(null);
  const sales = useLoad(() => api<Sale[]>('/pharmacy/sales?limit=30'));
  const total = Math.max(0, cart.reduce((s, l) => s + l.quantity * l.unitPrice, 0) - Number(discount || 0));

  const search = () => void run(async () => { if (q.trim()) setResults(await api<Drug[]>(`/pharmacy/drugs?q=${encodeURIComponent(q.trim())}&includeZero=1`)); });
  const add = (d: Drug, extra?: { rxItemId: number; qty: number }) => setCart((c) => {
    const ex = c.find((l) => l.itemId === Number(d.id));
    if (ex) return c.map((l) => (l === ex ? { ...l, quantity: l.quantity + 1 } : l));
    return [...c, { itemId: Number(d.id), name: d.name, quantity: extra?.qty || 1, unitPrice: Number(d.sellPrice || 0), max: Number(d.quantity), rxItemId: extra?.rxItemId }];
  });
  const unlink = () => { setActiveRx(null); setCart((c) => c.map((l) => ({ ...l, rxItemId: undefined }))); };
  const reset = () => { setCart([]); setActiveRx(null); setCustomer(''); setPatientId(''); setDiscount('0'); };

  const loadRx = (r: Rx) => void run(async () => {
    if (cart.length && !(await confirmDialog('تحميل الوصفة', 'تفريغ السلة الحالية وتحميل الوصفة؟', 'تحميل'))) return;
    const lines: CartLine[] = [];
    const missing: string[] = [];
    for (const i of r.items) {
      const left = i.quantity - i.dispensedQuantity;
      if (left <= 0) continue;
      if (!i.itemId) { missing.push(i.drugName); continue; }
      const found = (await api<Drug[]>(`/pharmacy/drugs?includeZero=1&q=${encodeURIComponent(i.drugName)}`)).find((d) => Number(d.id) === Number(i.itemId));
      if (!found || Number(found.quantity) <= 0) { missing.push(i.drugName); continue; }
      lines.push({ itemId: found.id, name: found.name, quantity: Math.min(left, Number(found.quantity)), unitPrice: Number(found.sellPrice || 0), max: Number(found.quantity), rxItemId: i.id });
    }
    if (!lines.length) { setCart([]); throw new Error(`لا أصناف متاحة للصرف من الوصفة: ${missing.join('، ')}`); }
    setCart(lines); setActiveRx(r); setPatientId(String(r.patientId)); setCustomer(r.patientName);
    if (missing.length) toast.error(`حُمّلت الوصفة. غير متوفر أو غير مسجل: ${missing.join('، ')}`); else toast.success(`حُمّلت الوصفة ${r.rxNumber}`);
    cartRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  const checkout = () => void run(async () => {
    if (!cart.length) throw new Error('السلة فارغة');
    const payload: Record<string, unknown> = { items: cart.map((c) => ({ itemId: c.itemId, quantity: c.quantity, unitPrice: c.unitPrice, prescriptionItemId: c.rxItemId })), discount: Number(discount || 0), paymentMethod: method, customerName: customer.trim() || undefined, patientId: patientId ? Number(patientId) : undefined };
    if (Number(discount) > 0) {
      const r = await ask({ title: 'سبب الخصم', saveLabel: 'متابعة', fields: [reasonField('سبب الخصم')] });
      if (!r) return;
      payload.discountReason = r.reason;
    }
    let sale: Sale & { id: number };
    try { sale = await api('/pharmacy/sales', payload, { idempotencyKey: newKey() }); } catch (e) {
      const err = e as ApiError;
      if (!(err.status === 403 && err.details?.requiresApproval)) throw e;
      const sup = await ask({ title: 'موافقة مشرف على الخصم', saveLabel: 'اعتماد وإتمام البيع', message: err.message, fields: [{ name: 'username', label: 'اسم مستخدم المشرف', required: true, maxLength: 50 }, { name: 'password', label: 'كلمة مرور المشرف', type: 'password', required: true, maxLength: 200 }, { name: 'code', label: 'رمز التحقق بخطوتين (لو مفعّل عند المشرف)', maxLength: 20 }] });
      if (!sup) return;
      sale = await api('/pharmacy/sales', { ...payload, approvalUsername: sup.username, approvalPassword: sup.password, ...(sup.code ? { approvalCode: sup.code } : {}) }, { idempotencyKey: newKey() });
    }
    toast.success(`تم البيع: ${sale.invoiceNumber}`);
    try { print('printPharmacyInvoice', sale); } catch { /* the sale is saved; printing can be repeated from the list */ }
    if (activeRx) {
      const items = cart.filter((c) => c.rxItemId).map((c) => { const it = activeRx.items.find((i) => i.id === c.rxItemId)!; return { prescriptionItemId: c.rxItemId, quantity: Math.min(c.quantity, it.quantity - it.dispensedQuantity) }; }).filter((i) => i.quantity > 0);
      try { if (items.length) await api(`/prescriptions/${activeRx.id}/dispense`, { items, saleId: sale.id }); } catch (e) { toast.error(`تم البيع لكن لم يُسجل الصرف على الوصفة: ${(e as Error).message}`); }
      void reloadRx();
    }
    reset();
    await sales.reload();
    refreshAll();
  });
  const voidSale = (s: Sale) => void run(async () => {
    const v = await ask({ title: 'إلغاء الفاتورة', message: 'سيتم إرجاع المخزون.', saveLabel: 'إلغاء الفاتورة', fields: [reasonField('سبب الإلغاء')] });
    if (!v) return;
    await api(`/pharmacy/sales/${s.id}/void`, { reason: v.reason }, { idempotencyKey: newKey() });
    toast.success('تم الإلغاء');
    await sales.reload(); refreshAll();
  });

  return (
    <div className="layout">
      <div className="stack">
        <section className="panel">
          <div className="panel-title"><span>نقطة البيع</span><span className="list-meta">صرف FEFO حسب أقرب صلاحية</span></div>
          <form className="field-row" onSubmit={(e) => { e.preventDefault(); search(); }}>
            <div className="field grow"><label htmlFor="ph-q">بحث دواء (اسم / باركود / كود)</label><input id="ph-q" autoFocus placeholder="اكتب أو امسح الباركود..." value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <div className="field end"><button className="btn" type="submit" disabled={busy}>بحث</button></div>
          </form>
          <div className="results">
            {results && !results.length && <p className="list-meta">لا نتائج</p>}
            {results?.map((d) => (
              <div className="drug" key={d.id}>
                <div><strong>{d.name}</strong><div className="list-meta"><bdi>{d.sku}</bdi> · <span>{`متاح ${d.quantity}`}</span> · <span>{`بيع ${money(d.sellPrice)}`}</span>{d.isControlled && <> · <span>مراقب</span></>}</div>
                  {d.nearestExpiry && <span className="warn">{`صلاحية: ${day(d.nearestExpiry)}`}</span>}</div>
                <button className="btn btn-primary" type="button" disabled={Number(d.quantity) <= 0} onClick={() => { add(d); toast.success(`أُضيف: ${d.name}`); }}>إضافة</button>
              </div>
            ))}
          </div>
          <h3 className="sub-h">السلة</h3>
          {activeRx && <div className="rx-banner" role="status"><span>{`صرف الوصفة ${activeRx.rxNumber} · ${activeRx.patientName}`}</span><button className="btn btn-ghost" type="button" onClick={unlink}>فك الربط بالوصفة</button></div>}
          <div ref={cartRef} className="cart">
            {!cart.length && <p className="list-meta">السلة فارغة</p>}
            {cart.map((l) => (
              <div className="cart-line" key={l.itemId}>
                <div><strong>{l.name}</strong><div className="list-meta">{`${money(l.unitPrice)} × ${l.quantity} = ${money(l.unitPrice * l.quantity)}`}{l.quantity > l.max && <span className="warn">{` · المتاح ${l.max}`}</span>}</div></div>
                <input aria-label="الكمية" className="qty" inputMode="decimal" defaultValue={l.quantity} onBlur={(e) => { const v = Math.max(0.001, Number(e.target.value) || 1); setCart((c) => c.map((x) => (x.itemId === l.itemId ? { ...x, quantity: v } : x))); }} />
                <button className="btn" type="button" onClick={() => setCart((c) => c.filter((x) => x.itemId !== l.itemId))}>حذف</button>
              </div>
            ))}
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="ph-cust">اسم العميل</label><input id="ph-cust" value={customer} onChange={(e) => setCustomer(e.target.value)} /></div>
            <div className="field"><label htmlFor="ph-pid">معرّف مريض (اختياري)</label><input id="ph-pid" inputMode="numeric" value={patientId} onChange={(e) => setPatientId(e.target.value)} /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="ph-disc">خصم</label><input id="ph-disc" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} /></div>
            <div className="field"><label htmlFor="ph-pay">طريقة الدفع</label><select id="ph-pay" data-no-search value={method} onChange={(e) => setMethod(e.target.value)}><option value="cash">نقدي</option><option value="card">بطاقة</option><option value="transfer">تحويل</option><option value="credit">آجل</option></select></div>
          </div>
          <div className="actions">
            <strong className="total">{`${money(total)} ج.م`}</strong>
            {can('pharmacy:sell') && <button className="btn btn-primary" type="button" disabled={busy || !cart.length} onClick={checkout}>إتمام البيع وطباعة</button>}
            <button className="btn" type="button" onClick={() => { setCart([]); setActiveRx(null); }}>تفريغ</button>
          </div>
        </section>
      </div>
      <div className="stack">
        <section className="panel">
          <div className="panel-title"><span>وصفات بانتظار الصرف <Badge n={rx.data?.length} /></span>
            <ExportButtons title="وصفات بانتظار الصرف" rows={(rx.data || []).flatMap((p) => p.items.map((it) => ({ p, it })))} columns={[
              { label: 'الوصفة', value: (x) => x.p.rxNumber }, { label: 'المريض', value: (x) => x.p.patientName }, { label: 'الطبيب', value: (x) => x.p.prescriberName },
              { label: 'التاريخ', value: (x) => day(x.p.createdAt) }, { label: 'الدواء', value: (x) => x.it.drugName }, { label: 'الكمية', type: 'number', value: (x) => x.it.quantity },
              { label: 'المصروف', type: 'number', value: (x) => x.it.dispensedQuantity }, { label: 'التعليمات', value: (x) => x.it.instructions },
              { label: 'الحساسية', value: (x) => x.p.allergies.join('، ') }
            ]} /><button className="btn" type="button" onClick={() => void reloadRx()}>تحديث</button></div>
          {rx.error ? <div className="list-meta">لا تملك صلاحية عرض الوصفات</div> : <RxQueue list={rx.data} onLoad={loadRx} />}
        </section>
        <section className="panel">
          <div className="panel-title"><span>فواتير اليوم</span><button className="btn" type="button" onClick={() => void sales.reload()}>تحديث</button></div>
          <div className="scroll s280">
            <table><thead><tr><th>رقم</th><th>الإجمالي</th><th>حالة</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
              <tbody>
                {sales.data && !sales.data.length && <tr><td colSpan={4}>لا فواتير</td></tr>}
                {sales.data?.map((s) => (
                  <tr key={s.id}><td><bdi>{s.invoiceNumber}</bdi></td><td className="num">{money(s.total)}</td><td><span className={`badge ${s.status === 'voided' ? 'danger' : 'success'}`}>{SALE_ST[s.status] || s.status}</span></td>
                    <td className="row-actions"><button className="btn btn-sm" type="button" onClick={() => void run(async () => print('printPharmacyInvoice', await api(`/pharmacy/sales/${s.id}`)))}>طباعة</button>
                      {can('pharmacy:sell') && s.status === 'completed' && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => voidSale(s)}>إلغاء</button>}</td></tr>
                ))}
              </tbody></table>
          </div>
        </section>
      </div>
    </div>
  );
}

function Store({ drugs, refreshAll }: { drugs: { data: Drug[] | undefined; reload(): Promise<void> }; refreshAll(): void }) {
  const { busy, run } = useAction();
  const [q, setQ] = useState('');
  const [moves, setMoves] = useState<{ drug: Drug; rows: Array<{ createdAt: string; type: string; lotNumber?: string; quantity: number; balanceAfter: number; reason: string }> } | null>(null);
  const sched = useLoad(() => api<Array<{ scheduleClass: string; name: string; sku: string }>>('/pharmacy/scheduled'));
  const shown = (drugs.data || []).filter((d) => !q.trim() || `${d.name} ${d.sku}`.toLowerCase().includes(q.trim().toLowerCase()));
  // Empty fields are left out: a new drug takes the server defaults, an existing one keeps what it has.
  const saveDrug = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget; const f = new FormData(form); const s = (k: string) => String(f.get(k) || '').trim() || undefined;
    void run(async () => {
      await api('/pharmacy/drugs', { sku: s('sku'), name: s('name'), genericName: s('genericName'), manufacturer: s('manufacturer'), barcode: s('barcode'), unit: s('unit'), unitCost: s('unitCost'), sellPrice: s('sellPrice'), minStock: s('minStock'), isControlled: f.get('isControlled') === 'on' || undefined, scheduleClass: s('scheduleClass') === 'none' ? undefined : s('scheduleClass'), vatRate: s('vatRate') });
      toast.success('تم حفظ الدواء'); form.reset(); await drugs.reload(); void sched.reload();
    });
  };
  const receive = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget; const f = new FormData(form); const s = (k: string) => String(f.get(k) || '').trim() || undefined;
    void run(async () => {
      await api('/pharmacy/receive', { sku: s('sku'), quantity: s('qty'), lotNumber: s('lot'), expiryDate: s('exp'), unitCost: s('cost'), sellPrice: s('sell') });
      toast.success('تم التوريد'); form.reset(); refreshAll();
    });
  };
  const showMoves = (d: Drug) => void run(async () => setMoves({ drug: d, rows: await api(`/pharmacy/drugs/${d.id}/movements?limit=100`) }));
  return (
    <div className="layout">
      <div className="stack">
        <section className="panel">
          <div className="panel-title"><span>رصيد المخزن</span><span className="list-meta">{drugs.data ? `${shown.length} صنف` : '…'}</span></div>
          <input type="search" aria-label="بحث في المخزن" placeholder="اسم / باركود / كود" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="scroll s320">
            <table data-no-search><thead><tr><th>الصنف</th><th>الرصيد</th><th>أقرب صلاحية</th><th>سعر البيع</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
              <tbody>
                {drugs.data && !shown.length && <tr><td colSpan={5}>لا نتائج</td></tr>}
                {shown.map((d) => <tr key={d.id}><td><strong>{d.name}</strong><div className="list-meta"><bdi>{d.sku}</bdi>{d.isControlled && <> · <span>مراقب</span></>}</div></td><td className="num">{d.quantity}</td><td>{day(d.nearestExpiry)}</td><td className="num">{money(d.sellPrice)}</td><td><button className="btn btn-sm" type="button" onClick={() => showMoves(d)}>حركة</button></td></tr>)}
              </tbody></table>
          </div>
        </section>
        {moves && (
          <section className="panel">
            <div className="panel-title"><span>{`حركة الصنف: ${moves.drug.name}`}</span><button className="btn" type="button" onClick={() => setMoves(null)}>إغلاق</button></div>
            <div className="scroll s300">
              <table><thead><tr><th>التاريخ</th><th>النوع</th><th>تشغيلة</th><th>كمية</th><th>الرصيد بعدها</th><th>البيان</th></tr></thead>
                <tbody>
                  {!moves.rows.length && <tr><td colSpan={6}>لا حركات</td></tr>}
                  {moves.rows.map((m, i) => <tr key={i}><td>{String(m.createdAt).slice(0, 16).replace('T', ' ')}</td><td>{MOVE[m.type] || m.type}</td><td><bdi>{m.lotNumber || '—'}</bdi></td><td className="num">{m.quantity}</td><td className="num">{m.balanceAfter}</td><td>{m.reason}</td></tr>)}
                </tbody></table>
            </div>
          </section>
        )}
        <section className="panel">
          <h2>تسجيل / تعديل دواء</h2>
          {can('inventory:manage') && <form onSubmit={saveDrug}>
            <div className="field-row"><div className="field"><label htmlFor="d-sku">الكود *</label><input id="d-sku" name="sku" required /></div><div className="field"><label htmlFor="d-name">الاسم *</label><input id="d-name" name="name" required /></div></div>
            <div className="field-row"><div className="field"><label htmlFor="d-gen">الاسم العلمي</label><input id="d-gen" name="genericName" /></div><div className="field"><label htmlFor="d-man">الشركة</label><input id="d-man" name="manufacturer" /></div></div>
            <div className="field-row"><div className="field"><label htmlFor="d-bar">باركود</label><input id="d-bar" name="barcode" /></div><div className="field"><label htmlFor="d-unit">وحدة</label><input id="d-unit" name="unit" defaultValue="علبة" /></div></div>
            <div className="field-row"><div className="field"><label htmlFor="d-cost">سعر التكلفة</label><input id="d-cost" name="unitCost" inputMode="decimal" defaultValue="0" /></div><div className="field"><label htmlFor="d-sell">سعر البيع</label><input id="d-sell" name="sellPrice" inputMode="decimal" defaultValue="0" /></div></div>
            <div className="field-row"><div className="field"><label htmlFor="d-min">حد إعادة الطلب</label><input id="d-min" name="minStock" inputMode="numeric" defaultValue="10" /></div><div className="field"><label htmlFor="d-sch">جدول الصنف</label><select id="d-sch" name="scheduleClass" data-no-search>{SCHED.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div></div>
            <div className="field-row"><div className="field"><label htmlFor="d-vat">ضريبة %</label><input id="d-vat" name="vatRate" inputMode="decimal" defaultValue="14" /></div><div className="field end"><label className="check"><input type="checkbox" name="isControlled" /> دواء مراقب</label></div></div>
            <button className="btn btn-primary" type="submit" disabled={busy}>حفظ الدواء</button>
          </form>}
        </section>
      </div>
      <div className="stack">
        <section className="panel">
          <h2>توريد تشغيلة (صلاحية)</h2>
          {can('inventory:manage') && <form onSubmit={receive}>
            <div className="field-row"><div className="field"><label htmlFor="r-sku">كود الصنف *</label><input id="r-sku" name="sku" required list="ph-skus" /></div><div className="field"><label htmlFor="r-qty">الكمية *</label><input id="r-qty" name="qty" required inputMode="decimal" /></div></div>
            <div className="field-row"><div className="field"><label htmlFor="r-lot">رقم التشغيلة *</label><input id="r-lot" name="lot" required /></div><div className="field"><label htmlFor="r-exp">تاريخ الصلاحية</label><input id="r-exp" name="exp" type="date" /></div></div>
            <div className="field-row"><div className="field"><label htmlFor="r-cost">تكلفة الوحدة</label><input id="r-cost" name="cost" inputMode="decimal" /></div><div className="field"><label htmlFor="r-sell">سعر البيع</label><input id="r-sell" name="sell" inputMode="decimal" /></div></div>
            <button className="btn btn-primary" type="submit" disabled={busy}>توريد للمخزون</button>
          </form>}
        </section>
        <section className="panel">
          <div className="panel-title"><span>أصناف الجداول</span>
            <ExportButtons title="أصناف الجداول" rows={sched.data} columns={[
              { label: 'الجدول', tr: true, value: (d) => SCHED.find(([k]) => k === d.scheduleClass)?.[1] || d.scheduleClass }, { label: 'الصنف', value: (d) => d.name }, { label: 'الكود', value: (d) => d.sku }
            ]} /><button className="btn" type="button" onClick={() => void sched.reload()}>تحديث</button></div>
          {sched.data && !sched.data.length && <p className="list-meta">لا أصناف جداول</p>}
          <ul className="plain">{sched.data?.map((d) => <li key={d.sku}><span>{SCHED.find(([k]) => k === d.scheduleClass)?.[1] || d.scheduleClass}</span>: {d.name} <bdi className="list-meta">{`(${d.sku})`}</bdi></li>)}</ul>
        </section>
      </div>
    </div>
  );
}

function Expired({ exp, refreshAll }: { exp: { data: { lots: Lot[]; totals: Record<string, { lots: number; cost: number }> } | undefined }; refreshAll(): void }) {
  const { busy, run } = useAction();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const wos = useLoad(() => api<Array<{ writeoffNumber: string; reasonType: string; lots: number; totalCost: number; createdAt: string }>>('/pharmacy/write-offs?limit=30'));
  const lots = exp.data?.lots || [];
  const writeOff = () => void run(async () => {
    if (!picked.size) throw new Error('حدد تشغيلة منتهية واحدة على الأقل');
    const cost = lots.filter((l) => picked.has(l.lotId)).reduce((t, l) => t + l.costValue, 0);
    const v = await ask({ title: 'إعدام أدوية منتهية', message: `سيتم إعدام ${picked.size} تشغيلة بتكلفة ${money(cost)} ج.م وخصمها من المخزن. لا يمكن التراجع.`, saveLabel: 'تأكيد الإعدام', fields: [reasonField('ملاحظات المحضر')] });
    if (!v) return;
    const wo = await api<{ writeoffNumber: string }>('/pharmacy/write-offs', { reasonType: 'expired', reason: v.reason, items: [...picked].map((lotId) => ({ lotId })) });
    toast.success(`تم الإعدام: ${wo.writeoffNumber}`);
    setPicked(new Set()); await wos.reload(); refreshAll();
  });
  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-title"><span>الأدوية المنتهية وقريبة الانتهاء (90 يومًا)</span></div>
        <div className="metrics">{exp.data && (['expired', 'd30', 'd60', 'd90'] as const).map((k) => <div className={`metric b-${k}`} key={k}><b>{exp.data!.totals[k].lots}</b>{BUCKET[k]}<div className="list-meta">{`${money(exp.data!.totals[k].cost)} ج.م`}</div></div>)}</div>
        <div className="scroll s380">
          <table><thead><tr><th><span className="sr-only">تحديد</span></th><th>الصنف</th><th>تشغيلة</th><th>الصلاحية</th><th>متبقي</th><th>كمية</th><th>تكلفة</th></tr></thead>
            <tbody>
              {exp.data && !lots.length && <tr><td colSpan={7}>لا أصناف منتهية أو قريبة الانتهاء</td></tr>}
              {lots.map((l) => (
                <tr key={l.lotId} className={`is-${l.bucket}`}>
                  <td>{l.bucket === 'expired' && <input type="checkbox" aria-label={`تحديد ${l.name}`} checked={picked.has(l.lotId)} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(l.lotId); else n.delete(l.lotId); return n; })} />}</td>
                  <td>{l.name}</td><td><bdi>{l.lotNumber}</bdi></td><td>{day(l.expiryDate)}</td><td>{l.daysLeft < 0 ? `منتهية منذ ${Math.abs(l.daysLeft)} يوم` : `${l.daysLeft} يوم`}</td><td className="num">{l.quantity}</td><td className="num">{money(l.costValue)}</td>
                </tr>
              ))}
            </tbody></table>
        </div>
        <div className="actions top">
          {can('inventory:manage') && <button className="btn btn-primary" type="button" disabled={busy || !picked.size} onClick={writeOff}>{picked.size ? `إعدام المنتهي المحدد (${picked.size})` : 'إعدام المنتهي المحدد'}</button>}
          <span className="list-meta">الإعدام يخصم الرصيد ويسجل قيد خسارة ومحضرًا بالرقم</span>
        </div>
      </section>
      <section className="panel">
        <div className="panel-title"><span>محاضر الإعدام</span><button className="btn" type="button" onClick={() => void wos.reload()}>تحديث</button></div>
        <div className="scroll s260">
          <table><thead><tr><th>رقم</th><th>السبب</th><th>تشغيلات</th><th>التكلفة</th><th>التاريخ</th></tr></thead>
            <tbody>
              {wos.data && !wos.data.length && <tr><td colSpan={5}>لا محاضر إعدام</td></tr>}
              {wos.data?.map((w) => <tr key={w.writeoffNumber}><td><bdi>{w.writeoffNumber}</bdi></td><td>{WO[w.reasonType] || w.reasonType}</td><td className="num">{w.lots}</td><td className="num">{money(w.totalCost)}</td><td>{day(w.createdAt)}</td></tr>)}
            </tbody></table>
        </div>
      </section>
    </div>
  );
}

function Purchases({ drugs, refreshAll }: { drugs: Drug[]; refreshAll(): void }) {
  const { busy, run } = useAction();
  const suppliers = useLoad(() => api<Array<{ id: number; code: string; name: string; phone?: string; taxId?: string; address?: string; active?: boolean }>>('/pharmacy/suppliers'));
  const purchases = useLoad(() => api<Array<{ id: number; purchaseNumber: string; supplierName?: string; vatAmount: number; total: number }>>('/pharmacy/purchases?limit=20'));
  // kind: a plain new delivery, the invoice for goods already received by توريد, or a separate
  // delivery of a lot that still has a receipt waiting for its invoice.
  type LineKind = 'new' | 'receipt' | 'newStock';
  const KIND_LABEL: Record<LineKind, string> = { new: 'بضاعة جديدة', receipt: 'على توريد سابق', newStock: 'شحنة جديدة لنفس التشغيلة' };
  const [lines, setLines] = useState<Array<{ sku: string; quantity: string; lotNumber: string; expiryDate?: string; unitCost: string; kind: LineKind }>>([]);
  const [line, setLine] = useState<{ sku: string; quantity: string; lotNumber: string; expiryDate: string; unitCost: string; kind: LineKind }>({ sku: '', quantity: '', lotNumber: '', expiryDate: '', unitCost: '', kind: 'new' });
  const [head, setHead] = useState({ supplierId: '', supInv: '', discount: '0' });
  const saveSupplier = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget; const f = new FormData(form); const s = (k: string) => String(f.get(k) || '').trim() || undefined;
    void run(async () => { await api('/pharmacy/suppliers', { code: s('code'), name: s('name'), taxId: s('tax'), phone: s('phone') }); toast.success('تم حفظ المورد'); form.reset(); await suppliers.reload(); });
  };
  const editSupplier = (s: NonNullable<typeof suppliers.data>[number]) => void run(async () => {
    const r = await editRecord({ title: `تعديل المورد ${s.code}`, values: s, fields: [{ key: 'name', label: 'الاسم', required: true, maxLength: 200 }, { key: 'taxId', label: 'الرقم الضريبي', maxLength: 50 }, { key: 'phone', label: 'الهاتف', type: 'tel', maxLength: 40 }, { key: 'address', label: 'العنوان', wide: true, maxLength: 500 }, { key: 'active', label: 'المورد نشط', type: 'checkbox', wide: true }], save: (p) => patch(`/pharmacy/suppliers/${s.id}`, p) });
    if (r) { toast.success('تم تعديل المورد'); await suppliers.reload(); }
  });
  const addLine = () => {
    if (!line.sku.trim() || !line.quantity || !line.lotNumber.trim() || !line.unitCost) { toast.error('أكمل بيانات البند'); return; }
    setLines((l) => [...l, { ...line, sku: line.sku.trim(), lotNumber: line.lotNumber.trim(), expiryDate: line.expiryDate || undefined }]);
    setLine({ sku: '', quantity: '', lotNumber: '', expiryDate: '', unitCost: '', kind: 'new' });
  };
  const post = () => void run(async () => {
    if (!lines.length) throw new Error('أضف بنداً واحداً على الأقل');
    const items = lines.map(({ kind, ...l }) => ({ ...l, againstReceipt: kind === 'receipt' || undefined, newStock: kind === 'newStock' || undefined }));
    const r = await api<{ matchNote?: string | null }>('/pharmacy/purchases', { supplierId: head.supplierId ? Number(head.supplierId) : undefined, supplierInvoiceNo: head.supInv.trim() || undefined, discount: Number(head.discount || 0), items });
    toast.success('تم ترحيل فاتورة الشراء');
    if (r?.matchNote) toast.error(`سعر الفاتورة مختلف عن التوريد، راجعه مع الحسابات: ${r.matchNote}`);
    setLines([]); setHead({ supplierId: '', supInv: '', discount: '0' });
    await purchases.reload(); refreshAll();
  });
  const sumLines = lines.reduce((s, l) => s + Number(l.quantity) * Number(l.unitCost), 0);
  const L = (k: Exclude<keyof typeof line, 'kind'>) => ({ value: line[k], onChange: (e: { target: { value: string } }) => setLine({ ...line, [k]: e.target.value }) });
  return (
    <div className="layout">
      <div className="stack">
        <section className="panel">
          <h2>الموردين</h2>
          {can('inventory:manage') && <form onSubmit={saveSupplier}>
            <div className="field-row"><div className="field"><label htmlFor="s-code">الكود *</label><input id="s-code" name="code" required /></div><div className="field"><label htmlFor="s-name">الاسم *</label><input id="s-name" name="name" required /></div></div>
            <div className="field-row"><div className="field"><label htmlFor="s-tax">البطاقة الضريبية</label><input id="s-tax" name="tax" /></div><div className="field"><label htmlFor="s-phone">الهاتف</label><input id="s-phone" name="phone" type="tel" /></div></div>
            <button className="btn btn-primary" type="submit" disabled={busy}>حفظ المورد</button>
          </form>}
          {suppliers.data && !suppliers.data.length && <p className="list-meta">لا موردين</p>}
          {suppliers.data?.map((s) => (
            <div className="sup-row" key={s.id}><span><bdi>{s.code}</bdi> — {s.name}{s.phone && <> · <bdi>{s.phone}</bdi></>}{s.active === false && <> · <span className="list-meta">موقوف</span></>}</span><button className="btn btn-sm" type="button" onClick={() => editSupplier(s)}>تعديل</button></div>
          ))}
        </section>
      </div>
      <div className="stack">
        <section className="panel">
          <h2>فاتورة شراء كاملة (متعددة البنود)</h2>
          <div className="field-row">
            <div className="field"><label htmlFor="p-sup">المورد</label><select id="p-sup" value={head.supplierId} onChange={(e) => setHead({ ...head, supplierId: e.target.value })}><option value="">بدون مورد</option>{suppliers.data?.filter((s) => s.active !== false).map((s) => <option key={s.id} value={s.id}>{`${s.code} — ${s.name}`}</option>)}</select></div>
            <div className="field"><label htmlFor="p-inv">رقم فاتورة المورد</label><input id="p-inv" value={head.supInv} onChange={(e) => setHead({ ...head, supInv: e.target.value })} /></div>
          </div>
          <div className="field-row"><div className="field"><label htmlFor="p-sku">كود الصنف</label><input id="p-sku" list="ph-skus" {...L('sku')} /></div><div className="field"><label htmlFor="p-qty">الكمية</label><input id="p-qty" inputMode="decimal" {...L('quantity')} /></div></div>
          <div className="field-row"><div className="field"><label htmlFor="p-lot">تشغيلة</label><input id="p-lot" {...L('lotNumber')} /></div><div className="field"><label htmlFor="p-exp">الصلاحية</label><input id="p-exp" type="date" {...L('expiryDate')} /></div></div>
          <div className="field-row"><div className="field"><label htmlFor="p-cost">تكلفة الوحدة</label><input id="p-cost" inputMode="decimal" {...L('unitCost')} /></div><div className="field"><label htmlFor="p-disc">خصم الفاتورة</label><input id="p-disc" inputMode="decimal" value={head.discount} onChange={(e) => setHead({ ...head, discount: e.target.value })} /></div></div>
          <div className="field"><label htmlFor="p-kind">نوع البند</label><select id="p-kind" value={line.kind} onChange={(e) => setLine({ ...line, kind: e.target.value as LineKind })}>{(Object.keys(KIND_LABEL) as LineKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></div>
          <div className="actions"><button className="btn" type="button" onClick={addLine}>إضافة بند للفاتورة</button>{can('inventory:manage') && <button className="btn btn-primary" type="button" disabled={busy || !lines.length} onClick={post}>ترحيل فاتورة الشراء</button>}</div>
          {!lines.length ? <p className="list-meta">لا بنود بعد</p> : (
            <table className="top"><thead><tr><th>الصنف</th><th>الكمية</th><th>تشغيلة</th><th>الصلاحية</th><th>التكلفة</th><th>النوع</th><th><span className="sr-only">حذف</span></th></tr></thead>
              <tbody>{lines.map((l, i) => <tr key={i}><td><bdi>{l.sku}</bdi> <span className="list-meta">{drugs.find((d) => d.sku === l.sku)?.name || ''}</span></td><td className="num">{l.quantity}</td><td><bdi>{l.lotNumber}</bdi></td><td>{l.expiryDate || '—'}</td><td className="num">{money(l.unitCost)}</td><td>{KIND_LABEL[l.kind]}</td><td><button className="btn btn-sm" type="button" aria-label="حذف البند" onClick={() => setLines((x) => x.filter((_, j) => j !== i))}>×</button></td></tr>)}
                <tr className="total"><td colSpan={4}>الإجمالي قبل الخصم والضريبة</td><td className="num">{money(sumLines)}</td><td /><td /></tr></tbody></table>
          )}
          <div className="scroll s160 top">
            <table><thead><tr><th>رقم</th><th>مورد</th><th>ضريبة</th><th>الإجمالي</th></tr></thead>
              <tbody>
                {purchases.data && !purchases.data.length && <tr><td colSpan={4}>لا فواتير شراء</td></tr>}
                {purchases.data?.map((p) => <tr key={p.id}><td><bdi>{p.purchaseNumber}</bdi></td><td>{p.supplierName || '—'}</td><td className="num">{money(p.vatAmount)}</td><td className="num">{money(p.total)}</td></tr>)}
              </tbody></table>
          </div>
        </section>
      </div>
    </div>
  );
}

function Counts({ drugs, refreshAll }: { drugs: Drug[]; refreshAll(): void }) {
  const { busy, run } = useAction();
  const [lines, setLines] = useState<Array<{ itemId: number; countedQty: number }>>([]);
  const [item, setItem] = useState('');
  const [qty, setQty] = useState('');
  const [notes, setNotes] = useState('');
  const add = () => {
    if (!item || qty === '') { toast.error('أدخل الصنف والكمية'); return; }
    setLines((l) => [...l.filter((x) => x.itemId !== Number(item)), { itemId: Number(item), countedQty: Number(qty) }]);
    setItem(''); setQty('');
  };
  const post = () => void run(async () => {
    if (!lines.length) throw new Error('أضف أصناف الجرد');
    await api('/pharmacy/stock-counts', { notes: notes || undefined, post: true, items: lines });
    toast.success('تم ترحيل الجرد');
    setLines([]); setNotes(''); refreshAll();
  });
  return (
    <section className="panel">
      <h2>جرد دوري (متعدد)</h2>
      <div className="field-row">
        <div className="field grow"><label htmlFor="c-item">الصنف</label><select id="c-item" value={item} onChange={(e) => setItem(e.target.value)}><option value="">اختر الصنف</option>{drugs.map((d) => <option key={d.id} value={d.id}>{`${d.name} (${d.sku}) · الرصيد ${d.quantity}`}</option>)}</select></div>
        <div className="field"><label htmlFor="c-qty">الكمية الفعلية</label><input id="c-qty" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} /></div>
      </div>
      <div className="field"><label htmlFor="c-notes">ملاحظات</label><input id="c-notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
      <div className="actions"><button className="btn" type="button" onClick={add}>إضافة الصنف للجرد</button>{can('inventory:manage') && <button className="btn btn-primary" type="button" disabled={busy || !lines.length} onClick={post}>ترحيل الجرد</button>}</div>
      {!lines.length ? <p className="list-meta">لا أصناف جرد بعد</p> : (
        <table className="top"><thead><tr><th>الصنف</th><th>الرصيد بالنظام</th><th>المعدود</th><th>الفرق</th><th><span className="sr-only">حذف</span></th></tr></thead>
          <tbody>{lines.map((l) => { const d = drugs.find((x) => Number(x.id) === l.itemId); const diff = l.countedQty - Number(d?.quantity || 0); return (
            <tr key={l.itemId}><td>{d?.name || `#${l.itemId}`}</td><td className="num">{d?.quantity ?? '—'}</td><td className="num">{l.countedQty}</td><td className={`num ${diff < 0 ? 'neg' : diff > 0 ? 'pos' : ''}`}>{diff > 0 ? `+${diff}` : diff}</td><td><button className="btn btn-sm" type="button" aria-label="حذف" onClick={() => setLines((x) => x.filter((y) => y.itemId !== l.itemId))}>×</button></td></tr>
          ); })}</tbody></table>
      )}
    </section>
  );
}

type CreditSale = { id: number; invoiceNumber: string; createdAt: string; customer?: string; mrn?: string; total: number; paid: number; remaining: number };
type Collected = { receiptNumber: string; invoiceNumber: string; amount: number; method: string; paid: number; remaining: number };
const PAY_METHOD: Record<string, string> = { cash: 'نقدي', card: 'بطاقة', transfer: 'تحويل' };

function Credit({ refreshAll }: { refreshAll(): void }) {
  const { busy, run } = useAction();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const list = useLoad(() => api<{ items: CreditSale[]; total: number }>(`/pharmacy/credit-sales${query ? `?q=${encodeURIComponent(query)}` : ''}`), query);
  const collect = (s: CreditSale) => void run(async () => {
    const v = await ask({ title: `تحصيل الفاتورة ${s.invoiceNumber}`, saveLabel: 'تحصيل', fields: [
      amountField('المبلغ المحصّل', money(s.remaining)),
      { name: 'method', label: 'طريقة الدفع', type: 'select', value: 'cash', options: Object.entries(PAY_METHOD) },
      { name: 'notes', label: 'ملاحظات', type: 'textarea', maxLength: 1000 }
    ] });
    if (!v) return;
    const r = await api<Collected>(`/pharmacy/sales/${s.id}/collect`, { amount: v.amount, method: v.method, notes: v.notes || undefined }, { idempotencyKey: newKey() });
    toast.success(`تم التحصيل، إيصال ${r.receiptNumber}`, { duration: 7000 });
    try {
      print('printSlip', {
        title: 'إيصال تحصيل بيع آجل', big: r.receiptNumber,
        rows: [['فاتورة الصيدلية', r.invoiceNumber], ['العميل', s.customer || null], ['المبلغ', `${money(r.amount)} ج.م`], ['طريقة الدفع', PAY_METHOD[r.method] || r.method], ['المتبقي على الفاتورة', `${money(r.remaining)} ج.م`]].filter(([, x]) => x)
      });
    } catch { /* the collection is saved; the receipt can be printed again from the sale */ }
    await list.reload(); refreshAll();
  });
  return (
    <section className="panel">
      <div className="panel-title"><span>مبيعات آجلة لم تُحصَّل</span>{list.data && <span className="num">{`الإجمالي المستحق ${money(list.data.total)} ج.م`}</span>}</div>
      <form className="field-row" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }}>
        <div className="field grow"><label htmlFor="cr-q">بحث</label><input id="cr-q" type="search" value={q} placeholder="رقم الفاتورة أو اسم العميل أو رقم الملف" onChange={(e) => setQ(e.target.value)} /></div>
        <div className="field end"><button className="btn" type="submit">بحث</button></div>
      </form>
      {list.error && <p className="message error" role="alert">{list.error.message}</p>}
      <div className="scroll s420">
        <table><thead><tr><th>الفاتورة</th><th>التاريخ</th><th>العميل</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th><th></th></tr></thead>
          <tbody>
            {!list.data && !list.error && <tr><td colSpan={7} className="muted">جارٍ التحميل…</td></tr>}
            {list.data && !list.data.items.length && <tr><td colSpan={7}>لا توجد مبيعات آجلة مستحقة</td></tr>}
            {list.data?.items.map((s) => (
              <tr key={s.id}>
                <td><bdi>{s.invoiceNumber}</bdi></td><td>{day(s.createdAt)}</td>
                <td>{s.customer || '—'}{s.mrn && <> · <bdi>{s.mrn}</bdi></>}</td>
                <td className="num">{money(s.total)}</td><td className="num">{money(s.paid)}</td><td className="num neg">{money(s.remaining)}</td>
                <td className="row-actions">
                  {can('pharmacy:sell') && <button className="btn btn-sm btn-primary" type="button" disabled={busy} onClick={() => collect(s)}>تحصيل</button>}
                  <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void run(async () => print('printPharmacyInvoice', await api(`/pharmacy/sales/${s.id}`)))}>طباعة</button>
                </td>
              </tr>
            ))}
          </tbody></table>
      </div>
    </section>
  );
}

function Reports() {
  const { busy, run } = useAction();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [r, setR] = useState<{ from: string; to: string; sales: { count: number; total: number; discount: number; vat: number }; purchases: { count: number; total: number; vat: number }; netVatPayable: number } | null>(null);
  const show = () => void run(async () => { const q = new URLSearchParams(); if (from) q.set('from', from); if (to) q.set('to', to); setR(await api(`/pharmacy/tax-report?${q}`)); });
  return (
    <section className="panel">
      <h2>تقرير ضريبي</h2>
      <div className="field-row">
        <div className="field"><label htmlFor="t-from">من</label><input id="t-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="field"><label htmlFor="t-to">إلى</label><input id="t-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <div className="field end"><button className="btn" type="button" disabled={busy} onClick={show}>عرض التقرير</button></div>
      </div>
      {r && (
        <table className="top tax"><tbody>
          <tr><th>الفترة</th><td><bdi>{`${r.from} → ${r.to}`}</bdi></td></tr>
          <tr><th>المبيعات</th><td>{`${r.sales.count} فاتورة · إجمالي ${money(r.sales.total)} · خصم ${money(r.sales.discount)} · ضريبة المبيعات ${money(r.sales.vat)}`}</td></tr>
          <tr><th>المشتريات</th><td>{`${r.purchases.count} فاتورة · إجمالي ${money(r.purchases.total)} · ضريبة مدخلة ${money(r.purchases.vat)}`}</td></tr>
          <tr className="total"><th>صافي الضريبة المستحقة</th><td className="num">{money(r.netVatPayable)}</td></tr>
        </tbody></table>
      )}
    </section>
  );
}

export function Screen() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const dash = useLoad(() => api<{ salesCount: number; salesAmount: number; estimatedProfit: number; lowStockCount: number; expiringLots90d: number; stockCostValue: number; stockSellValue: number }>('/pharmacy/dashboard'));
  const drugs = useLoad(() => api<Drug[]>('/pharmacy/drugs?includeZero=1'));
  const exp = useLoad(() => api<{ lots: Lot[]; totals: Record<string, { lots: number; cost: number }> }>('/pharmacy/expiry-overview'));
  const low = useLoad(() => api<Array<{ name: string; sku: string; quantity: number; threshold: number; shortage: number }>>('/pharmacy/low-stock'));
  const rx = useLoad(() => (can('rx:read') ? api<Rx[]>('/prescriptions?status=open&limit=50') : Promise.resolve([] as Rx[])));
  const [shiftKey, setShiftKey] = useState(0);
  useLive('rx', () => void rx.reload());
  useEffect(() => { const on = () => setTab(tabFromHash()); window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on); }, []);
  const pick = (t: Tab) => { setTab(t); history.replaceState(null, '', `#${t}`); };
  const refreshAll = () => { void dash.reload(); void drugs.reload(); void exp.reload(); void low.reload(); setShiftKey((k) => k + 1); };
  const d = dash.data;
  const badges: Partial<Record<Tab, number>> = { expired: exp.data?.totals.expired.lots, low: low.data?.length };
  return (
    <div className="pharmacy">
      {can('shift:open') && <ShiftBar key={shiftKey} onChange={() => void dash.reload()} />}
      <div className="metrics">
        {d && ([['مبيعات اليوم', d.salesCount], ['قيمة المبيعات', money(d.salesAmount)], ['ربح تقديري', money(d.estimatedProfit)], ['نواقص', d.lowStockCount], ['قرب انتهاء', d.expiringLots90d], ['قيمة المخزون (تكلفة)', money(d.stockCostValue)], ['قيمة المخزون (بيع)', money(d.stockSellValue)]] as const)
          .map(([k, v]) => <div className="metric" key={k}><b>{v}</b>{k}</div>)}
      </div>
      <div className="tabs-row">
        <Segmented label="أقسام الصيدلية" value={tab} options={TABS.map(([k, l]) => [k, badges[k] ? `${l} (${badges[k]})` : l])} onChange={pick} />
      </div>
      <datalist id="ph-skus">{drugs.data?.map((x) => <option key={x.id} value={x.sku}>{x.name}</option>)}</datalist>
      {tab === 'sales' && <Sales rx={rx} reloadRx={rx.reload} refreshAll={refreshAll} />}
      {tab === 'credit' && <Credit refreshAll={refreshAll} />}
      {tab === 'store' && <Store drugs={drugs} refreshAll={refreshAll} />}
      {tab === 'expired' && <Expired exp={exp} refreshAll={refreshAll} />}
      {tab === 'low' && (
        <section className="panel">
          <div className="panel-title"><span>النواقص (تحت حد إعادة الطلب)</span><button className="btn" type="button" onClick={() => void low.reload()}>تحديث</button></div>
          <div className="scroll s420">
            <table><thead><tr><th>الصنف</th><th>الكود</th><th>الرصيد</th><th>الحد</th><th>العجز</th></tr></thead>
              <tbody>
                {low.data && !low.data.length && <tr><td colSpan={5}>لا نواقص</td></tr>}
                {low.data?.map((r) => <tr key={r.sku}><td>{r.name}</td><td><bdi>{r.sku}</bdi></td><td className="num">{r.quantity}</td><td className="num">{r.threshold}</td><td className="num neg">{r.shortage}</td></tr>)}
              </tbody></table>
          </div>
        </section>
      )}
      {tab === 'purchases' && <Purchases drugs={drugs.data || []} refreshAll={refreshAll} />}
      {tab === 'counts' && <Counts drugs={drugs.data || []} refreshAll={refreshAll} />}
      {tab === 'reports' && <Reports />}
    </div>
  );
}
