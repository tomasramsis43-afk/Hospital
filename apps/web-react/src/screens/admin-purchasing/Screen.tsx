import { useState } from 'react';
import { OpsScreen, type Ctx } from '../../admin-ops/OpsScreen';
import { OPS, Register, type Row } from '../../admin-ops/Register';
import { api, apiOnce, ask, confirmDialog, toast } from '../../lib/legacy';
import { money } from '../../lib/format';

async function attempt(fn: () => Promise<unknown>, ok: string, reload: () => Promise<void>) {
  try { await fn(); toast.success(ok); await reload(); } catch (e) { toast.error((e as Error).message); }
}

function fundTools(row: Row, reload: () => Promise<void>, ctx: Ctx) {
  if (row.status !== 'active') return null;
  const { pettyManage, pettyUse } = ctx.access.ops;
  const accounts = (ctx.lookups.expenseAccounts || []).map((a): [string, string] => [a.code, `${a.code} — ${a.name}`]);
  const issue = async () => {
    const v = await ask({ title: `صرف للعهدة: ${String(row.name)}`, saveLabel: 'صرف وترحيل', message: `السقف ${money(row.limitAmount)} — الرصيد الحالي ${money(row.cashOnHand)}`,
      fields: [{ name: 'amount', label: 'المبلغ', type: 'number', step: '0.01', min: 0, required: true },
        { name: 'cashAccount', label: 'من حساب', type: 'select', required: true, options: ctx.lookups.cashAccounts },
        { name: 'description', label: 'البيان', maxLength: 300 }] });
    if (v) await attempt(() => apiOnce(`${OPS}/petty-cash-funds/${row.id}/issue`, v), 'تم الصرف وترحيل القيد', reload);
  };
  const expense = async () => {
    const v = await ask({ title: `مصروف من العهدة: ${String(row.name)}`, saveLabel: 'تسجيل', message: `الرصيد المتاح ${money(row.cashOnHand)}`,
      fields: [{ name: 'amount', label: 'المبلغ', type: 'number', step: '0.01', min: 0, required: true },
        { name: 'description', label: 'البيان', required: true, maxLength: 300 },
        { name: 'receiptNo', label: 'رقم الإيصال', maxLength: 60 },
        { name: 'expenseAccount', label: 'حساب المصروف', type: 'select', required: true, options: accounts },
        { name: 'entryOn', label: 'التاريخ', type: 'date' }] });
    if (v) await attempt(() => apiOnce(`${OPS}/petty-cash-funds/${row.id}/expense`, { ...v, entryOn: v.entryOn || undefined }), 'تم تسجيل المصروف', reload);
  };
  const settle = async () => {
    if (!(await confirmDialog('تسوية العهدة', `ترحيل المصروفات المعلقة ${money(row.spentPending)} على حساباتها؟`, 'تسوية'))) return;
    await attempt(() => apiOnce(`${OPS}/petty-cash-funds/${row.id}/settle`, {}), 'تمت التسوية وترحيل القيد', reload);
  };
  const giveBack = async () => {
    const v = await ask({ title: `رد للخزنة: ${String(row.name)}`, saveLabel: 'رد وترحيل', message: `الرصيد النقدي ${money(row.cashOnHand)}`,
      fields: [{ name: 'amount', label: 'المبلغ', type: 'number', step: '0.01', min: 0, required: true, value: String(row.cashOnHand || '') },
        { name: 'cashAccount', label: 'إلى حساب', type: 'select', required: true, options: ctx.lookups.cashAccounts }] });
    if (v) await attempt(() => apiOnce(`${OPS}/petty-cash-funds/${row.id}/return`, v), 'تم الرد وترحيل القيد', reload);
  };
  return (
    <>
      {pettyManage && <button className="btn btn-sm btn-primary" type="button" onClick={() => void issue()}>صرف للعهدة</button>}
      {pettyUse && <button className="btn btn-sm" type="button" onClick={() => void expense()}>تسجيل مصروف</button>}
      {pettyManage && Number(row.spentPending) > 0 && <button className="btn btn-sm" type="button" onClick={() => void settle()}>تسوية</button>}
      {pettyManage && Number(row.cashOnHand) > 0 && <button className="btn btn-sm" type="button" onClick={() => void giveBack()}>رد للخزنة</button>}
    </>
  );
}

function entryTools(row: Row, reload: () => Promise<void>, ctx: Ctx) {
  if (!ctx.access.ops.pettyManage || row.kind !== 'expense' || row.settled) return null;
  const reject = async () => {
    if (!(await confirmDialog('رفض المصروف', `حذف المصروف ${money(row.amount)} من العهدة؟`, 'رفض'))) return;
    await attempt(() => api(`${OPS}/petty-cash-entries/${row.id}`, null, { method: 'DELETE' }), 'تم رفض المصروف', reload);
  };
  return <button className="btn btn-sm btn-danger" type="button" onClick={() => void reject()}>رفض</button>;
}

function SupplyIssues({ ctx }: { ctx: Ctx }) {
  const [n, setN] = useState(0);
  const issue = async () => {
    const v = await ask({ title: 'صرف مستلزمات لقسم', saveLabel: 'صرف',
      fields: [{ name: 'departmentId', label: 'القسم', type: 'select', required: true, options: ctx.lookups.departments.map((d) => [String(d.id), d.label]) },
        { name: 'sku', label: 'الصنف', type: 'select', required: true, options: (ctx.lookups.supplyItems || []).map((i) => [i.sku, i.label]) },
        { name: 'quantity', label: 'الكمية', type: 'number', step: '0.001', min: 0, required: true },
        { name: 'note', label: 'ملاحظة', maxLength: 300 }] });
    if (!v) return;
    await attempt(() => apiOnce(`${OPS}/supply-issues`, { ...v, departmentId: Number(v.departmentId), quantity: Number(v.quantity) }), 'تم الصرف', async () => { setN((x) => x + 1); await ctx.reload(); });
  };
  return (
    <>
      <p className="ops-note">الصرف يخرج من المخزن بأقدم صلاحية أولاً ويرحل قيد المستلزمات المستهلكة كالمعتاد، ويُحفظ معه القسم المستلم لتقرير استهلاك الأقسام.</p>
      {ctx.access.ops.supplyIssue && <div className="ops-filters"><button className="btn btn-primary" type="button" onClick={() => void issue()}>صرف مستلزمات لقسم</button></div>}
      <Register key={n} schema={ctx.schemas['supply-issues']} lookups={ctx.lookups} columns={['issuedOn', 'departmentId', 'quantity', 'value', 'note']}
        extra={[{ key: 'item', label: 'الصنف', render: (r) => String(r.itemName || '—') }]} />
    </>
  );
}

export function Screen() {
  return (
    <OpsScreen title="المشتريات الإدارية والعهد" subtitle="زمن تنفيذ طلبات الشراء، واستهلاك الأقسام من المستلزمات، والعهد النثرية وتسويتها."
      tabs={[
        { id: 'rep', label: 'تقرير المشتريات والاستهلاك', report: 'purchasing' },
        { id: 'issues', label: 'صرف للأقسام', register: 'supply-issues', render: (ctx) => <SupplyIssues ctx={ctx} /> },
        { id: 'funds', label: 'العهد النثرية', register: 'petty-cash-funds', rowTools: fundTools,
          extra: [
            { key: 'cash', label: 'الرصيد النقدي', className: 'n', render: (r) => money(r.cashOnHand) },
            { key: 'pending', label: 'تنتظر التسوية', className: 'n', render: (r) => money(r.spentPending) },
            { key: 'settled', label: 'مصروفات مسواة', className: 'n', render: (r) => money(r.spentSettled) }
          ] },
        { id: 'entries', label: 'حركات العهد', register: 'petty-cash-entries', rowTools: entryTools,
          extra: [{ key: 'acc', label: 'الحساب', render: (r) => String(r.accountName || '—') }] }
      ]} />
  );
}
