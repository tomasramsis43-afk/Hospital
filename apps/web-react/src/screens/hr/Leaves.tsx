import { useState, type FormEvent } from 'react';
import { can, api, confirmDialog, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { byText, today, type Ctx } from './shared';

const LV: Record<string, string> = { pending: 'في الانتظار', approved: 'معتمدة', rejected: 'مرفوضة', cancelled: 'ملغاة' };
type Leave = { id: number; employeeName: string; reason?: string; typeName: string; startDate: string; endDate: string; days: number; status: string };

export function Leaves({ ctx }: { ctx: Ctx }) {
  const { busy, run } = useAction();
  const [status, setStatus] = useState('pending');
  const [emp, setEmp] = useState('');
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const types = useLoad(() => api<Array<{ id: string; name: string }>>('/hr/leaves/types'));
  const list = useLoad(() => api<Leave[]>(`/hr/leaves${status ? `?status=${status}` : ''}`), status);
  const year = (from || today()).slice(0, 4);
  const bal = useLoad(() => (emp ? api<{ remaining: number; entitlement: number; used: number; pending: number }>(`/hr/leaves/balance/${emp}?year=${year}`).catch(() => null) : Promise.resolve(null)), `${emp}|${year}`);
  const active = ctx.employees.filter((e) => e.isActive).sort((a, b) => byText(a.fullName, b.fullName));
  const refresh = async () => { await Promise.all([list.reload(), bal.reload()]); ctx.countsChanged(); };
  const submit = (e: FormEvent) => {
    e.preventDefault(); setErr('');
    if (!emp) { setErr('اختر الموظف'); return; }
    if (!from || !to) { setErr('حدد بداية الإجازة ونهايتها'); return; }
    void run(async () => {
      try {
        await api('/hr/leaves', { employeeId: Number(emp), type: type || types.data?.[0]?.id, startDate: from, endDate: to, reason });
        toast.success('تم تسجيل طلب الإجازة، وفي انتظار الاعتماد');
        setReason(''); setStatus('pending'); await refresh();
      } catch (x) { setErr((x as Error).message); }
    });
  };
  const act = (l: Leave, label: string, path: string, confirmText?: string) => void run(async () => {
    if (confirmText && !(await confirmDialog(label, confirmText, 'تأكيد'))) return;
    try { await api(`/hr/leaves/${l.id}/${path}`, {}); toast.success(`${label}: تم`); await refresh(); } catch (x) { setErr((x as Error).message); }
  });
  return (
    <section className="panel">
      <h2>الإجازات</h2>
      <p className="muted">تُسجَّل هنا لأي موظف، وبعد الاعتماد تظهر في الحضور. السنوية والعارضة تُخصم من الرصيد، والمرضية والوضع بمرتب، وبدون مرتب تُحسب غياباً في الراتب.</p>
      {err && <p className="msg error" role="alert">{err}</p>}
      {can('hr:manage') && <form onSubmit={submit} noValidate>
        <div className="pf-grid">
          <div className="field"><label htmlFor="lv-emp">الموظف</label><select id="lv-emp" value={emp} onChange={(e) => setEmp(e.target.value)}><option value="">— اختر الموظف —</option>{active.map((e) => <option key={e.id} value={e.id}>{`${e.fullName} · ${e.employeeCode}`}</option>)}</select></div>
          <div className="field"><label htmlFor="lv-type">نوع الإجازة</label><select id="lv-type" data-no-search value={type || types.data?.[0]?.id || ''} onChange={(e) => setType(e.target.value)}>{types.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
          <div className="field"><label htmlFor="lv-from">من</label><input id="lv-from" type="date" value={from} onChange={(e) => { setFrom(e.target.value); if (!to || to < e.target.value) setTo(e.target.value); }} /></div>
          <div className="field"><label htmlFor="lv-to">إلى</label><input id="lv-to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></div>
          <div className="field wide"><label htmlFor="lv-reason">السبب (اختياري)</label><input id="lv-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        </div>
        {bal.data && <div className="pf-hint">{`رصيد الإجازة السنوية ${year}: المتبقي ${bal.data.remaining} من ${bal.data.entitlement} يوم (مستخدم ${bal.data.used}، في الانتظار ${bal.data.pending})`}</div>}
        <div className="row top"><button className="btn btn-primary" type="submit" disabled={busy}>تسجيل طلب الإجازة</button></div>
      </form>}
      <div className="toolbar top"><div className="field"><label htmlFor="lv-st">عرض</label><select id="lv-st" data-no-search value={status} onChange={(e) => setStatus(e.target.value)}><option value="pending">في انتظار القرار</option><option value="approved">المعتمدة</option><option value="rejected">المرفوضة</option><option value="cancelled">الملغاة</option><option value="">الكل</option></select></div></div>
      {!list.data ? <p className="muted">جارٍ التحميل…</p> : !list.data.length ? <p className="muted">لا توجد طلبات</p> : (
        <div className="x-scroll"><table><thead><tr><th>الموظف</th><th>النوع</th><th>من</th><th>إلى</th><th>الأيام</th><th>الحالة</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
          <tbody>{list.data.map((l) => (
            <tr key={l.id}><td><strong translate="no">{l.employeeName}</strong>{l.reason && <div className="muted">{l.reason}</div>}</td><td>{l.typeName}</td><td><bdi>{l.startDate}</bdi></td><td><bdi>{l.endDate}</bdi></td><td className="num">{l.days}</td>
              <td><span className={`pill ${l.status}`}>{LV[l.status] || l.status}</span></td>
              <td className="nowrap">
                {can('hr:manage') && l.status === 'pending' && <><button className="btn btn-sm" type="button" disabled={busy} onClick={() => act(l, 'اعتماد', 'approve')}>اعتماد</button><button className="btn btn-sm" type="button" disabled={busy} onClick={() => act(l, 'رفض', 'reject')}>رفض</button><button className="btn btn-sm" type="button" disabled={busy} onClick={() => act(l, 'إلغاء', 'cancel', 'إلغاء طلب الإجازة؟')}>إلغاء</button></>}
                {can('hr:manage') && l.status === 'approved' && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => act(l, 'إلغاء', 'cancel', 'إلغاء الإجازة المعتمدة؟ ترجع الأيام لرصيد الموظف.')}>إلغاء</button>}
              </td></tr>
          ))}</tbody></table></div>
      )}
    </section>
  );
}
