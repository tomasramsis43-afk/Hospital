import { useState } from 'react';
import { api, ask, hasRole, toast, tx } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { dateTime } from '../../lib/format';
import { Segmented } from '../../components/Segmented';

type Entry = { id: number; created_at: string; actor_id?: number; actor_name?: string; action: string; entity: string; entity_id?: string | number; before_data?: unknown; after_data?: unknown };
type Access = { id: number; userName?: string; patientMrn?: string; reason: string; startedAt: string; reviewedAt?: string; reviewNote?: string };
type Chain = { ok: boolean; checked: number; brokenSeq?: number; reason?: string };

const PAGE = 50;
const REVIEWERS = ['general_manager', 'medical_director', 'quality'];

function Entries() {
  const [rows, setRows] = useState<Entry[]>([]);
  const [done, setDone] = useState(false);
  const { busy, run } = useAction();
  const fetchPage = async (before?: number) => {
    const page = await api<Entry[]>(`/audit?limit=${PAGE}${before ? `&before=${before}` : ''}`);
    setDone(page.length < PAGE);
    return page;
  };
  const first = useLoad(async () => { setRows(await fetchPage()); });
  return (
    <section className="panel" aria-labelledby="audit-entries">
      <h2 id="audit-entries">العمليات المسجلة</h2>
      {first.error ? <p className="text-danger">{first.error.message}</p> : (
        <div className="table-scroll">
          <table className="plain-table">
            <thead><tr><th>الوقت</th><th>المستخدم</th><th>الإجراء</th><th>السجل</th><th>التفاصيل</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap">{dateTime(r.created_at)}</td>
                  <td>{r.actor_name || (r.actor_id ? <bdi>{`#${r.actor_id}`}</bdi> : '—')}</td>
                  <td><bdi dir="ltr">{r.action}</bdi></td>
                  <td><bdi dir="ltr">{r.entity}{r.entity_id ? ` #${r.entity_id}` : ''}</bdi></td>
                  <td>
                    {r.before_data || r.after_data ? (
                      <details><summary>عرض</summary><pre dir="ltr">{JSON.stringify({ before: r.before_data ?? undefined, after: r.after_data ?? undefined }, null, 2)}</pre></details>
                    ) : '—'}
                  </td>
                </tr>
              ))}
              {!rows.length && !first.loading && <tr><td colSpan={5}>لا توجد عمليات مسجلة</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {!done && rows.length > 0 && (
        <button type="button" className="btn more" disabled={busy}
          onClick={() => run(async () => { const page = await fetchPage(rows[rows.length - 1].id); setRows((old) => [...old, ...page]); })}>
          عرض المزيد
        </button>
      )}
    </section>
  );
}

function BreakGlass() {
  const [view, setView] = useState<'pending' | 'all'>('pending');
  const list = useLoad(() => api<Access[]>(`/break-glass/events${view === 'pending' ? '?pending=1' : ''}`), view);
  const { busy, run } = useAction();
  const canReview = hasRole(...REVIEWERS);
  const review = (a: Access) => run(async () => {
    const out = await ask({ title: tx('مراجعة الوصول الاستثنائي'), fields: [{ name: 'note', label: tx('ملاحظة المراجعة'), type: 'textarea', maxLength: 1000 }] });
    if (!out) return;
    await api(`/break-glass/events/${a.id}/review`, { note: out.note });
    toast?.success(tx('تم تسجيل المراجعة'));
    await list.reload();
  });
  return (
    <section className="panel" aria-labelledby="audit-access">
      <div className="h2-row">
        <h2 id="audit-access">الوصول الاستثنائي لملفات المرضى</h2>
        <Segmented label="عرض" value={view} options={[['pending', 'بانتظار المراجعة'], ['all', 'الكل']]} onChange={setView} />
      </div>
      {list.error ? <p className="text-danger">{list.error.message}</p> : (
        <div className="table-scroll">
          <table className="plain-table">
            <thead><tr><th>الوقت</th><th>المستخدم</th><th>رقم الملف</th><th>السبب</th><th>المراجعة</th></tr></thead>
            <tbody>
              {(list.data || []).map((a) => (
                <tr key={a.id}>
                  <td className="nowrap">{dateTime(a.startedAt)}</td>
                  <td>{a.userName || '—'}</td>
                  <td><bdi>{a.patientMrn || '—'}</bdi></td>
                  <td>{a.reason}</td>
                  <td>
                    {a.reviewedAt ? <>{dateTime(a.reviewedAt)}{a.reviewNote ? ` · ${a.reviewNote}` : ''}</>
                      : canReview ? <button type="button" className="btn" disabled={busy} onClick={() => review(a)}>تسجيل المراجعة</button> : 'لم تتم'}
                  </td>
                </tr>
              ))}
              {!list.data?.length && !list.loading && <tr><td colSpan={5}>لا توجد حالات</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function Screen() {
  const [chain, setChain] = useState<Chain | null>(null);
  const { busy, run } = useAction();
  return (
    <div className="audit stack">
      <div className="page-header page-header-row">
        <h1 className="page-title">سجل التدقيق</h1>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(async () => setChain(await api<Chain>('/audit/verify')))}>
          التحقق من سلامة السجل
        </button>
      </div>
      {chain && (
        <p role="status" className={chain.ok ? undefined : 'text-danger'}>
          {chain.ok ? <>السجل سليم · عدد السجلات التي تم فحصها: <bdi>{chain.checked}</bdi></>
            : <>السجل غير سليم عند التسلسل <bdi>{chain.brokenSeq}</bdi> · <bdi>{chain.reason}</bdi></>}
        </p>
      )}
      <BreakGlass />
      <Entries />
    </div>
  );
}
