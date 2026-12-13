import { useState } from 'react';
import { can, api, ask, confirmDialog, reasonField, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { money, type Ctx } from './shared';

type Loan = { id: number; fullName: string; kindLabel: string; installments: number; principal: number; installmentAmount: number; startYear: number; startMonth: number; repaid: number; remaining: number; status: string; statusLabel: string };

export function Loans({ ctx }: { ctx: Ctx }) {
  const { busy, run } = useAction();
  const [status, setStatus] = useState('');
  const next = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1);
  const [f, setF] = useState({ emp: '', kind: 'advance', principal: '', inst: '1', year: String(next.getFullYear()), month: String(next.getMonth() + 1), reason: '' });
  const list = useLoad(() => api<Loan[]>(`/hr/loans${status ? `?status=${status}` : ''}`), status);
  const emps = ctx.employees.filter((e) => e.isActive);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value, ...(k === 'kind' && e.target.value !== 'loan' ? { inst: '1' } : {}) });
  const act = (path: string, body: unknown, done: string) => run(async () => { await api(`/hr/loans/${path}`, body || {}); toast.success(done); await list.reload(); ctx.countsChanged(); });
  const submit = () => void run(async () => {
    await api('/hr/loans', { employeeId: Number(f.emp || emps[0]?.id), kind: f.kind, principal: f.principal, installments: f.kind === 'loan' ? Number(f.inst) : 1, startYear: Number(f.year), startMonth: Number(f.month), reason: f.reason.trim() || undefined });
    toast.success('تم تقديم الطلب، بانتظار اعتماد مسؤول آخر');
    setF({ ...f, principal: '', reason: '' }); await list.reload(); ctx.countsChanged();
  });
  return (
    <section className="panel">
      <h2>السلف والقروض</h2>
      <p className="muted">السلفة تُخصم مرة واحدة من راتب الشهر المحدد، والقرض على أقساط شهرية. يعتمد الطلب شخص غير مقدمه، ويصرفه المسؤول المالي من الخزينة الرئيسية أو البنك، ثم يخصم المسير القسط تلقائيًا بما لا يتجاوز صافي الراتب.</p>
      {can('hr:manage') && <form className="row" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="field"><label htmlFor="ln-emp">الموظف</label><select id="ln-emp" required value={f.emp} onChange={set('emp')}>{emps.map((e) => <option key={e.id} value={e.id}>{`${e.fullName} · ${e.employeeCode}`}</option>)}</select></div>
        <div className="field"><label htmlFor="ln-kind">نوع الطلب</label><select id="ln-kind" data-no-search value={f.kind} onChange={set('kind')}><option value="advance">سلفة</option><option value="loan">قرض</option></select></div>
        <div className="field"><label htmlFor="ln-p">المبلغ (ج.م)</label><input id="ln-p" type="number" min={0.01} step="0.01" required value={f.principal} onChange={set('principal')} /></div>
        <div className="field"><label htmlFor="ln-i">عدد الأقساط</label><input id="ln-i" type="number" min={1} max={60} disabled={f.kind !== 'loan'} value={f.inst} onChange={set('inst')} /></div>
        <div className="field"><label htmlFor="ln-y">أول خصم: سنة</label><input id="ln-y" type="number" min={2020} max={2100} required value={f.year} onChange={set('year')} /></div>
        <div className="field"><label htmlFor="ln-m">شهر</label><input id="ln-m" type="number" min={1} max={12} required value={f.month} onChange={set('month')} /></div>
        <div className="field"><label htmlFor="ln-r">السبب</label><input id="ln-r" maxLength={300} value={f.reason} onChange={set('reason')} /></div>
        <button className="btn" type="submit" disabled={busy}>تقديم الطلب</button>
      </form>}
      <div className="row top"><div className="field narrow"><label htmlFor="ln-st">الحالة</label>
        <select id="ln-st" data-no-search value={status} onChange={(e) => setStatus(e.target.value)}><option value="">الكل</option><option value="pending">بانتظار الاعتماد</option><option value="approved">معتمد بانتظار الصرف</option><option value="disbursed">جارٍ السداد</option><option value="settled">مسدد</option><option value="rejected">مرفوض</option><option value="cancelled">ملغي</option></select></div></div>
      {list.error ? <p className="muted">{list.error.message}</p> : !list.data ? <p className="muted">جارٍ التحميل…</p> : !list.data.length ? <p className="muted">لا طلبات سلف أو قروض</p> : (
        <div className="x-scroll"><table><thead><tr><th>الموظف</th><th>نوع الطلب</th><th>المبلغ</th><th>القسط</th><th>يبدأ</th><th>المسدد</th><th>المتبقي</th><th>الحالة</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
          <tbody>{list.data.map((l) => (
            <tr key={l.id}><td translate="no">{l.fullName}</td><td>{l.kindLabel}{l.installments > 1 && <span>{` · ${l.installments} أقساط`}</span>}</td><td className="num">{money(l.principal)}</td><td className="num">{money(l.installmentAmount)}</td><td><bdi>{`${l.startYear}-${String(l.startMonth).padStart(2, '0')}`}</bdi></td><td className="num">{money(l.repaid)}</td><td className="num">{money(l.remaining)}</td>
              <td><span className={`pill ${l.status}`}>{l.statusLabel}</span></td>
              <td className="nowrap">
                {can('hr:manage') && l.status === 'pending' && <>
                  <button className="btn btn-sm btn-primary" type="button" disabled={busy} onClick={() => void act(`${l.id}/decision`, { decision: 'approve' }, 'تم اعتماد الطلب')}>اعتماد</button>
                  <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void run(async () => { const v = await ask({ title: 'رفض الطلب', saveLabel: 'رفض', fields: [reasonField('سبب الرفض')] }); if (v) { await api(`/hr/loans/${l.id}/decision`, { decision: 'reject', note: v.reason.trim() }); toast.success('تم رفض الطلب'); await list.reload(); ctx.countsChanged(); } })}>رفض</button>
                </>}
                {can('accounting:manage') && l.status === 'approved' && ([['cash', 'صرف من الخزينة الرئيسية'], ['bank', 'صرف بنك']] as const).map(([method, label]) => (
                  <button key={method} className={`btn btn-sm${method === 'cash' ? ' btn-primary' : ''}`} type="button" disabled={busy} onClick={() => void run(async () => { if (!(await confirmDialog(`صرف ${l.kindLabel}`, `صرف ${money(l.principal)} ج.م إلى ${l.fullName} وترحيل القيد؟`, 'صرف'))) return; await api(`/hr/loans/${l.id}/disburse`, { method }); toast.success('تم الصرف'); await list.reload(); })}>{label}</button>
                ))}
                {can('hr:manage') && (l.status === 'pending' || l.status === 'approved') && <button className="btn btn-sm btn-ghost" type="button" disabled={busy} onClick={() => void run(async () => { if (!(await confirmDialog('إلغاء الطلب', `إلغاء طلب ${l.kindLabel} ${l.fullName}؟`, 'إلغاء الطلب'))) return; await api(`/hr/loans/${l.id}/cancel`, {}); toast.success('تم إلغاء الطلب'); await list.reload(); ctx.countsChanged(); })}>إلغاء</button>}
              </td></tr>
          ))}</tbody></table></div>
      )}
    </section>
  );
}
