import { useEffect, useRef, useState } from 'react';
import { can, amountField, api, ask, confirmDialog, formDialog, newKey, print, reasonField, toast, user, type ApiError } from '../../lib/legacy';
import { useAction, useListNav, useLive, useLoad } from '../../lib/hooks';
import { Segmented } from '../../components/Segmented';
import { PatientPicker, type PatientHit } from '../../components/PatientPicker';
import { ExportButtons } from '../../components/ExportButtons';
import { dateTime } from '../../lib/format';

type TreasuryApi = { printShiftReport(id: number): Promise<void>; readAttachment(f?: File): Promise<unknown>; openAttachment(id: number): Promise<void> };
const treasury = () => (window as unknown as { Treasury: TreasuryApi }).Treasury;
type Shift = {
  id: number; drawer?: string; expectedBalance: number; drawerMax?: number; handoverExpectedBalance?: number; openingBalance?: number; handoverFromShiftId?: number; openingVariance?: number; handoverFromUserName?: string;
  cashBalance?: number; branchCashBalance?: number; openedAt: string; collected?: { cash: number; card: number; transfer: number; total: number; refunds: number; paymentsCount: number };
  otherIncome?: { total: number; count: number }; patientAdvances?: { received: number; refunded: number; net: number; count: number }; expenses?: { approved: number; pendingCount: number; pendingTotal: number };
};
type OpenShift = { id: number; drawer: string; userName: string; expectedBalance: number };
type Handover = { id: number; mine: boolean; userName: string; expectedBalance?: number; declaredBalance?: number };
type InvRow = { id: number; invoiceNumber: string; patientId: number; patientName?: string; patientMrn?: string; status: string; total: number; remaining?: number; sentAt?: string; createdAt: string };
type Payment = { receiptNumber: string; bookReceiptNumber?: string };
type Invoice = InvRow & {
  version?: number; createdBy?: number; subtotal?: number; discount?: number; discountPercent?: number; vatTotal?: number; paidAmount: number; companyShare?: number; hospitalShare?: number; patientShare?: number;
  returnReason?: string; voidReason?: string; cancelRequest?: { status: string; reason?: string }; payments?: Payment[];
  items?: Array<{ description: string; quantity: number; amount: number; priceSource?: string; priceDoctorName?: string; priceNote?: string; doctorName?: string | null; doctorSpecialty?: string | null }>;
  doctorName?: string | null; specialty?: string | null;
};
type PayResult = { payment: Payment; invoice: Partial<Invoice> & { status: string }; routing?: { clinicQueued?: boolean; orders?: Array<{ orderType: string }> } };
type Advance = { id: number; receiptNumber: string; kind: 'deposit' | 'refund' | 'applied' | 'returned'; method: string; amount: number; bookReceiptNumber?: string | null; reason?: string | null; invoiceNumber?: string | null; createdAt: string; createdBy?: string | null; approvedBy?: string | null };
type Advances = { patientId: number; balance: number; movements: Advance[] };
type CancelReq = { id: number; invoiceId: number; invoiceNumber: string; patientName?: string; total: number; paidAmount: number; reason: string; requestedByName?: string; kind?: 'cancel' | 'refund'; amount?: number | null; itemDescription?: string | null };

const money = (v: unknown) => Number(v || 0).toFixed(2);
const METHOD: Record<string, string> = { cash: 'نقدي', card: 'بطاقة', transfer: 'تحويل' };
const STATUS: Record<string, string> = { sent: 'بانتظار الاعتماد', approved: 'معتمدة', partial: 'مدفوعة جزئياً', paid: 'مسددة', returned: 'مرتجعة للاستقبال', voided: 'ملغاة', draft: 'مسودة' };
const FILTERS: Array<[string, string]> = [['sent,approved,partial', 'المعلقين للدفع'], ['sent', 'بانتظار الاعتماد'], ['approved,partial', 'معتمدة — تحصيل'], ['paid', 'مسددة'], ['returned', 'مرتجعة للاستقبال'], ['voided', 'ملغاة'], ['', 'الكل']];
const EXP_ST: Record<string, [string, string]> = { pending: ['بانتظار المحاسب', 'status-sent'], approved: ['معتمد ومصروف', 'status-paid'], rejected: ['مرفوض', 'status-returned'], cancelled: ['ملغي', 'status-voided'] };
const AMOUNT_RE = /^\d+(\.\d{1,2})?$/;
const ADV_KIND: Record<string, string> = { deposit: 'دفعة مقدمة', refund: 'رد للمريض', applied: 'سداد فاتورة', returned: 'استرداد فاتورة إلى الدفعة' };
const SUPERVISOR_FIELDS = [{ name: 'username', label: 'اسم مستخدم المشرف', required: true, maxLength: 50 }, { name: 'password', label: 'كلمة مرور المشرف', type: 'password', required: true, maxLength: 200 }, { name: 'code', label: 'رمز التحقق بخطوتين (لو مفعّل عند المشرف)', maxLength: 20 }];

/** Retries `send` with a supervisor's credentials when the server answers that the action needs one. */
async function withSupervisor<T>(title: string, saveLabel: string, send: (approval: Record<string, string>) => Promise<T>): Promise<T | null> {
  try { return await send({}); } catch (e) {
    const err = e as ApiError;
    if (!(err.status === 403 && err.details?.requiresApproval)) throw e;
    const sup = await ask({ title, saveLabel, message: err.message, fields: SUPERVISOR_FIELDS });
    if (!sup) return null;
    return send({ approvalUsername: sup.username, approvalPassword: sup.password, ...(sup.code ? { approvalCode: sup.code } : {}) });
  }
}
function printAdvance(patient: { fullName?: string; mrn?: string }, r: Advance & { balance: number }) {
  print('printSlip', {
    title: r.kind === 'refund' ? 'إيصال رد دفعة مقدمة' : 'إيصال دفعة مقدمة', big: r.receiptNumber,
    rows: [['المريض', patient.fullName], ['رقم الملف', patient.mrn], ['المبلغ', `${money(r.amount)} ج.م`], ['طريقة الدفع', METHOD[r.method] || r.method],
      ['السند الدفتري', r.bookReceiptNumber || null], ['السبب', r.reason || null], ['رصيد الدفعات المقدمة بعد العملية', `${money(r.balance)} ج.م`], ['المحصّل', user()?.fullName || null]].filter(([, v]) => v),
    note: 'الدفعة المقدمة تُخصم من فواتير المريض القادمة أو تُرد له بإيصال'
  });
}

function useInterval(fn: () => void, ms: number) {
  const ref = useRef(fn);
  useEffect(() => { ref.current = fn; });
  useEffect(() => { const id = setInterval(() => { if (!document.hidden) ref.current(); }, ms); return () => clearInterval(id); }, [ms]);
}
const Stat = ({ label, value, main }: { label: string; value: unknown; main?: boolean }) => <div className={`stat${main ? ' main' : ''}`}><span>{label}</span><strong>{money(value)}</strong></div>;
const KV = ({ k, v, cls }: { k: string; v: string; cls?: string }) => <div className={`kv${cls ? ` ${cls}` : ''}`}><span className="muted">{k}</span><span>{v}</span></div>;

/**
 * Handover, receipt, opening and closing all confirm one number: the treasury balance the system holds
 * (every earlier shift included). OK confirms it as is; a different amount is a shortage or surplus and needs a reason.
 * Handing the treasury to another employee (exact) accepts the matching amount only: a shortage or surplus is refused.
 */
function confirmBalance({ title, balance, note, saveLabel, exact, onSave }: { title: string; balance: number; note?: string; saveLabel: string; exact?: boolean; onSave(amount: string, reason?: string): Promise<void> }) {
  return formDialog({
    title, saveLabel,
    message: exact
      ? `رصيد الخزنة على السيستم: ${money(balance)} ج.م (يشمل كل الورديات السابقة).${note ? ` ${note}` : ''} التسليم والاستلام بالمبلغ المطابق فقط؛ لو فيه عجز أو زيادة يُرفض التسليم، راجعوا المبلغ أو يقفلها المشرف.`
      : `رصيد الخزنة على السيستم: ${money(balance)} ج.م (يشمل كل الورديات السابقة).${note ? ` ${note}` : ''} اضغط ${saveLabel} لو المبلغ مطابق، ولو فيه عجز أو زيادة اكتب المبلغ الفعلي والسبب.`,
    fields: exact
      ? [amountField('المبلغ الفعلي (ج.م)', money(balance))]
      : [amountField('المبلغ الفعلي (ج.م)', money(balance)), { name: 'reason', label: 'سبب العجز أو الزيادة', type: 'textarea', maxLength: 500 }],
    onSave: async ({ amount, reason }) => {
      if (!AMOUNT_RE.test(String(amount || ''))) throw new Error('اكتب المبلغ بالجنيه (حتى قرشين)');
      const diff = Math.round((Number(amount) - Number(balance)) * 100) / 100;
      if (diff && exact) throw new Error(`مرفوض: يوجد ${diff < 0 ? 'عجز' : 'زيادة'} ${money(Math.abs(diff))} ج.م عن رصيد السيستم. لا يتم التسليم إلا والمبلغ مطابق`);
      if (diff && !String(reason || '').trim()) throw new Error(`${diff < 0 ? 'عجز' : 'زيادة'} ${money(Math.abs(diff))} ج.م، اكتب السبب`);
      await onSave(money(amount), diff ? String(reason).trim() : undefined);
    }
  });
}
function closeShift(id: number, balance: number, title: string, done: (variance: number) => Promise<void>) {
  return confirmBalance({ title, balance, saveLabel: 'إقفال الوردية', onSave: async (amount, varianceReason) => {
    const closed = await api<{ variance: number }>(`/shifts/${id}/close`, { closingBalance: amount, varianceReason }, { idempotencyKey: newKey() });
    treasury().printShiftReport(id).catch((e: Error) => toast.error(e.message));
    await done(closed.variance);
  } });
}

function ShiftPanel({ data, canShift, canClose, reload }: { canShift: boolean; data: { shift: Shift | null; cashBalance: number; drawerBalance?: number; drawerHolder?: string | null; handovers: Handover[]; open: OpenShift[] }; canClose: boolean; reload(): Promise<void> }) {
  const { shift, cashBalance, drawerBalance, drawerHolder, handovers, open } = data;
  const [more, setMore] = useState(false);
  const others = open.filter((s) => !shift || s.id !== shift.id);
  const over = shift && Number(shift.drawerMax) > 0 && Number(shift.expectedBalance) > Number(shift.drawerMax);
  const ok = (m: string) => { toast.success(m, { duration: 7000 }); return reload(); };
  const otherShifts = others.length > 0 && (
    <div className="other-shifts">
      <div className="muted">ورديات مفتوحة أخرى</div>
      {others.map((s) => (
        <div className="kv" key={s.id}><span>{`${s.drawer === 'pharmacy' ? 'درج الصيدلية' : 'الخزنة'} · ${s.userName} · ${money(s.expectedBalance)} ج.م`}</span>
          <button className="btn btn-sm" type="button" onClick={() => closeShift(s.id, s.expectedBalance, `إقفال وردية ${s.userName}`, (v) => ok(`تم إقفال وردية ${s.userName}. الفرق: ${money(v)} ج.م`))}>إقفال</button></div>
      ))}
    </div>
  );
  if (!canShift) {
    return <section className="panel">{otherShifts || <p className="muted">لا توجد ورديات مفتوحة</p>}</section>;
  }
  if (!shift) {
    const openNew = () => confirmBalance({ title: 'استلام الخزنة وفتح وردية', balance: Number(drawerBalance ?? 0), saveLabel: 'استلام وفتح الوردية', onSave: async (amount, varianceReason) => {
      const o = await api<{ openingVariance?: number; handoverFromUserName?: string }>('/shifts/open', { countedBalance: amount, varianceReason }, { idempotencyKey: newKey() });
      const v = Number(o.openingVariance || 0);
      await ok(v < 0 ? `تم فتح الوردية. عجز ${money(-v)} ج.م على عهدة ${o.handoverFromUserName || 'مسؤول الوردية السابقة'}` : v > 0 ? `تم فتح الوردية. زيادة ${money(v)} ج.م` : 'تم فتح الوردية واستلام الخزنة كاملة');
    } });
    const take = (h: Handover) => confirmBalance({
      title: `استلام الخزنة من ${h.userName}`, balance: Number(h.expectedBalance ?? 0), saveLabel: 'استلام وفتح ورديتي', exact: true,
      onSave: async (amount) => {
        await api(`/shifts/${h.id}/receive`, { countedBalance: amount }, { idempotencyKey: newKey() });
        await ok('تم الاستلام وفتح ورديتك. الرصيد مطابق');
      }
    });
    return (
      <section className="panel">
        <div className="shift-stats">
          <Stat label="رصيد الخزنة على السيستم (ج.م)" value={drawerBalance ?? cashBalance} main />
          <div className="shift-actions">
            {drawerHolder
              ? <span className="muted" role="status">{`الخزنة مفتوحة باسم ${drawerHolder}. استلمها منه عندما يسلّم ورديته.`}</span>
              : <button className="btn btn-primary" type="button" disabled={handovers.length > 0} onClick={() => void openNew()}>استلام الخزنة وفتح وردية</button>}
            {handovers.map((h) => (h.mine ? <span className="muted" key={h.id}>ورديتك في انتظار الاستلام</span> : <button key={h.id} className="btn btn-primary" type="button" onClick={() => void take(h)}>{`استلام وردية ${h.userName}`}</button>))}
          </div>
        </div>
        {otherShifts}
      </section>
    );
  }
  const c = shift.collected;
  const ov = Number(shift.openingVariance);
  const handover = () => confirmBalance({ title: 'تسليم الخزنة (يتوقف التحصيل بعدها)', balance: Number(shift.expectedBalance), saveLabel: 'تسليم الخزنة', exact: true, onSave: async (amount) => {
    await api('/shifts/handover', { countedBalance: amount }, { idempotencyKey: newKey() });
    await ok('تم التسليم. في انتظار استلام الكاشير التالي');
  } });
  return (
    <section className="panel">
      <div className="shift-stats">
        <Stat label="رصيد الخزنة على السيستم (ج.م)" value={shift.expectedBalance} main />
        <Stat label="نقدي" value={c?.cash} /><Stat label="بطاقة" value={c?.card} /><Stat label="تحويل" value={c?.transfer} />
        <Stat label={`إجمالي المحصل (${c?.paymentsCount || 0} عملية)`} value={c?.total} />
        <div className="shift-actions">
          <button className="btn" type="button" disabled={!canClose} title={canClose ? undefined : 'يقفل الوردية مشرف الخزينة (فصل مهام)'} onClick={() => void closeShift(shift.id, Number(shift.expectedBalance), 'إقفال الوردية', (v) => ok(`تم إقفال الوردية. الفرق: ${money(v)} ج.م`))}>إقفال الوردية</button>
          <button className="btn btn-primary" type="button" onClick={() => void handover()}>تسليم الخزنة</button>
        </div>
      </div>
      {over && <p className="drawer-warning" role="status">{`نقدية الدرج ${money(shift.expectedBalance)} ج.م تجاوزت الحد ${money(shift.drawerMax)} ج.م. سجّل توريداً.`}</p>}
      <details open={more} onToggle={(e) => setMore(e.currentTarget.open)}>
        <summary>تفاصيل الوردية</summary>
        <div className="shift-more">
          <KV k="رصيد التسليم المتوقع" v={`${money(shift.handoverExpectedBalance)} ج.م`} />
          <KV k="المبلغ المستلم والمعدود" v={`${money(shift.openingBalance)} ج.م`} />
          {shift.handoverFromShiftId && <KV k={ov < 0 ? 'عجز التسليم على عهدة' : 'زيادة التسليم من الوردية السابقة'} v={`${money(Math.abs(ov))} ج.م${shift.handoverFromUserName ? ` · ${shift.handoverFromUserName}` : ''}`} cls={ov ? 'strong' : undefined} />}
          <KV k="الرصيد الحالي في الخزنة — كل العمليات النقدية" v={`${money(shift.cashBalance ?? shift.branchCashBalance ?? cashBalance ?? shift.expectedBalance)} ج.م`} />
          <KV k="استردادات" v={`${money(c?.refunds)} ج.م`} />
          <KV k="إيرادات أخرى" v={`${money(shift.otherIncome?.total)} ج.م · ${shift.otherIncome?.count || 0} إيصال`} />
          {!!Number(shift.patientAdvances?.count) && <KV k="دفعات مقدمة نقدية (صافي)" v={`${money(shift.patientAdvances!.net)} ج.م · استلام ${money(shift.patientAdvances!.received)} · رد ${money(shift.patientAdvances!.refunded)}`} />}
          <KV k="مصروفات معتمدة" v={`${money(shift.expenses?.approved)} ج.م`} />
          {!!Number(shift.expenses?.pendingCount) && <KV k="طلبات صرف معلقة" v={`${shift.expenses!.pendingCount} · ${money(shift.expenses!.pendingTotal)} ج.م`} />}
          <KV k="بدأت" v={new Date(shift.openedAt).toLocaleString('ar-EG-u-nu-latn')} />
          {otherShifts}
          {!canClose && <div className="muted">الإقفال يتم بواسطة مشرف الخزينة حسب فصل المهام.</div>}
        </div>
      </details>
    </section>
  );
}

function CancelRequests({ list, onDone }: { list: CancelReq[]; onDone(invoiceId: number): Promise<void> }) {
  const { busy, run } = useAction();
  const [form, setForm] = useState<Record<number, { method: string; returned: boolean }>>({});
  if (!list.length) return null;
  return (
    <section className="panel">
      <div className="panel-title"><span>طلبات إلغاء واسترداد من الاستقبال <span className="status-badge status-returned">{list.length}</span></span>
        <ExportButtons title="طلبات إلغاء واسترداد من الاستقبال" rows={list} columns={[
          { label: 'الفاتورة', value: (r) => r.invoiceNumber }, { label: 'المريض', value: (r) => r.patientName },
          { label: 'الطلب', value: (r) => (r.kind === 'refund' ? (r.itemDescription ? `استرداد خدمة: ${r.itemDescription}` : 'استرداد مبلغ') : 'إلغاء الفاتورة') }, { label: 'مبلغ الاسترداد', type: 'money', value: (r) => r.amount ?? '' },
          { label: 'السبب', value: (r) => r.reason }, { label: 'طلب بواسطة', value: (r) => r.requestedByName },
          { label: 'الإجمالي', type: 'money', total: true, value: (r) => r.total }, { label: 'المدفوع', type: 'money', total: true, value: (r) => r.paidAmount }
        ]} /></div>
      <p className="muted">لا إلغاء ولا استرداد إلا بطلب من الاستقبال واعتمادك. لو لم تعتمد أو رفضت، تبقى الفاتورة كما هي.</p>
      {list.map((r) => {
        const isRefund = r.kind === 'refund';
        const paid = isRefund || Number(r.paidAmount) > 0;
        const f = form[r.id] || { method: 'cash', returned: false };
        const approve = () => void run(async () => {
          if (paid && !isRefund && !f.returned) throw new Error('استلم الإيصال الأصلي من المريض ثم أكد ذلك');
          if (!(await confirmDialog(isRefund ? 'استرداد مبلغ' : 'إلغاء الفاتورة',
            isRefund ? `تأكيد رد ${money(r.amount)} من الفاتورة ${r.invoiceNumber}؟` : `تأكيد إلغاء الفاتورة ${r.invoiceNumber}؟`,
            isRefund ? 'تأكيد الاسترداد' : 'تأكيد الإلغاء'))) return;
          type Decided = { refund?: { amount: number; receiptNumber: string } };
          const body = isRefund ? { refundMethod: f.method } : paid ? { refundMethod: f.method, originalReceiptReturned: true } : {};
          let out: Decided;
          try { out = await api<Decided>(`/invoices/cancel-requests/${r.id}/approve`, body, { idempotencyKey: newKey() }); } catch (e) {
            // A refund from the drawer needs a supervisor's approval when the cashier cannot refund.
            const err = e as ApiError;
            if (!(err.status === 403 && err.details?.requiresApproval)) throw e;
            const sup = await ask({ title: 'موافقة مشرف على رد المبلغ', saveLabel: isRefund ? 'اعتماد الاسترداد' : 'اعتماد وإلغاء الفاتورة', message: err.message, fields: SUPERVISOR_FIELDS });
            if (!sup) return;
            out = await api<Decided>(`/invoices/cancel-requests/${r.id}/approve`, { ...body, approvalUsername: sup.username, approvalPassword: sup.password, ...(sup.code ? { approvalCode: sup.code } : {}) }, { idempotencyKey: newKey() });
          }
          toast.success(isRefund && out.refund ? `تم رد ${money(out.refund.amount)} من ${r.invoiceNumber} — إيصال رد ${out.refund.receiptNumber}`
            : out.refund ? `تم إلغاء ${r.invoiceNumber} ورد ${money(out.refund.amount)} — إيصال رد ${out.refund.receiptNumber}` : `تم إلغاء الفاتورة ${r.invoiceNumber}`, { duration: 7000 });
          await onDone(r.invoiceId);
        });
        const reject = () => void run(async () => {
          const v = await ask({ title: isRefund ? 'رفض طلب الاسترداد' : 'رفض طلب الإلغاء', saveLabel: 'رفض', fields: [reasonField('سبب الرفض (يظهر للاستقبال)')] });
          if (!v) return;
          await api(`/invoices/cancel-requests/${r.id}/reject`, { note: v.reason }, { idempotencyKey: newKey() });
          toast.success(isRefund ? 'تم رفض طلب الاسترداد، الفاتورة كما هي' : 'تم رفض طلب الإلغاء، الفاتورة كما هي');
          await onDone(r.invoiceId);
        });
        return (
          <div className="invoice-row cancel-row" key={r.id}>
            <div><div className="strong"><bdi>{r.invoiceNumber}</bdi> · {r.patientName || ''}</div>
              <div className="muted"><span>{isRefund ? `استرداد ${money(r.amount)} ج.م${r.itemDescription ? ` (خدمة: ${r.itemDescription})` : ''} من ${money(r.paidAmount)} مدفوع` : `إلغاء · ${money(r.total)} ج.م`}</span>{` — السبب: ${r.reason}${r.requestedByName ? ` — طلبه ${r.requestedByName}` : ''}`}</div></div>
            <div className="actions">
              {paid && <>
                <select aria-label="طريقة رد المبلغ" data-no-search value={f.method} onChange={(e) => setForm({ ...form, [r.id]: { ...f, method: e.target.value } })}><option value="cash">رد نقدي</option><option value="card">رد على البطاقة</option><option value="transfer">رد بتحويل</option></select>
                {!isRefund && <label className="check"><input type="checkbox" checked={f.returned} onChange={(e) => setForm({ ...form, [r.id]: { ...f, returned: e.target.checked } })} /> استلمت الإيصال الأصلي</label>}
              </>}
              <button className="btn btn-primary" type="button" disabled={busy} onClick={approve}>{isRefund ? `تأكيد رد ${money(r.amount)}` : paid ? `تأكيد الإلغاء ورد ${money(r.paidAmount)}` : 'تأكيد الإلغاء'}</button>
              <button className="btn" type="button" disabled={busy} onClick={reject}>رفض</button>
            </div>
          </div>
        );
      })}
    </section>
  );
}

function Detail({ id, hasShift, onChanged, onClose }: { id: number; hasShift: boolean; onChanged(): Promise<void>; onClose(): void }) {
  const inv = useLoad(() => api<Invoice>(`/invoices/${id}`), String(id));
  const adv = useLoad(() => (inv.data?.patientId ? api<Advances>(`/patients/${inv.data.patientId}/deposits`).catch(() => null) : Promise.resolve(null)), String(inv.data?.patientId ?? ''));
  const ext = useLoad(() => api<Array<{ itemId: number; description: string; needsProvider: boolean; options: Array<{ providerId: number; name: string; cost: number }> }>>(`/external-costs/invoices/${id}`).catch(() => []), String(id));
  const { busy, run } = useAction();
  const [method, setMethod] = useState('cash');
  const [amount, setAmount] = useState<string | null>(null);
  const [book, setBook] = useState('');
  const [received, setReceived] = useState('');
  const [amount2, setAmount2] = useState('');
  const [method2, setMethod2] = useState('card');
  const bookRef = useRef<HTMLInputElement>(null);
  const d = inv.data;
  const remaining = Number(d?.remaining ?? d?.total ?? 0);
  const amt = amount ?? money(remaining);
  const me = user()?.id;
  const canPay = can('invoice:pay') && can('shift:open');
  const own = me != null && d?.createdBy === me;
  const awaiting = d?.status === 'sent';
  const collectable = d ? ['approved', 'partial'].includes(d.status) : false;
  // Contract or exemption covers everything: nothing to collect, so no amount or book receipt
  const nothingDue = !!d && (awaiting || collectable) && !(Math.round(remaining * 100) > 0);
  const lastPayment = d?.payments?.length ? d.payments[d.payments.length - 1] : null;
  useEffect(() => { if ((awaiting || collectable) && !nothingDue) bookRef.current?.focus(); }, [awaiting, collectable, nothingDue]);
  const after = async () => { setAmount(null); setBook(''); setReceived(''); setAmount2(''); await Promise.all([inv.reload(), adv.reload(), onChanged()]); };
  const advBalance = Number(adv.data?.balance || 0);

  const validate = () => {
    if (!hasShift) throw new Error('افتح وردية أولاً قبل استلام أي مبلغ');
    const a = amt.trim();
    if (!AMOUNT_RE.test(a) || !/[1-9]/.test(a)) throw new Error('أدخل مبلغاً صحيحاً');
    const b = book.trim();
    if (!b) { bookRef.current?.focus(); throw new Error('أدخل رقم سند القبض الدفتري لتأكيد السداد'); }
    let part: { amount: string; method: string } | null = null;
    if (amount2.trim() && Number(amount2) !== 0) {
      if (!AMOUNT_RE.test(amount2.trim())) throw new Error('مبلغ الطريقة الثانية غير صحيح');
      if (method2 === method) throw new Error('اختر طريقة دفع مختلفة للجزء الثاني');
      if (Math.round((Number(a) + Number(amount2)) * 100) > Math.round(remaining * 100)) throw new Error('مجموع الجزأين أكبر من المتبقي');
      part = { amount: amount2.trim(), method: method2 };
    }
    return { a, b, part };
  };
  const extra = (r: PayResult) => `${r.routing?.clinicQueued ? ' · أُضيف لطابور العيادة' : ''}${r.routing?.orders?.length ? ` · طلبات: ${r.routing.orders.map((o) => o.orderType).join(', ')}` : ''}${r.payment.bookReceiptNumber ? ` · دفتري ${r.payment.bookReceiptNumber}` : ''}`;
  const collect = async (a: string, b: string, part: { amount: string; method: string } | null, label: string) => {
    const results: PayResult[] = [];
    const first = await api<PayResult>(`/invoices/${id}/pay`, { amount: a, method, bookReceiptNumber: b }, { idempotencyKey: newKey() });
    toast.success(`${label} — إيصال ${first.payment.receiptNumber}${extra(first)}`, { duration: 7000 });
    results.push(first);
    if (part) {
      try {
        const second = await api<PayResult>(`/invoices/${id}/pay`, { ...part, bookReceiptNumber: b }, { idempotencyKey: newKey() });
        toast.success(`تم تحصيل الجزء الثاني — إيصال ${second.payment.receiptNumber}`, { duration: 7000 });
        results.push(second);
      } catch (e) { toast.error(`الجزء الأول اتسجل، والثاني لم يتسجل: ${(e as Error).message}. راجع المتبقي قبل التحصيل.`); }
    }
    try {
      if (results[results.length - 1].invoice.status === 'paid') print('printWaitingReceipt', await api(`/invoices/${id}/waiting-receipt`));
      else for (const r of results) print('printPaymentReceipt', { ...d, ...r.invoice }, r.payment);
    } catch (e) { toast.error(`تعذرت طباعة الإيصال: ${(e as Error).message}`); }
  };
  const pay = () => void run(async () => { const { a, b, part } = validate(); await collect(a, b, part, 'تم السداد'); await after(); });
  const approvePay = () => void run(async () => {
    const { a, b, part } = validate();
    await api(`/invoices/${id}/approve`, {}, { idempotencyKey: newKey(), ifMatch: d!.version });
    try { await collect(a, b, part, 'تم الاعتماد والتحصيل'); } catch (e) { toast.error(`تم الاعتماد لكن التحصيل لم يتم: ${(e as Error).message}`); }
    await after();
  });
  const payFromAdvance = () => void run(async () => {
    if (!hasShift) throw new Error('افتح وردية أولاً قبل استلام أي مبلغ');
    const a = money(Math.min(advBalance, remaining));
    if (!(await confirmDialog('سداد من الدفعة المقدمة', `خصم ${a} ج.م من رصيد الدفعات المقدمة للمريض لسداد هذه الفاتورة؟`, 'سداد'))) return;
    if (awaiting) await api(`/invoices/${id}/approve`, {}, { idempotencyKey: newKey(), ifMatch: d!.version });
    const r = await api<PayResult>(`/invoices/${id}/pay`, { amount: a, method: 'deposit' }, { idempotencyKey: newKey() });
    toast.success(`تم السداد من الدفعة المقدمة — إيصال ${r.payment.receiptNumber}${extra(r)}`, { duration: 7000 });
    try {
      if (r.invoice.status === 'paid') print('printWaitingReceipt', await api(`/invoices/${id}/waiting-receipt`));
      else print('printPaymentReceipt', { ...d, ...r.invoice }, r.payment);
    } catch (e) { toast.error(`تعذرت طباعة الإيصال: ${(e as Error).message}`); }
    await after();
  });
  const printWaiting = async () => {
    try { print('printWaitingReceipt', await api(`/invoices/${id}/waiting-receipt`)); } catch (e) { toast.error(`تعذرت طباعة الإيصال: ${(e as Error).message}`); }
  };
  const routed = (r?: PayResult['routing']) => `${r?.clinicQueued ? ' · أُضيف لطابور العيادة' : ''}${r?.orders?.length ? ` · طلبات: ${r.orders.map((o) => o.orderType).join(', ')}` : ''}`;
  const approveFree = () => void run(async () => {
    const out = await api<{ status: string; routing?: PayResult['routing'] }>(`/invoices/${id}/approve`, {}, { idempotencyKey: newKey(), ifMatch: d!.version });
    toast.success(`تم اعتماد الفاتورة بدون تحصيل${routed(out.routing)}`, { duration: 7000 });
    if (out.status === 'paid') await printWaiting();
    await after();
  });
  const settleFree = () => void run(async () => {
    const out = await api<{ status: string; routing?: PayResult['routing'] }>(`/invoices/${id}/settle`, {}, { idempotencyKey: newKey() });
    toast.success(`تم اعتماد الفاتورة بدون تحصيل${routed(out.routing)}`, { duration: 7000 });
    await printWaiting();
    await after();
  });
  const primary = nothingDue ? (awaiting ? (own ? null : approveFree) : settleFree) : awaiting ? (own ? null : approvePay) : collectable ? pay : null;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && e.ctrlKey && primary) { e.preventDefault(); primary(); }
      else if (e.key === 'Escape' && !document.querySelector('dialog[open]') && !['input', 'select', 'textarea'].includes((e.target as HTMLElement).tagName.toLowerCase())) onClose();
    };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, [primary, onClose]);
  const withReason = (title: string, label: string, path: string, done: string) => void run(async () => {
    const v = await ask({ title, saveLabel: title === 'إرجاع الفاتورة للاستقبال' ? 'إرجاع' : 'إلغاء الفاتورة', fields: [reasonField(label)] });
    if (!v) return;
    await api(`/invoices/${id}/${path}`, { reason: v.reason }, { idempotencyKey: newKey(), ifMatch: d!.version });
    toast.success(done); await after();
  });
  const quick = (q: string) => setAmount(money(q === 'full' ? remaining : q === 'half' ? remaining / 2 : Math.min(Number(q), remaining)));
  const diff = Math.round((Number(received) - Number(amt)) * 100) / 100;

  if (!d) return <section className="panel"><p className="muted">…</p></section>;
  return (
    <section className="panel" aria-labelledby="inv-title">
      <div className="panel-title"><span id="inv-title">الفاتورة <bdi className="muted">{d.invoiceNumber}</bdi></span><span className={`status-badge status-${d.status}`}>{STATUS[d.status] || d.status}</span></div>
      <div className="invoice-body">
        <div>
          <h2 className="patient-name" translate="no">{d.patientName || ''}</h2><bdi className="muted">{d.patientMrn || ''}</bdi>
          {d.doctorName && <div className="muted inv-doctor">الطبيب <bdi translate="no">{d.doctorName}</bdi>{d.specialty ? <> · {d.specialty}</> : null}</div>}
          <div className="lines">
            {d.items?.map((i, k) => (
              <div className="line-item" key={k}>
                <div><bdi>{i.description}</bdi>{Number(i.quantity) > 1 && <bdi>{` ×${i.quantity}`}</bdi>}{i.doctorName && i.doctorName !== d.doctorName && <div className="muted"><bdi translate="no">{i.doctorName}</bdi>{i.doctorSpecialty ? ` · ${i.doctorSpecialty}` : ''}</div>}{i.priceSource === 'doctor' && <div className="muted">{`سعر حدده د. ${i.priceDoctorName || ''}${i.priceNote ? ` - ${i.priceNote}` : ''}`}</div>}</div>
                <span>{money(Number(i.amount) * Number(i.quantity))}</span>
              </div>
            ))}
            {ext.data?.filter((r) => r.needsProvider).map((r) => (
              <select key={r.itemId} aria-label={`مورد ${r.description}`} defaultValue="" onChange={(e) => { const v = Number(e.target.value); if (v) void run(async () => { await api(`/external-costs/items/${r.itemId}/provider`, { providerId: v }); toast.success('تم تحديد المورد'); await ext.reload(); }); }}>
                <option value="">{`اختر المورد · ${r.description}`}</option>{r.options.map((o) => <option key={o.providerId} value={o.providerId}>{`${o.name} · ${money(o.cost)}`}</option>)}
              </select>
            ))}
          </div>
          <KV k="الإجمالي" v={`${money(d.subtotal ?? d.total)} ج.م`} />
          {Number(d.discount) > 0 && <KV k={`خصم ${d.discountPercent}%`} v={`- ${money(d.discount)} ج.م`} />}
          {Number(d.vatTotal) > 0 && <KV k="ضريبة القيمة المضافة" v={`${money(d.vatTotal)} ج.م`} />}
          {Number(d.paidAmount) > 0 && <><KV k="المطلوب" v={`${money(d.total)} ج.م`} /><KV k="المدفوع" v={`${money(d.paidAmount)} ج.م`} /></>}
          <KV k={d.status === 'paid' ? 'مسدد' : 'المتبقي'} v={`${money(d.status === 'paid' ? d.paidAmount : d.remaining)} ج.م`} cls="total" />
          {(Number(d.companyShare) > 0 || Number(d.hospitalShare) > 0) && <><KV k="تحمل الشركة" v={`${money(d.companyShare)} ج.م`} /><KV k="تحمل المستشفى" v={`${money(d.hospitalShare || 0)} ج.م`} /><KV k="تحمل المريض" v={`${money(d.patientShare)} ج.م`} /></>}
          {d.status === 'returned' && <KV k="سبب الإرجاع" v={d.returnReason || ''} />}
          {d.cancelRequest?.status === 'pending' && <KV k="طلب إلغاء من الاستقبال" v={d.cancelRequest.reason || ''} />}
          {d.status === 'voided' && <KV k="السبب" v={d.voidReason || ''} />}
        </div>
        <div className="pay-box">
          {nothingDue && <p className="muted">لا يوجد مبلغ على المريض (تعاقد أو إعفاء)، تُعتمد الفاتورة بدون تحصيل ولا سند قبض.</p>}
          {canPay && (awaiting || collectable) && !nothingDue && (
            <div className="pay-fields">
              <div className="field"><label htmlFor="pay-method">طريقة الدفع</label><select id="pay-method" data-no-search value={method} onChange={(e) => setMethod(e.target.value)}>{Object.entries(METHOD).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
              <div className="field"><label htmlFor="pay-amount">المبلغ المدفوع</label><input id="pay-amount" inputMode="decimal" value={amt} onChange={(e) => setAmount(e.target.value)} /></div>
              <div className="chips">{[['full', 'الكل'], ['half', 'النصف'], ['100', '100'], ['200', '200'], ['500', '500']].map(([q, l]) => <button key={q} className="btn" type="button" onClick={() => quick(q)}>{l}</button>)}</div>
              <div className="field"><label htmlFor="book">رقم سند القبض الدفتري (إجباري)</label><input id="book" ref={bookRef} className="book" maxLength={60} autoComplete="off" required value={book} onChange={(e) => setBook(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && primary) { e.preventDefault(); primary(); } }} /></div>
              <details>
                <summary>حساب الباقي أو الدفع بطريقتين</summary>
                <div className="pay-fields">
                  <div className="field"><label htmlFor="received">المستلم من المريض (نقدي)</label><input id="received" inputMode="decimal" autoComplete="off" value={received} onChange={(e) => setReceived(e.target.value)} /></div>
                  <div className="chips">{[50, 100, 200].map((n) => <button key={n} className="btn" type="button" onClick={() => setReceived(String((Number(received) || 0) + n))}>{`+${n}`}</button>)}<button className="btn" type="button" onClick={() => setReceived('')}>مسح</button></div>
                  <strong aria-live="polite">{!Number(received) || Number.isNaN(diff) ? '' : diff >= 0 ? `الباقي للمريض: ${money(diff)}` : `ناقص: ${money(-diff)}`}</strong>
                  <div className="field"><label htmlFor="amount2">جزء بطريقة ثانية (اختياري)</label><input id="amount2" inputMode="decimal" autoComplete="off" placeholder="0" value={amount2} onChange={(e) => setAmount2(e.target.value)} /></div>
                  <select aria-label="الطريقة الثانية" data-no-search value={method2} onChange={(e) => setMethod2(e.target.value)}><option value="card">بطاقة</option><option value="transfer">تحويل</option><option value="cash">نقدي</option></select>
                </div>
              </details>
            </div>
          )}
          {canPay && (awaiting || collectable) && advBalance > 0 && (
            <div className="adv-box" role="status">
              <span>رصيد دفعات مقدمة للمريض</span><strong>{`${money(advBalance)} ج.م`}</strong>
              <button className="btn" type="button" disabled={busy || (awaiting && own)} onClick={payFromAdvance}>{awaiting ? 'اعتماد وسداد من الدفعة المقدمة' : 'سداد من الدفعة المقدمة'}</button>
            </div>
          )}
          {awaiting && own && <p className="muted">لا يمكنك اعتماد فاتورة أنشأتها بنفسك، يعتمدها موظف خزنة آخر.</p>}
          {nothingDue && canPay && <button className="btn btn-primary big" type="button" disabled={busy || (awaiting && own)} onClick={awaiting ? approveFree : settleFree}>اعتماد بدون تحصيل</button>}
          {canPay && can('invoice:approve') && awaiting && !nothingDue && <button className="btn btn-primary big" type="button" disabled={busy || own} onClick={approvePay}>اعتماد وتحصيل</button>}
          {canPay && collectable && !nothingDue && <button className="btn btn-primary big" type="button" disabled={busy} onClick={pay}>تأكيد السداد</button>}
          {can('invoice:pay') && d.status === 'paid' && <button className="btn btn-primary big" type="button" disabled={busy} onClick={() => void run(async () => print('printWaitingReceipt', await api(`/invoices/${id}/waiting-receipt`)))}>طباعة إيصال الانتظار</button>}
        </div>
      </div>
      <div className="invoice-extra actions">
        <button className="btn" type="button" onClick={() => print('printInvoice', d)}>طباعة الفاتورة</button>
        {lastPayment && <button className="btn" type="button" onClick={() => print('printPaymentReceipt', d, lastPayment)}>طباعة آخر إيصال</button>}
        {can('invoice:approve') && awaiting && <button className="btn" type="button" disabled={busy} onClick={() => withReason('إرجاع الفاتورة للاستقبال', 'سبب الإرجاع', 'return', 'تم إرجاع الفاتورة للاستقبال')}>إرجاع للاستقبال</button>}
      </div>
    </section>
  );
}

/** Money a patient leaves before the service: collected into the drawer, used later by an invoice, or handed back with a supervisor. */
function PatientAdvances({ hasShift, onChanged }: { hasShift: boolean; onChanged(): void }) {
  const [patient, setPatient] = useState<PatientHit | null>(null);
  const [f, setF] = useState({ amount: '', method: 'cash', book: '' });
  const { busy, run } = useAction();
  const data = useLoad(() => (patient ? api<Advances>(`/patients/${patient.id}/deposits`) : Promise.resolve(null)), String(patient?.id ?? ''));
  const balance = Number(data.data?.balance || 0);
  const collect = () => void run(async () => {
    if (!hasShift) throw new Error('افتح وردية أولاً قبل استلام أي مبلغ');
    if (!patient) throw new Error('اختر المريض');
    if (!AMOUNT_RE.test(f.amount.trim()) || !(Number(f.amount) > 0)) throw new Error('أدخل مبلغاً صحيحاً');
    if (!f.book.trim()) throw new Error('أدخل رقم سند القبض الدفتري لتأكيد السداد');
    const r = await api<Advance & { balance: number }>(`/patients/${patient.id}/deposits`, { amount: f.amount.trim(), method: f.method, bookReceiptNumber: f.book.trim() }, { idempotencyKey: newKey() });
    toast.success(`تم استلام الدفعة المقدمة — إيصال ${r.receiptNumber}`, { duration: 7000 });
    try { printAdvance(patient, r); } catch (e) { toast.error(`تعذرت طباعة الإيصال: ${(e as Error).message}`); }
    setF({ ...f, amount: '', book: '' }); await data.reload(); onChanged();
  });
  const refund = () => void run(async () => {
    if (!patient) return;
    const v = await ask({ title: 'رد دفعة مقدمة للمريض', saveLabel: 'رد المبلغ', message: `رصيد الدفعات المقدمة: ${money(balance)} ج.م. الرد يحتاج موافقة مشرف.`, fields: [
      amountField('المبلغ المردود (ج.م)', money(balance)),
      { name: 'method', label: 'طريقة الرد', type: 'select', value: 'cash', options: Object.entries(METHOD) },
      reasonField('سبب الرد')] });
    if (!v) return;
    const key = newKey();
    const r = await withSupervisor('موافقة مشرف على رد الدفعة', 'اعتماد ورد المبلغ', (approval) =>
      api<Advance & { balance: number }>(`/patients/${patient.id}/deposits/refund`, { amount: String(v.amount), method: v.method || 'cash', reason: v.reason, ...approval }, { idempotencyKey: approval.approvalUsername ? newKey() : key }));
    if (!r) return;
    toast.success(`تم رد ${money(r.amount)} ج.م — إيصال ${r.receiptNumber}`, { duration: 7000 });
    try { printAdvance(patient, r); } catch (e) { toast.error(`تعذرت طباعة الإيصال: ${(e as Error).message}`); }
    await data.reload(); onChanged();
  });
  return (
    <div className="cb-form">
      <p className="muted">الدفعة المقدمة تبقى مستحقة للمريض حتى تُسدَّد بها فاتورة من شاشة الفاتورة، أو تُرد له.</p>
      <PatientPicker key={patient ? 'set' : 'empty'} required value={patient} onChange={setPatient} />
      {patient && (
        <>
          <div className="kv total"><span className="muted">رصيد الدفعات المقدمة</span><span>{data.loading && !data.data ? '…' : `${money(balance)} ج.م`}</span></div>
          <div className="field"><label htmlFor="adv-amount">مبلغ الدفعة</label><input id="adv-amount" inputMode="decimal" autoComplete="off" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
          <div className="field"><label htmlFor="adv-method">طريقة الدفع</label><select id="adv-method" data-no-search value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{Object.entries(METHOD).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          <div className="field"><label htmlFor="adv-book">رقم سند القبض الدفتري (إجباري)</label><input id="adv-book" maxLength={60} autoComplete="off" value={f.book} onChange={(e) => setF({ ...f, book: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); collect(); } }} /></div>
          <div className="actions">
            <button className="btn btn-primary" type="button" disabled={busy} onClick={collect}>استلام الدفعة وطباعة الإيصال</button>
            <button className="btn" type="button" disabled={busy || balance <= 0} onClick={refund}>رد للمريض</button>
            <button className="btn" type="button" onClick={() => setPatient(null)}>مريض آخر</button>
          </div>
          <div className="muted sub">حركة الدفعات المقدمة</div>
          {data.error && <p className="message error" role="alert">{data.error.message}</p>}
          {data.data && !data.data.movements.length && <div className="muted">لا توجد حركات لهذا المريض</div>}
          {data.data?.movements.map((m) => (
            <div className="kv cb-row" key={`${m.kind}-${m.id}`}>
              <div><div>{ADV_KIND[m.kind] || m.kind}{m.invoiceNumber && <> <bdi>{m.invoiceNumber}</bdi></>}</div>
                <div className="muted"><bdi>{m.receiptNumber}</bdi>{` · ${new Date(m.createdAt).toLocaleString('ar-EG-u-nu-latn')} · ${m.method === 'deposit' ? 'من الدفعة المقدمة' : METHOD[m.method] || m.method}${m.reason ? ` · ${m.reason}` : ''}`}</div></div>
              <div className="amount">{`${m.kind === 'deposit' || m.kind === 'returned' ? '+' : '−'}${money(m.amount)}`}</div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/**
 * The balance of the doctor or supplier being paid. Positive: the hospital owes them that much.
 * Negative: they were paid more than they earned. Pending payouts come off what can still be paid.
 */
function PartyBalance({ party, owedLabel }: { party?: { balance?: string; pending?: string }; owedLabel: string }) {
  if (!party || party.balance == null) return null;
  const bal = Number(party.balance);
  const pending = Number(party.pending || 0);
  const available = bal - pending;
  return (
    <div className={`cb-balance ${bal < 0 ? 'neg' : bal > 0 ? 'pos' : ''}`} role="status">
      <div><span className="muted">{owedLabel}</span> <strong dir="ltr"><bdi>{money(Math.abs(bal))}</bdi></strong> <span>{bal > 0 ? 'دائن (مستحق له)' : bal < 0 ? 'مدين (صُرف له أكثر من مستحقاته)' : 'لا يوجد رصيد'}</span></div>
      {pending > 0 && <div className="muted">{`طلبات صرف معلقة ${money(pending)} · المتاح للصرف الآن ${money(Math.max(0, available))}`}</div>}
    </div>
  );
}

function Cashbox({ hasShift, onChanged, onClose }: { hasShift: boolean; onChanged(): void; onClose(): void }) {
  const [tab, setTab] = useState<'income' | 'expense' | 'deposit' | 'advance'>('income');
  const { busy, run } = useAction();
  const items = useLoad(() => api<Array<{ id: number; nameAr: string }>>('/cashbox/income-items'));
  const accounts = useLoad(() => api<Array<{ code: string; nameAr: string }>>('/cashbox/expense-accounts'));
  const doctors = useLoad(() => api<Array<{ id: number; name: string; balance?: string; pending?: string }>>('/cashbox/doctors').catch(() => []));
  const providers = useLoad(() => api<Array<{ id: number; name: string; balance: string; pending: string }>>('/cashbox/providers').catch(() => []));
  const receipts = useLoad(() => (hasShift ? api<Array<{ id: number; itemName: string; payerName: string; receiptNumber: string; createdAt: string; method: string; amount: number }>>('/cashbox/receipts') : Promise.resolve(null)), String(hasShift));
  const mine = useLoad(() => api<Array<{ id: number; amount: number; beneficiary: string; doctorEmployeeId?: number; requestNumber: string; reason: string; decisionNote?: string; status: string }>>('/cashbox/expenses?mine=1'));
  useInterval(() => void mine.reload(), 15000);
  const [inc, setInc] = useState({ item: '', payer: '', amount: '', method: 'cash', notes: '' });
  const [exp, setExp] = useState({ kind: 'expense' as 'expense' | 'doctor' | 'provider', doctor: '', provider: '', account: '', beneficiary: '', amount: '', reason: '' });
  const [dep, setDep] = useState({ dest: 'main_safe', amount: '', slip: '', notes: '' });
  const fileRef = useRef<HTMLInputElement>(null);
  const need = (m: string) => { if (!hasShift) throw new Error(m); };
  const collect = () => void run(async () => {
    need('افتح وردية أولاً قبل التحصيل');
    const itemId = Number(inc.item || items.data?.[0]?.id);
    if (!itemId) throw new Error('اختر بند الإيراد');
    if (!inc.payer.trim()) throw new Error('اكتب اسم الدافع');
    if (!(Number(inc.amount) > 0)) throw new Error('اكتب مبلغاً صحيحاً');
    const r = await api<{ receiptNumber: string }>('/cashbox/receipts', { itemId, amount: String(inc.amount), method: inc.method, payerName: inc.payer.trim(), notes: inc.notes.trim() || undefined }, { idempotencyKey: newKey() });
    toast.success(`تم التحصيل · إيصال ${r.receiptNumber}`, { duration: 7000 });
    setInc({ ...inc, payer: '', amount: '', notes: '' }); await receipts.reload(); onChanged();
  });
  const request = () => void run(async () => {
    need('افتح وردية أولاً قبل طلب الصرف');
    const doc = exp.kind === 'doctor' ? doctors.data?.find((x) => String(x.id) === exp.doctor) : undefined;
    const prov = exp.kind === 'provider' ? providers.data?.find((x) => String(x.id) === exp.provider) : undefined;
    if (exp.kind === 'doctor' && !doc) throw new Error('اختر الطبيب');
    if (exp.kind === 'provider' && !prov) throw new Error('اختر المورد');
    if (exp.kind === 'expense' && !exp.beneficiary.trim()) throw new Error('اكتب اسم المستفيد');
    if (!exp.reason.trim()) throw new Error('اكتب سبب الصرف');
    if (!(Number(exp.amount) > 0)) throw new Error('اكتب مبلغاً صحيحاً');
    const r = await api<{ requestNumber: string }>('/cashbox/expenses', {
      amount: String(exp.amount), beneficiary: doc ? doc.name : prov ? prov.name : exp.beneficiary.trim(), reason: exp.reason.trim(),
      attachment: await treasury().readAttachment(fileRef.current?.files?.[0]),
      ...(doc ? { doctorEmployeeId: doc.id } : prov ? { providerId: prov.id } : { expenseAccount: exp.account || accounts.data?.[0]?.code || undefined })
    }, { idempotencyKey: newKey() });
    toast.success(`أُرسل الطلب ${r.requestNumber} للمحاسب`, { duration: 7000 });
    setExp({ ...exp, doctor: '', provider: '', beneficiary: '', amount: '', reason: '' }); if (fileRef.current) fileRef.current.value = '';
    await Promise.all([mine.reload(), doctors.reload(), providers.reload()]); onChanged();
  });
  const deposit = () => void run(async () => {
    need('افتح وردية أولاً قبل التوريد');
    if (!(Number(dep.amount) > 0)) throw new Error('اكتب مبلغاً صحيحاً');
    if (!dep.slip.trim()) throw new Error('اكتب رقم إيصال الإيداع');
    const d = await api<{ depositNumber: string }>('/cashbox/deposits', { amount: dep.amount, destination: dep.dest, slipNumber: dep.slip.trim(), notes: dep.notes.trim() || undefined }, { idempotencyKey: newKey() });
    toast.success(`تم تسجيل التوريد ${d.depositNumber}`, { duration: 7000 });
    setDep({ ...dep, amount: '', slip: '', notes: '' }); onChanged();
  });
  return (
    <div className="cb-back" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="cb-box panel" role="dialog" aria-modal="true" aria-labelledby="cb-title">
        <div className="panel-title"><span id="cb-title">إيرادات أخرى ومصروفات الخزنة</span><button className="btn" type="button" onClick={onClose}>إغلاق</button></div>
        <Segmented label="العملية" value={tab} options={[['income', 'تحصيل إيراد آخر'], ['expense', 'طلب صرف'], ['deposit', 'توريد'], ['advance', 'دفعات مقدمة']]} onChange={setTab} />
        {tab === 'income' && (
          <div className="cb-form">
            <div className="field"><label htmlFor="cb-item">بند الإيراد</label><select id="cb-item" value={inc.item} onChange={(e) => setInc({ ...inc, item: e.target.value })}>{items.data?.length ? items.data.map((i) => <option key={i.id} value={i.id}>{i.nameAr}</option>) : <option value="">لا توجد بنود — اطلب من المحاسبة إضافتها</option>}</select></div>
            <div className="field"><label htmlFor="cb-payer">الدافع / الجهة</label><input id="cb-payer" maxLength={200} autoComplete="off" placeholder="مثلاً: د. أحمد محمود" value={inc.payer} onChange={(e) => setInc({ ...inc, payer: e.target.value })} /></div>
            <div className="field"><label htmlFor="cb-amount">المبلغ</label><input id="cb-amount" inputMode="decimal" value={inc.amount} onChange={(e) => setInc({ ...inc, amount: e.target.value })} /></div>
            <div className="field"><label htmlFor="cb-method">طريقة الدفع</label><select id="cb-method" data-no-search value={inc.method} onChange={(e) => setInc({ ...inc, method: e.target.value })}>{Object.entries(METHOD).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div className="field"><label htmlFor="cb-notes">ملاحظات</label><input id="cb-notes" maxLength={500} autoComplete="off" value={inc.notes} onChange={(e) => setInc({ ...inc, notes: e.target.value })} /></div>
            <div className="actions"><button className="btn btn-primary" type="button" disabled={busy} onClick={collect}>تحصيل وإصدار إيصال</button></div>
            <div className="muted sub row-end"><span>إيصالات هذه الوردية</span>{!!receipts.data?.length && <ExportButtons title="إيصالات الإيرادات الأخرى — الوردية الحالية" rows={receipts.data} columns={[
              { label: 'رقم الإيصال', value: (r) => r.receiptNumber }, { label: 'البند', value: (r) => r.itemName }, { label: 'الدافع', value: (r) => r.payerName },
              { label: 'الوقت', value: (r) => dateTime(r.createdAt) }, { label: 'طريقة الدفع', tr: true, value: (r) => METHOD[r.method] || r.method },
              { label: 'المبلغ', type: 'money', total: true, value: (r) => r.amount }
            ]} />}</div>
            {!hasShift ? <div className="muted">افتح وردية لتظهر الإيصالات</div> : receipts.data && !receipts.data.length ? <div className="muted">لا إيصالات بعد</div> : receipts.data?.map((r) => (
              <div className="kv cb-row" key={r.id}><div><div>{`${r.itemName} · ${r.payerName}`}</div><div className="muted"><bdi>{r.receiptNumber}</bdi>{` · ${new Date(r.createdAt).toLocaleTimeString('ar-EG-u-nu-latn')} · ${METHOD[r.method] || r.method}`}</div></div><div className="amount">{money(r.amount)}</div></div>
            ))}
          </div>
        )}
        {tab === 'expense' && (
          <div className="cb-form">
            <p className="muted">الصرف لا يتم إلا بعد اعتماد المحاسب. الطلب يبقى معلقاً حتى يُبَتّ فيه.</p>
            <Segmented label="نوع الصرف" value={exp.kind} options={[['expense', 'مصروف عادي'], ['doctor', 'صرف لطبيب'], ['provider', 'صرف لمورد']]} onChange={(k) => setExp({ ...exp, kind: k, doctor: '', provider: '' })} />
            {exp.kind === 'doctor' && <>
              <div className="field"><label htmlFor="cb-doc">الطبيب (يُخصم من كشف حسابه بعد الاعتماد)</label><select id="cb-doc" value={exp.doctor} onChange={(e) => setExp({ ...exp, doctor: e.target.value })}><option value="">اختر الطبيب</option>{doctors.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
              <PartyBalance party={doctors.data?.find((x) => String(x.id) === exp.doctor)} owedLabel="رصيد الطبيب" />
            </>}
            {exp.kind === 'provider' && <>
              <div className="field"><label htmlFor="cb-prov">المورد (يُخصم من مستحقاته بعد الاعتماد)</label><select id="cb-prov" value={exp.provider} onChange={(e) => setExp({ ...exp, provider: e.target.value })}><option value="">{providers.data?.length ? 'اختر المورد' : 'لا يوجد موردون مسجلون'}</option>{providers.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
              <PartyBalance party={providers.data?.find((x) => String(x.id) === exp.provider)} owedLabel="رصيد المورد" />
            </>}
            {exp.kind === 'expense' && <>
              <div className="field"><label htmlFor="cb-acc">بند المصروف</label><select id="cb-acc" value={exp.account} onChange={(e) => setExp({ ...exp, account: e.target.value })}>{accounts.data?.map((a) => <option key={a.code} value={a.code}>{`${a.code} — ${a.nameAr}`}</option>)}</select></div>
              <div className="field"><label htmlFor="cb-ben">المستفيد</label><input id="cb-ben" maxLength={200} autoComplete="off" value={exp.beneficiary} onChange={(e) => setExp({ ...exp, beneficiary: e.target.value })} /></div>
            </>}
            <div className="field"><label htmlFor="cb-eamt">المبلغ</label><input id="cb-eamt" inputMode="decimal" value={exp.amount} onChange={(e) => setExp({ ...exp, amount: e.target.value })} /></div>
            <div className="field"><label htmlFor="cb-reason">سبب الصرف</label><input id="cb-reason" maxLength={500} autoComplete="off" value={exp.reason} onChange={(e) => setExp({ ...exp, reason: e.target.value })} /></div>
            <div className="field"><label htmlFor="cb-file">مرفق (صورة الفاتورة أو PDF)</label><input id="cb-file" ref={fileRef} type="file" accept="image/jpeg,image/png,application/pdf" /></div>
            <div className="actions"><button className="btn btn-primary" type="button" disabled={busy} onClick={request}>إرسال للمحاسب للاعتماد</button></div>
            <div className="muted sub row-end"><span>طلباتي</span>{!!mine.data?.length && <ExportButtons title="طلبات صرف الخزنة" rows={mine.data} columns={[
              { label: 'رقم الطلب', value: (e) => e.requestNumber }, { label: 'المستفيد', value: (e) => e.beneficiary }, { label: 'السبب', value: (e) => e.reason },
              { label: 'الحالة', tr: true, value: (e) => EXP_ST[e.status]?.[0] || e.status }, { label: 'ملاحظة القرار', value: (e) => e.decisionNote },
              { label: 'المبلغ', type: 'money', total: true, value: (e) => e.amount }
            ]} />}</div>
            {mine.data && !mine.data.length && <div className="muted">لا طلبات صرف</div>}
            {mine.data?.slice(0, 30).map((e) => (
              <div className="kv cb-row" key={e.id}>
                <div><div>{`${money(e.amount)} ج.م · ${e.beneficiary}${e.doctorEmployeeId ? ' (صرف طبيب)' : ''}`}</div><div className="muted"><bdi>{e.requestNumber}</bdi>{` · ${e.reason}${e.decisionNote ? ` — ${e.decisionNote}` : ''}`}</div></div>
                <div className="row-end"><span className={`status-badge ${EXP_ST[e.status]?.[1] || ''}`}>{EXP_ST[e.status]?.[0] || e.status}</span>
                  {e.status === 'pending' && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void run(async () => { await api(`/cashbox/expenses/${e.id}/cancel`, {}, { idempotencyKey: newKey() }); toast.success('تم إلغاء الطلب'); await mine.reload(); onChanged(); })}>إلغاء الطلب</button>}</div>
              </div>
            ))}
          </div>
        )}
        {tab === 'advance' && <PatientAdvances hasShift={hasShift} onChanged={onChanged} />}
        {tab === 'deposit' && (
          <div className="cb-form">
            <div className="field"><label htmlFor="dp-dest">التوريد إلى</label><select id="dp-dest" data-no-search value={dep.dest} onChange={(e) => setDep({ ...dep, dest: e.target.value })}><option value="main_safe">الخزنة الرئيسية</option><option value="bank">البنك</option></select></div>
            <div className="field"><label htmlFor="dp-amount">المبلغ</label><input id="dp-amount" inputMode="decimal" value={dep.amount} onChange={(e) => setDep({ ...dep, amount: e.target.value })} /></div>
            <div className="field"><label htmlFor="dp-slip">رقم إيصال الإيداع أو الاستلام</label><input id="dp-slip" maxLength={60} autoComplete="off" value={dep.slip} onChange={(e) => setDep({ ...dep, slip: e.target.value })} /></div>
            <div className="field"><label htmlFor="dp-notes">ملاحظات</label><input id="dp-notes" maxLength={500} autoComplete="off" value={dep.notes} onChange={(e) => setDep({ ...dep, notes: e.target.value })} /></div>
            <div className="actions"><button className="btn btn-primary" type="button" disabled={busy} onClick={deposit}>تسجيل التوريد</button></div>
          </div>
        )}
      </section>
    </div>
  );
}

export function Screen() {
  const canClose = can('shift:close');
  const canShift = can('shift:open');
  const canCashbox = can('cashbox:collect', 'cashbox:expense_request');
  const [status, setStatus] = useState('sent,approved,partial');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<number | null>(null);
  const [cb, setCb] = useState(false);
  const [rev, setRev] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const shift = useLoad(async () => {
    type Current = { shift: Shift | null; cashBalance: number; drawerBalance?: number; drawerHolder?: string | null };
    const [cur, handovers, open] = await Promise.all([
      canShift ? api<Current>('/shifts/current') : Promise.resolve<Current>({ shift: null, cashBalance: 0 }),
      canShift ? api<Handover[]>('/shifts/handovers').catch(() => []) : Promise.resolve([] as Handover[]),
      canClose ? api<OpenShift[]>('/shifts').catch(() => []) : Promise.resolve([] as OpenShift[])
    ]);
    return { ...cur, handovers, open };
  });
  const day = useLoad(() => api<{ openingBalance: number; totalIn: number; totalOut: number; closingBalance: number }>('/cashbox/today'));
  const invoices = useLoad(async () => {
    const raw = await api<InvRow[] | { items?: InvRow[]; data?: InvRow[] }>(`/invoices?${status ? `status=${encodeURIComponent(status)}&` : ''}limit=100`);
    const list = Array.isArray(raw) ? raw : raw.items || raw.data || [];
    const waiting = status === 'sent' ? list.length : (await api<InvRow[]>('/invoices?status=sent&limit=200').catch(() => [])).length;
    return { list, waiting };
  }, status);
  const cancels = useLoad(() => (can('invoice:cancel_decide') ? api<CancelReq[]>('/invoices/cancel-requests').catch(() => []) : Promise.resolve([] as CancelReq[])));
  const [now, setNow] = useState(() => Date.now());
  useInterval(() => { void shift.reload(); void day.reload(); }, 5000);
  useInterval(() => { void cancels.reload(); if (status.startsWith('sent')) void invoices.reload(); setNow(Date.now()); }, 10000);
  useLive(['billing', 'orders', 'er', 'beds'], () => void invoices.reload());
  const term = q.trim().toLowerCase();
  const rows = (invoices.data?.list || []).filter((i) => !term || [i.invoiceNumber, i.patientName, i.patientMrn].some((x) => String(x || '').toLowerCase().includes(term)) || String(i.patientId).includes(term));
  useListNav(listRef, rows.length);
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'F2') { e.preventDefault(); searchRef.current?.focus(); } };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, []);
  const changed = async () => { await Promise.all([invoices.reload(), shift.reload(), day.reload(), cancels.reload()]); };
  const searchEnter = () => {
    if (!term) return;
    const hits = (invoices.data?.list || []).filter((i) => String(i.invoiceNumber || '').toLowerCase() === term || String(i.patientMrn || '').toLowerCase() === term);
    if (hits.length !== 1) { toast.error(hits.length ? 'أكثر من فاتورة لهذا المريض، اختر من القائمة' : 'لا توجد فاتورة بهذا الرقم في القائمة'); return; }
    setSel(hits[0].id); setQ('');
  };
  const d = day.data;
  return (
    <div className="cashier">
      <header className="cashier-head">
        <h1>الخزنة</h1>
        <div className="actions">
          {can('report:financial', 'accounting:manage') && <a className="btn" href="../cash-statement/">كشف الخزنة وسجل العمليات</a>}
          {canCashbox && <button className="btn" type="button" onClick={() => setCb(true)}>إيرادات ومصروفات وتوريد</button>}
        </div>
      </header>
      {d && <section className="panel"><div className="shift-stats"><Stat label="رصيد أول اليوم (ج.م)" value={d.openingBalance} /><Stat label="إجمالي الوارد (ج.م)" value={d.totalIn} /><Stat label="إجمالي الصادر (ج.م)" value={d.totalOut} /><Stat label="كل النقدية بالدفاتر — الخزنة ودرج الصيدلية (ج.م)" value={d.closingBalance} /></div></section>}
      {!canShift && !canClose ? null : shift.data ? <ShiftPanel data={shift.data} canShift={canShift} canClose={canClose} reload={async () => { await Promise.all([shift.reload(), day.reload()]); setRev((r) => r + 1); }} /> : <section className="panel"><p className="muted">…</p></section>}
      <div className="ld">
        <div className="list-col">
          <CancelRequests list={cancels.data || []} onDone={async (id) => { await changed(); if (sel === id) setRev((r) => r + 1); }} />
          <section className="panel">
            <div className="panel-title"><span>فواتير الاستقبال</span>{!!invoices.data?.waiting && <span className="status-badge status-sent">{`${invoices.data.waiting} بانتظار الاعتماد`}</span>}
              <ExportButtons title="فواتير الاستقبال" subtitle={FILTERS.find(([k]) => k === status)?.[1]} meta={term ? [['بحث', q]] : []} rows={rows} columns={[
                { label: 'الفاتورة', value: (i) => i.invoiceNumber }, { label: 'المريض', value: (i) => i.patientName || `#${i.patientId}` },
                { label: 'الرقم الطبي', value: (i) => i.patientMrn }, { label: 'الوقت', value: (i) => dateTime(i.sentAt || i.createdAt) },
                { label: 'الحالة', tr: true, value: (i) => STATUS[i.status] || i.status },
                { label: 'الإجمالي', type: 'money', total: true, value: (i) => i.total },
                { label: 'المتبقي', type: 'money', total: true, value: (i) => (i.status === 'paid' ? 0 : i.remaining ?? i.total) }
              ]} /></div>
            <div className="inbox-tools">
              <select aria-label="حالة الفواتير" data-no-search value={status} onChange={(e) => setStatus(e.target.value)}>{FILTERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
              <button className="btn" type="button" onClick={() => void invoices.reload()}>تحديث</button>
            </div>
            <input ref={searchRef} className="inv-search" type="search" placeholder="رقم الفاتورة أو اسم المريض (F2)" aria-label="بحث برقم الفاتورة أو اسم المريض أو الرقم الطبي" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.ctrlKey) { e.preventDefault(); searchEnter(); } else if (e.key === 'ArrowDown') { e.preventDefault(); listRef.current?.querySelector<HTMLElement>('.ld-row')?.focus(); } }} />
            <div className="inv-list" ref={listRef}>
              {!invoices.data && <div className="muted">جارٍ التحميل…</div>}
              {invoices.data && !rows.length && <div className="empty"><strong>لا توجد فواتير في هذا الفلتر</strong><p className="muted">جرّب فلتر «الكل» أو «بانتظار الاعتماد»، وتأكد أن الاستقبال أرسل الفاتورة بنجاح.</p></div>}
              {rows.map((i) => {
                const at = new Date(i.sentAt || i.createdAt);
                const min = Math.floor((now - at.getTime()) / 60000);
                return (
                  <div key={i.id} className={`invoice-row ld-row${sel === i.id ? ' active' : ''}`} tabIndex={0} role="button" aria-current={sel === i.id || undefined} onClick={() => setSel(i.id)} onKeyDown={(e) => { if (e.key === 'Enter') setSel(i.id); }}>
                    <div><div className="strong" translate="no">{i.patientName || `مريض #${i.patientId}`}</div>
                      <div className="muted"><bdi>{i.invoiceNumber}</bdi> · {at.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' })}{i.status === 'sent' && min >= 15 && <> · <span className="late">{min < 60 ? `منتظر ${min} دقيقة` : `منتظر ${Math.floor(min / 60)} ساعة`}</span></>}</div></div>
                    <div className="row-end-col"><div className="amount">{money(i.status === 'paid' ? i.total : i.remaining ?? i.total)}</div><span className={`status-badge status-${i.status}`}>{STATUS[i.status] || i.status}</span></div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
        <div className="ld-detail">
          {sel ? <Detail key={`${sel}-${rev}`} id={sel} hasShift={!!shift.data?.shift} onChanged={changed} onClose={() => setSel(null)} /> : <section className="panel muted">اختر فاتورة من القائمة لعرض تفاصيلها وتحصيلها.</section>}
        </div>
      </div>
      {cb && <Cashbox hasShift={!!shift.data?.shift} onChanged={() => void Promise.all([shift.reload(), day.reload()])} onClose={() => setCb(false)} />}
    </div>
  );
}
