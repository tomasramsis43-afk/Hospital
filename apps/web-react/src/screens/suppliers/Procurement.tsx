import { useState, type FormEvent } from 'react';
import { api, ask, confirmDialog, newKey, print, reasonField, toast, user } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';

type SupplierRef = { id: number; tradeName: string; status: string };
type Item = { id: number; sku: string; name: string };
type Order = { id: number; orderNumber: string; supplierId: number; supplierName?: string; status: string; total: number; subtotal: number; vatAmount: number; discount: number; expectedDelivery?: string; createdAt: string };
type OrderLine = { id: number; itemId: number | null; itemName?: string; sku?: string; description: string; quantity: number; receivedQuantity: number; open: number; unit: string; unitCost: number; vatRate: number };
type Receipt = { id: number; receiptNumber: string; status: string; receivedAt: string; value: number; invoiceNumber: string | null };
type OrderFull = Order & { items: OrderLine[]; receipts: Receipt[] };
type Payable = { kind: 'invoice' | 'purchase'; id: number; number: string; supplier?: string; date: string; dueDate?: string; total: number; paid: number; remaining: number };
type PayRequest = { id: number; supplierName?: string; invoiceNumber?: string; purchaseNumber?: string; amount: number; paymentMethod: string; status: string; requestedBy?: number; reference?: string; rejectionReason?: string; createdAt: string; paidAt?: string };

const money = (x: unknown) => Number(x || 0).toFixed(2);
const day = (v?: string | null) => (v ? String(v).slice(0, 10) : '—');
const can = (p: string) => { const perms = user()?.permissions; return !perms || perms.includes(p); };
const ORDER_ST: Record<string, string> = { draft: 'مسودة', pending_approval: 'بانتظار الاعتماد', approved: 'معتمد', sent: 'مرسل للمورد', confirmed: 'مؤكد من المورد', partially_received: 'مستلم جزئياً', completed: 'مستلم بالكامل', closed: 'مغلق', cancelled: 'ملغى' };
const NEXT: Record<string, Array<[string, string]>> = {
  pending_approval: [['approved', 'اعتماد الأمر'], ['cancelled', 'إلغاء الأمر']],
  approved: [['sent', 'إرسال للمورد'], ['confirmed', 'تأكيد المورد'], ['cancelled', 'إلغاء الأمر']],
  sent: [['confirmed', 'تأكيد المورد'], ['cancelled', 'إلغاء الأمر']],
  confirmed: [['cancelled', 'إلغاء الأمر']],
  partially_received: [['closed', 'إغلاق الأمر']],
  completed: [['closed', 'إغلاق الأمر']]
};
const RECEIVABLE = ['approved', 'sent', 'confirmed', 'partially_received'];
const PAY_METHOD: Record<string, string> = { transfer: 'تحويل بنكي', cheque: 'شيك', card: 'بطاقة', cash: 'نقدي من الخزنة الرئيسية' };
const REQ_ST: Record<string, string> = { requested: 'بانتظار الاعتماد', approved: 'معتمد للصرف', paid: 'مصروف', rejected: 'مرفوض' };

function Status({ s, map }: { s: string; map: Record<string, string> }) {
  const tone = ['approved', 'completed', 'paid', 'confirmed'].includes(s) ? 'active' : ['cancelled', 'rejected'].includes(s) ? 'danger' : ['pending_approval', 'requested', 'partially_received'].includes(s) ? 'warn' : 'neutral';
  return <span className={`badge ${tone}`}>{map[s] || s}</span>;
}

type NewLine = { itemId: string; quantity: string; unitCost: string; vatRate: string };
const blankLine = (): NewLine => ({ itemId: '', quantity: '1', unitCost: '', vatRate: '14' });

function NewOrder({ suppliers, onDone }: { suppliers: SupplierRef[]; onDone(id: number): void }) {
  const { busy, run } = useAction();
  const items = useLoad(() => api<Item[]>('/inventory/items'));
  const [lines, setLines] = useState<NewLine[]>([blankLine()]);
  const set = (i: number, k: keyof NewLine, v: string) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const net = lines.reduce((s, l) => s + Number(l.quantity || 0) * Number(l.unitCost || 0), 0);
  const vat = lines.reduce((s, l) => s + Number(l.quantity || 0) * Number(l.unitCost || 0) * Number(l.vatRate || 0) / 100, 0);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    void run(async () => {
      const chosen = lines.filter((l) => l.itemId);
      if (!chosen.length) { toast.error('أضف صنفاً واحداً على الأقل'); return; }
      const o = await api<Order>('/procurement/orders', {
        supplierId: Number(f.supplierId), expectedDelivery: f.expectedDelivery || undefined, paymentTerms: f.paymentTerms || undefined, notes: f.notes || undefined,
        items: chosen.map((l) => ({ itemId: Number(l.itemId), description: items.data?.find((x) => x.id === Number(l.itemId))?.name, quantity: Number(l.quantity), unitCost: Number(l.unitCost), vatRate: Number(l.vatRate) }))
      });
      toast.success(`تم إنشاء أمر الشراء ${o.orderNumber}، بانتظار الاعتماد`);
      onDone(o.id);
    });
  };
  const active = suppliers.filter((s) => s.status === 'active');
  return (
    <form className="panel" onSubmit={submit}>
      <div className="panel-title"><span>أمر شراء جديد</span></div>
      <div className="form-grid">
        <div className="field"><label htmlFor="po-sup">المورد</label>
          <select id="po-sup" name="supplierId" required defaultValue=""><option value="" disabled>اختر موردًا نشطًا</option>{active.map((s) => <option key={s.id} value={s.id}>{s.tradeName}</option>)}</select></div>
        <div className="field"><label htmlFor="po-date">موعد التوريد المتوقع</label><input id="po-date" name="expectedDelivery" type="date" /></div>
        <div className="field"><label htmlFor="po-terms">شروط الدفع</label><input id="po-terms" name="paymentTerms" maxLength={200} /></div>
      </div>
      <table className="plain-table lines" data-no-search>
        <thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>الضريبة %</th><th>الإجمالي</th><th></th></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td><select aria-label="الصنف" value={l.itemId} onChange={(e) => set(i, 'itemId', e.target.value)}><option value="">اختر الصنف</option>{items.data?.map((x) => <option key={x.id} value={x.id}>{`${x.name} (${x.sku})`}</option>)}</select></td>
              <td><input aria-label="الكمية" type="number" min="0.001" step="0.001" required={!!l.itemId} value={l.quantity} onChange={(e) => set(i, 'quantity', e.target.value)} /></td>
              <td><input aria-label="سعر الوحدة" type="number" min="0" step="0.01" required={!!l.itemId} value={l.unitCost} onChange={(e) => set(i, 'unitCost', e.target.value)} /></td>
              <td><input aria-label="الضريبة %" type="number" min="0" max="100" step="0.01" value={l.vatRate} onChange={(e) => set(i, 'vatRate', e.target.value)} /></td>
              <td className="num">{money(Number(l.quantity || 0) * Number(l.unitCost || 0) * (1 + Number(l.vatRate || 0) / 100))}</td>
              <td>{lines.length > 1 && <button className="btn btn-sm" type="button" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>حذف البند</button>}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={4}>{`الصافي ${money(net)} · الضريبة ${money(vat)}`}</td><td className="num"><strong>{money(net + vat)}</strong></td><td /></tr></tfoot>
      </table>
      <div className="field"><label htmlFor="po-notes">ملاحظات</label><textarea id="po-notes" name="notes" maxLength={2000} /></div>
      <div className="actions">
        <button className="btn" type="button" onClick={() => setLines((ls) => [...ls, blankLine()])}>إضافة بند</button>
        <button className="btn btn-primary" type="submit" disabled={busy}>حفظ أمر الشراء</button>
      </div>
    </form>
  );
}

function OrderDetail({ id, suppliers, onChanged }: { id: number; suppliers: SupplierRef[]; onChanged(): void }) {
  const { busy, run } = useAction();
  const o = useLoad(() => api<OrderFull>(`/procurement/orders/${id}`), String(id));
  const [recv, setRecv] = useState<Record<number, { quantity: string; lotNumber: string; expiryDate: string }>>({});
  const d = o.data;
  const done = async () => { await o.reload(); onChanged(); };
  const move = (status: string, label: string) => void run(async () => {
    if (!(await confirmDialog(label, `${label} رقم ${d?.orderNumber}؟`, label))) return;
    await api(`/procurement/orders/${id}/status`, { status });
    toast.success(`تم: ${label}`);
    await done();
  });
  const receive = () => void run(async () => {
    const items = Object.entries(recv).filter(([, v]) => Number(v.quantity) > 0)
      .map(([k, v]) => ({ orderItemId: Number(k), quantity: Number(v.quantity), lotNumber: v.lotNumber || undefined, expiryDate: v.expiryDate || undefined }));
    if (!items.length) { toast.error('اكتب الكمية المستلمة لبند واحد على الأقل'); return; }
    const r = await api<{ receiptNumber: string; value: number }>('/procurement/receipts', { orderId: id, items });
    toast.success(`تم الاستلام ${r.receiptNumber} بقيمة ${money(r.value)} ج.م، دخل المخزن`, { duration: 7000 });
    setRecv({});
    await done();
  });
  const invoice = (r: Receipt) => void run(async () => {
    const supplierRate = d ? d.vatAmount / (d.subtotal || 1) : 0;
    const v = await ask({ title: `فاتورة المورد على الاستلام ${r.receiptNumber}`, saveLabel: 'تسجيل الفاتورة وترحيلها', message: `قيمة الاستلام بسعر أمر الشراء ${money(r.value)} ج.م. إن اختلف صافي الفاتورة تُسجل مع علامة فرق للمراجعة.`, fields: [
      { name: 'invoiceNumber', label: 'رقم فاتورة المورد', required: true, maxLength: 80 },
      { name: 'invoiceDate', label: 'تاريخ الفاتورة', type: 'date' },
      { name: 'dueDate', label: 'تاريخ الاستحقاق', type: 'date' },
      { name: 'subtotal', label: 'قيمة الفاتورة قبل الضريبة', type: 'number', step: '0.01', min: 0, required: true, value: money(r.value) },
      { name: 'discount', label: 'الخصم', type: 'number', step: '0.01', min: 0, value: '0' },
      { name: 'vatAmount', label: 'ضريبة القيمة المضافة', type: 'number', step: '0.01', min: 0, value: money(r.value * supplierRate) },
      { name: 'notes', label: 'ملاحظات', type: 'textarea', maxLength: 1000 }
    ] });
    if (!v || !d) return;
    const inv = await api<{ invoiceNumber: string; status: string; total: number; matchNote?: string }>('/supplier-invoices', {
      supplierId: d.supplierId, orderId: d.id, receiptId: r.id, invoiceNumber: v.invoiceNumber, invoiceDate: v.invoiceDate || undefined, dueDate: v.dueDate || undefined,
      subtotal: v.subtotal, discount: v.discount || 0, vatAmount: v.vatAmount || 0, notes: v.notes || undefined
    });
    if (inv.status === 'exception') toast.warning(`سُجلت الفاتورة ${inv.invoiceNumber} مع فرق للمراجعة: ${inv.matchNote}`, { duration: 9000 });
    else toast.success(`سُجلت الفاتورة ${inv.invoiceNumber} بإجمالي ${money(inv.total)} ج.م ومطابقة للاستلام`);
    await done();
  });
  const printOrder = () => d && print('printGenericReport', `أمر شراء ${d.orderNumber}`, 'أمر شراء',
    [['المورد', d.supplierName || suppliers.find((s) => s.id === d.supplierId)?.tradeName, 'الحالة', ORDER_ST[d.status] || d.status], ['التاريخ', day(d.createdAt), 'موعد التوريد', day(d.expectedDelivery)], ['الصافي', money(d.subtotal - d.discount), 'الإجمالي شامل الضريبة', money(d.total)]],
    ['الصنف', 'الكمية', 'المستلم', 'سعر الوحدة', 'الضريبة %'], d.items.map((x) => [x.itemName || x.description, x.quantity, x.receivedQuantity, money(x.unitCost), x.vatRate]));

  if (o.error) return <section className="panel"><p className="message error" role="alert">{o.error.message}</p></section>;
  if (!d) return <section className="panel"><p className="muted">جارٍ التحميل…</p></section>;
  const receivable = RECEIVABLE.includes(d.status) && can('procurement:receive');
  return (
    <section className="panel">
      <div className="panel-title">
        <span><bdi>{d.orderNumber}</bdi>{` · ${d.supplierName || ''} · `}<Status s={d.status} map={ORDER_ST} /></span>
        <span className="actions">
          {can('procurement:approve') && (NEXT[d.status] || []).map(([s, l]) => <button key={s} className={`btn btn-sm${s === 'approved' ? ' btn-primary' : ''}`} type="button" disabled={busy} onClick={() => move(s, l)}>{l}</button>)}
          <button className="btn btn-sm" type="button" onClick={printOrder}>طباعة الأمر</button>
        </span>
      </div>
      <table className="plain-table lines" data-no-search>
        <thead><tr><th>الصنف</th><th>المطلوب</th><th>المستلم</th><th>المتبقي</th><th>سعر الوحدة</th>{receivable && <><th>الكمية المستلمة الآن</th><th>رقم التشغيلة</th><th>تاريخ الانتهاء</th></>}</tr></thead>
        <tbody>
          {d.items.map((x) => {
            const r = recv[x.id] || { quantity: '', lotNumber: '', expiryDate: '' };
            const put = (k: keyof typeof r, v: string) => setRecv((m) => ({ ...m, [x.id]: { ...r, [k]: v } }));
            return (
              <tr key={x.id}>
                <td>{x.itemName || x.description}{x.sku && <> · <bdi className="muted">{x.sku}</bdi></>}</td>
                <td className="num">{x.quantity}</td><td className="num">{x.receivedQuantity}</td><td className="num">{x.open}</td><td className="num">{money(x.unitCost)}</td>
                {receivable && (x.open > 0 ? <>
                  <td><input aria-label="الكمية المستلمة الآن" type="number" min="0" max={x.open} step="0.001" value={r.quantity} onChange={(e) => put('quantity', e.target.value)} /></td>
                  <td><input aria-label="رقم التشغيلة" maxLength={100} value={r.lotNumber} onChange={(e) => put('lotNumber', e.target.value)} /></td>
                  <td><input aria-label="تاريخ الانتهاء" type="date" value={r.expiryDate} onChange={(e) => put('expiryDate', e.target.value)} /></td>
                </> : <td colSpan={3} className="muted">مستلم بالكامل</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
      {receivable && d.items.some((x) => x.open > 0) && <div className="actions"><button className="btn btn-primary" type="button" disabled={busy} onClick={receive}>استلام الكميات وإدخالها المخزن</button></div>}
      <h3 className="sub-title">الاستلامات</h3>
      <table className="plain-table">
        <thead><tr><th>رقم الاستلام</th><th>التاريخ</th><th>القيمة بسعر الأمر</th><th>فاتورة المورد</th><th></th></tr></thead>
        <tbody>
          {!d.receipts.length && <tr><td colSpan={5}>لا توجد استلامات على هذا الأمر بعد</td></tr>}
          {d.receipts.map((r) => (
            <tr key={r.id}>
              <td><bdi>{r.receiptNumber}</bdi></td><td>{day(r.receivedAt)}</td><td className="num">{money(r.value)}</td>
              <td>{r.invoiceNumber ? <bdi>{r.invoiceNumber}</bdi> : <span className="muted">لم تُسجل</span>}</td>
              <td className="row-actions">
                {!r.invoiceNumber && can('supplier_invoice:approve') && <button className="btn btn-sm btn-primary" type="button" disabled={busy} onClick={() => invoice(r)}>تسجيل فاتورة المورد</button>}
                <button className="btn btn-sm" type="button" onClick={() => print('printSlip', { title: 'إذن استلام بضاعة', big: r.receiptNumber, rows: [['أمر الشراء', d.orderNumber], ['المورد', d.supplierName], ['التاريخ', day(r.receivedAt)], ['القيمة بسعر الأمر', `${money(r.value)} ج.م`], ['فاتورة المورد', r.invoiceNumber || 'لم تُسجل']] })}>طباعة</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function Orders({ suppliers }: { suppliers: SupplierRef[] }) {
  const list = useLoad(() => api<Order[]>('/procurement/orders'));
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  return (
    <>
      {adding && <NewOrder suppliers={suppliers} onDone={(id) => { setAdding(false); setOpen(id); void list.reload(); }} />}
      <section className="panel">
        <div className="panel-title"><span>أوامر الشراء</span>
          <span className="actions">
            <button className="btn" type="button" onClick={() => void list.reload()}>تحديث</button>
            {can('procurement:order') && <button className="btn btn-primary" type="button" onClick={() => setAdding((a) => !a)}>{adding ? 'إغلاق النموذج' : 'أمر شراء جديد'}</button>}
          </span>
        </div>
        {list.error && <p className="message error" role="alert">{list.error.message}</p>}
        <div className="table-wrap">
          <table className="plain-table">
            <thead><tr><th>الرقم</th><th>المورد</th><th>الحالة</th><th>الإجمالي</th><th>التاريخ</th><th></th></tr></thead>
            <tbody>
              {!list.data && !list.error && <tr><td colSpan={6}>جارٍ التحميل…</td></tr>}
              {list.data && !list.data.length && <tr><td colSpan={6}>لا توجد أوامر شراء</td></tr>}
              {list.data?.map((x) => (
                <tr key={x.id} className={open === x.id ? 'selected' : ''}>
                  <td><bdi>{x.orderNumber}</bdi></td><td>{x.supplierName || '—'}</td><td><Status s={x.status} map={ORDER_ST} /></td>
                  <td className="num">{`${money(x.total)} ج.م`}</td><td>{day(x.createdAt)}</td>
                  <td><button className="btn btn-sm" type="button" aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)}>{open === x.id ? 'إخفاء' : 'فتح الأمر'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {open != null && <OrderDetail key={open} id={open} suppliers={suppliers} onChanged={() => void list.reload()} />}
    </>
  );
}

export function Payables({ suppliers }: { suppliers: SupplierRef[] }) {
  const { busy, run } = useAction();
  const [status, setStatus] = useState('');
  const payables = useLoad(() => api<{ items: Payable[]; total: number }>('/supplier-payables'));
  const reqs = useLoad(() => api<PayRequest[]>(`/supplier-payments${status ? `?status=${status}` : ''}`), status);
  const refresh = async () => { await Promise.all([payables.reload(), reqs.reload()]); };
  const me = user()?.id;

  const request = (p: Payable) => void run(async () => {
    const v = await ask({ title: `طلب دفع على ${p.number}`, saveLabel: 'إرسال الطلب للاعتماد', message: `المتبقي على المستند ${money(p.remaining)} ج.م، يُخصم منه ما في طلبات مفتوحة.`, fields: [
      { name: 'amount', label: 'المبلغ', type: 'number', step: '0.01', min: 0, required: true, value: money(p.remaining) },
      { name: 'paymentMethod', label: 'طريقة الصرف', type: 'select', value: 'transfer', options: Object.entries(PAY_METHOD) },
      { name: 'notes', label: 'ملاحظات', type: 'textarea', maxLength: 1000 }
    ] });
    if (!v) return;
    await api('/supplier-payments', { [p.kind === 'invoice' ? 'invoiceId' : 'pharmacyPurchaseId']: p.id, amount: v.amount, paymentMethod: v.paymentMethod, notes: v.notes || undefined });
    toast.success('أُرسل طلب الدفع، يعتمده مسؤول آخر');
    await refresh();
  });

  const standalone = () => void run(async () => {
    const active = suppliers.filter((s) => s.status === 'active');
    const v = await ask({ title: 'فاتورة مورد بدون استلام', saveLabel: 'تسجيل الفاتورة وترحيلها', message: 'تُسجل بحالة «بانتظار المطابقة» حتى تُربط باستلام. سجّل فاتورة البضاعة من أمر الشراء ليُطابقها النظام.', fields: [
      { name: 'supplierId', label: 'المورد', type: 'select', required: true, options: active.map((s) => [String(s.id), s.tradeName]) },
      { name: 'invoiceNumber', label: 'رقم فاتورة المورد', required: true, maxLength: 80 },
      { name: 'invoiceDate', label: 'تاريخ الفاتورة', type: 'date' },
      { name: 'dueDate', label: 'تاريخ الاستحقاق', type: 'date' },
      { name: 'subtotal', label: 'قيمة الفاتورة قبل الضريبة', type: 'number', step: '0.01', min: 0, required: true },
      { name: 'discount', label: 'الخصم', type: 'number', step: '0.01', min: 0, value: '0' },
      { name: 'vatAmount', label: 'ضريبة القيمة المضافة', type: 'number', step: '0.01', min: 0, value: '0' },
      { name: 'notes', label: 'ملاحظات', type: 'textarea', maxLength: 1000 }
    ] });
    if (!v) return;
    const inv = await api<{ invoiceNumber: string; total: number }>('/supplier-invoices', {
      supplierId: Number(v.supplierId), invoiceNumber: v.invoiceNumber, invoiceDate: v.invoiceDate || undefined, dueDate: v.dueDate || undefined,
      subtotal: v.subtotal, discount: v.discount || 0, vatAmount: v.vatAmount || 0, notes: v.notes || undefined
    });
    toast.success(`سُجلت الفاتورة ${inv.invoiceNumber} بإجمالي ${money(inv.total)} ج.م`);
    await refresh();
  });

  const approve = (r: PayRequest) => void run(async () => {
    if (!(await confirmDialog('اعتماد طلب الدفع', `اعتماد صرف ${money(r.amount)} ج.م إلى ${r.supplierName || 'المورد'}؟`, 'اعتماد'))) return;
    await api(`/supplier-payments/${r.id}/approve`, {});
    toast.success('تم اعتماد الطلب، جاهز للصرف');
    await refresh();
  });
  const reject = (r: PayRequest) => void run(async () => {
    const v = await ask({ title: 'رفض طلب الدفع', saveLabel: 'رفض', fields: [reasonField('سبب الرفض')] });
    if (!v) return;
    await api(`/supplier-payments/${r.id}/reject`, { reason: v.reason });
    toast.success('تم رفض الطلب');
    await refresh();
  });
  const pay = (r: PayRequest) => void run(async () => {
    const v = await ask({ title: `صرف ${money(r.amount)} ج.م`, saveLabel: 'صرف وترحيل القيد', message: r.paymentMethod === 'cash' ? 'يُصرف من الخزنة الرئيسية، ويُرفض إن لم يكفِ رصيدها.' : 'يُصرف من البنك، ويُرفض إن تجاوز حد السحب على المكشوف.', fields: [
      { name: 'reference', label: r.paymentMethod === 'cheque' ? 'رقم الشيك' : 'مرجع التحويل أو السند', maxLength: 120 }
    ] });
    if (!v) return;
    const out = await api<{ amount: number; documentRemaining: number }>(`/supplier-payments/${r.id}/pay`, { reference: v.reference || undefined }, { idempotencyKey: newKey() });
    toast.success(`تم الصرف، المتبقي على المستند ${money(out.documentRemaining)} ج.م`, { duration: 7000 });
    printVoucher({ ...r, status: 'paid', reference: v.reference });
    await refresh();
  });
  const printVoucher = (r: PayRequest) => print('printSlip', {
    title: 'سند صرف لمورد', big: `${money(r.amount)} ج.م`,
    rows: [['المورد', r.supplierName || null], ['المستند', r.invoiceNumber || r.purchaseNumber || null], ['طريقة الصرف', PAY_METHOD[r.paymentMethod] || r.paymentMethod], ['المرجع', r.reference || null], ['الحالة', REQ_ST[r.status] || r.status]].filter(([, x]) => x)
  });

  return (
    <>
      <section className="panel">
        <div className="panel-title"><span>المستحق للموردين</span>
          <span className="actions">
            {payables.data && <span className="num">{`الإجمالي ${money(payables.data.total)} ج.م`}</span>}
            {can('supplier_invoice:approve') && <button className="btn" type="button" disabled={busy} onClick={standalone}>فاتورة مورد بدون استلام</button>}
          </span>
        </div>
        {payables.error && <p className="message error" role="alert">{payables.error.message}</p>}
        <div className="table-wrap">
          <table className="plain-table">
            <thead><tr><th>المستند</th><th>المورد</th><th>التاريخ</th><th>الاستحقاق</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th><th></th></tr></thead>
            <tbody>
              {!payables.data && !payables.error && <tr><td colSpan={8}>جارٍ التحميل…</td></tr>}
              {payables.data && !payables.data.items.length && <tr><td colSpan={8}>لا مستحقات مفتوحة للموردين</td></tr>}
              {payables.data?.items.map((p) => (
                <tr key={p.kind + p.id}>
                  <td><bdi>{p.number}</bdi> <span className="muted">{p.kind === 'invoice' ? 'فاتورة مورد' : 'مشتريات صيدلية'}</span></td>
                  <td>{p.supplier || '—'}</td><td>{day(p.date)}</td><td>{day(p.dueDate)}</td>
                  <td className="num">{money(p.total)}</td><td className="num">{money(p.paid)}</td><td className="num neg">{money(p.remaining)}</td>
                  <td>{can('supplier_payment:request') && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => request(p)}>طلب دفع</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel">
        <div className="panel-title"><span>طلبات الدفع للموردين</span>
          <div className="field inline"><label htmlFor="req-st">الحالة</label>
            <select id="req-st" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">كل الحالات</option>{Object.entries(REQ_ST).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        </div>
        {reqs.error && <p className="message error" role="alert">{reqs.error.message}</p>}
        <div className="table-wrap">
          <table className="plain-table">
            <thead><tr><th>المورد</th><th>المستند</th><th>المبلغ</th><th>الطريقة</th><th>الحالة</th><th>التاريخ</th><th></th></tr></thead>
            <tbody>
              {!reqs.data && !reqs.error && <tr><td colSpan={7}>جارٍ التحميل…</td></tr>}
              {reqs.data && !reqs.data.length && <tr><td colSpan={7}>لا توجد طلبات دفع</td></tr>}
              {reqs.data?.map((r) => (
                <tr key={r.id}>
                  <td>{r.supplierName || '—'}</td><td><bdi>{r.invoiceNumber || r.purchaseNumber || '—'}</bdi></td>
                  <td className="num">{money(r.amount)}</td><td>{PAY_METHOD[r.paymentMethod] || r.paymentMethod}</td>
                  <td><Status s={r.status} map={REQ_ST} />{r.rejectionReason && <div className="muted">{r.rejectionReason}</div>}</td>
                  <td>{day(r.paidAt || r.createdAt)}</td>
                  <td className="row-actions">
                    {r.status === 'requested' && can('supplier_payment:approve') && r.requestedBy !== me && <button className="btn btn-sm btn-primary" type="button" disabled={busy} onClick={() => approve(r)}>اعتماد</button>}
                    {r.status === 'approved' && can('supplier_payment:approve') && <button className="btn btn-sm btn-primary" type="button" disabled={busy} onClick={() => pay(r)}>صرف</button>}
                    {['requested', 'approved'].includes(r.status) && can('supplier_payment:approve') && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => reject(r)}>رفض</button>}
                    <button className="btn btn-sm" type="button" onClick={() => printVoucher(r)}>طباعة</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
