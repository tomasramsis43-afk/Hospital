import { can, api, ask, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { ExportButtons } from '../../components/ExportButtons';

type Step = { stepNo: number; nameAr: string; requiredRoleCode?: string; requiredPermissionCode?: string };
type Workflow = { id: number; code: string; nameAr: string; entityType: string; steps?: Step[] };
type Request = { id: number; workflowCode: string; status: string; entityType: string; entityId: string | number; currentStepNo: number; amount?: string };

const ACTIONS = [
  { action: 'approve', label: 'اعتماد', className: 'btn btn-primary' },
  { action: 'return', label: 'إرجاع للتعديل', className: 'btn' },
  { action: 'reject', label: 'رفض', className: 'btn btn-danger' }
] as const;

export function Approvals() {
  const { data, error, loading, reload } = useLoad(() => Promise.all([
    api<Workflow[]>('/approvals/workflows'),
    api<Request[]>('/approvals/requests?status=pending')
  ]));
  const { busy, run } = useAction();
  const [workflows, requests] = data || [[], []];

  const act = (r: Request, action: string) => run(async () => {
    const vals = await ask({ title: 'ملاحظة الإجراء', saveLabel: 'تنفيذ', fields: [{ name: 'note', label: 'ملاحظة (اختياري)', type: 'textarea', maxLength: 500 }] });
    if (!vals) return;
    await api(`/approvals/requests/${r.id}/action`, { action, note: vals.note || undefined }, { method: 'POST' });
    toast.success('تم تسجيل الإجراء');
    await reload();
  });

  return (
    <>
      <div className="page-header"><h1 className="page-title">الاعتمادات</h1></div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <section className="approval-grid">
        <article className="panel">
          <div className="panel-title"><span>مسارات الاعتماد</span>
            <ExportButtons title="مسارات الاعتماد" rows={workflows} columns={[
              { label: 'المسار', value: (w) => w.nameAr }, { label: 'الكود', value: (w) => w.code }, { label: 'الكيان', value: (w) => w.entityType },
              { label: 'المراحل', value: (w) => (w.steps || []).map((x) => `${x.stepNo}. ${x.nameAr} (${x.requiredRoleCode || x.requiredPermissionCode || ''})`).join(' ← ') }
            ]} /></div>
          <div className="approval-list">
            {loading && !data ? <div className="muted">جارٍ التحميل…</div>
              : workflows.length ? workflows.map((w) => (
                <div className="approval-item" key={w.id}>
                  <header><strong>{w.nameAr}</strong><small><bdi>{w.code}</bdi></small></header>
                  <p className="muted">{`${w.entityType} · ${(w.steps || []).length} مراحل`}</p>
                  {(w.steps || []).map((s) => (
                    <div key={s.stepNo}><small>{`المرحلة ${s.stepNo}: ${s.nameAr} — ${s.requiredRoleCode || s.requiredPermissionCode}`}</small></div>
                  ))}
                </div>
              )) : <div className="muted">لا توجد مسارات</div>}
          </div>
        </article>
        <article className="panel">
          <div className="panel-title"><span>الطلبات قيد المراجعة</span>
            <ExportButtons title="الطلبات قيد المراجعة" rows={requests} columns={[
              { label: 'الرقم', value: (r) => r.id }, { label: 'المسار', value: (r) => r.workflowCode }, { label: 'الكيان', value: (r) => `${r.entityType} / ${r.entityId}` },
              { label: 'المرحلة الحالية', type: 'number', value: (r) => r.currentStepNo }, { label: 'الحالة', value: (r) => r.status },
              { label: 'المبلغ', type: 'money', total: true, value: (r) => r.amount ?? '' }
            ]} /><button className="btn btn-ghost" type="button" onClick={() => void reload()}>تحديث</button></div>
          <div className="approval-list">
            {loading && !data ? <div className="muted">جارٍ التحميل…</div>
              : requests.length ? requests.map((r) => (
                <div className="approval-item" key={r.id}>
                  <header><strong>#{r.id} · <bdi>{r.workflowCode}</bdi></strong><small>{r.status}</small></header>
                  <p>
                    {`الكيان: ${r.entityType} / ${r.entityId}`}<br />
                    {`المرحلة الحالية: ${r.currentStepNo}`}
                    {r.amount ? <><br />{`المبلغ: ${r.amount}`}</> : null}
                  </p>
                  <div className="approval-actions">
                    {can('approval:act') && ACTIONS.map((a) => (
                      <button key={a.action} type="button" className={a.className} disabled={busy} onClick={() => void act(r, a.action)}>{a.label}</button>
                    ))}
                  </div>
                </div>
              )) : <div className="muted">لا توجد طلبات معلقة</div>}
          </div>
        </article>
      </section>
    </>
  );
}
