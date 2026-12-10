import { useEffect, type ReactNode } from 'react';
import { api, fmt, user } from '../../lib/legacy';
import { useLive, useLoad } from '../../lib/hooks';

const LONG_WAIT_MIN = 30;
type Fact = [string, string, string?, string?];
type Workspace = { sections: string[] } & Record<string, unknown>;
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const minsSince = (v?: string) => (v ? (Date.now() - +new Date(v)) / 60000 : 0);

function Panel({ title, wide, link, linkText, children }: { title: string; wide?: boolean; link?: string; linkText?: string; children?: ReactNode }) {
  return (
    <section className={`panel${wide ? ' wide' : ''}`}>
      <div className="section-head"><h2>{title}</h2>{link && <a className="btn" href={link}>{linkText || 'فتح'}</a>}</div>
      {children}
    </section>
  );
}
function Facts({ items }: { items: Fact[] }) {
  return (
    <div className="facts count-row">
      {items.map(([label, value, note, cls]) => (
        <div className="fact" key={label}>
          <div className="fact-label">{label}</div>
          <div className={`fact-value${cls ? ' ' + cls : ''}`}>{value}</div>
          {note && <div className="fact-note">{note}</div>}
        </div>
      ))}
    </div>
  );
}
function Bars<R>({ rows, value, label, format, title }: { rows: R[]; value(r: R): number; label(r: R): string; format(r: R): string; title(r: R): string }) {
  if (!rows.length) return <p className="empty">لا بيانات اليوم بعد</p>;
  const max = Math.max(...rows.map(value), 1);
  return (
    <ul className="bars">{rows.map((r, i) => (
      <li className="bar-row" key={i} title={title(r)}>
        <span className="bar-label">{label(r)}</span>
        <div className="bar-track"><div className="bar-fill" style={{ inlineSize: `${((value(r) / max) * 100).toFixed(1)}%` }} /></div>
        <span className="bar-value">{format(r)}</span>
      </li>
    ))}</ul>
  );
}
function KV({ rows }: { rows: Array<[string, string]> }) {
  if (!rows.length) return null;
  return <dl className="kv kv-gap">{rows.map(([k, v], i) => <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

const RENDER: Record<string, (d: Any) => ReactNode> = {
  management: (d) => {
    const f = fmt();
    const occ = d.beds ? Math.round((d.occupied / d.beds) * 100) : 0;
    return (
      <>
        <Panel title="المستشفى الآن" wide link="../dashboard/" linkText="لوحة القيادة">
          <Facts items={[
            ['زيارات اليوم', f.num(d.visits)],
            ['في الانتظار الآن', f.num(d.waiting), d.avgWaitMinutes != null ? `متوسط الانتظار ${d.avgWaitMinutes} د` : '', d.avgWaitMinutes > LONG_WAIT_MIN ? 'danger' : ''],
            ['المحصّل اليوم', f.money(d.collected), `من ${f.money(d.billed)} مفوتر`],
            ['مستحقات لم تُحصّل', f.money(d.receivable)],
            ['إشغال الأسرّة', `${occ}%`, `${d.occupied} من ${d.beds} سرير`],
            ['الطوارئ', f.num(d.erActive), 'حالة مفتوحة']
          ]} />
        </Panel>
        <Panel title="الانتظار في العيادات الآن">
          <Bars rows={d.queues as Any[]} value={(r) => r.waiting} label={(r) => r.name} format={(r) => `${r.waiting} · ${f.ago(r.oldest)}`} title={(r) => `${r.name}: ${r.waiting} في الانتظار، أقدمهم منذ ${f.ago(r.oldest)}`} />
        </Panel>
        <Panel title="الإيراد حسب التخصص اليوم" link="../reports/" linkText="التقارير">
          <Bars rows={(d.bySpecialty as Any[]).filter((r) => r.revenue > 0)} value={(r) => r.revenue} label={(r) => r.name} format={(r) => f.money(r.revenue)} title={(r) => `${r.name}: ${f.money(r.revenue)} · ${r.visits} زيارة`} />
        </Panel>
      </>
    );
  },
  clinic: (d) => {
    const f = fmt();
    return (
      <>
        <Panel title="قائمة انتظاري" link="../doctor/" linkText="فتح العيادة">
          <Facts items={[['في الانتظار', f.num(d.waiting.length)], ['تم الكشف اليوم', f.num(d.seenToday)], ['نتائج حرجة لمرضاي', f.num(d.critical.length), 'آخر 48 ساعة', d.critical.length ? 'danger' : '']]} />
          {!d.waiting.length && <p className="empty">لا مرضى في انتظارك الآن</p>}
          {(d.waiting as Any[]).map((w, i) => (
            <a className="row-link" key={i} href={`../patient-file/?id=${w.patientId}`}>
              <span className={`qnum${w.called ? ' called' : ''}`}>{w.queueNumber ?? '—'}</span>
              <div>
                <div className="row-title">{w.name}</div>
                <div className="row-sub">{[w.called ? 'تم النداء' : null, w.specialty, w.allergies.length ? 'حساسية: ' + w.allergies.join('، ') : null].filter(Boolean).join(' · ')}</div>
              </div>
              <span className={`wait${minsSince(w.since) > LONG_WAIT_MIN ? ' long' : ''}`}>{f.ago(w.since)}</span>
            </a>
          ))}
        </Panel>
        {d.critical.length > 0 && (
          <Panel title="نتائج حرجة">
            {(d.critical as Any[]).map((r, i) => (
              <a className="row-link" key={i} href={`../patient-file/?id=${r.patientId}`}>
                <span className="qnum critical">!</span>
                <div><div className="row-title">{r.name}</div><div className="row-sub">{r.tests.join(' · ')}</div></div>
                <span className="row-sub">{f.relative(r.at)}</span>
              </a>
            ))}
          </Panel>
        )}
      </>
    );
  },
  cashier: (d) => {
    const f = fmt();
    const rows: Array<[string, string]> = d.shift
      ? [['ورديتي', `مفتوحة منذ ${f.time(d.shift.since)}`], ['رصيد الافتتاح', f.money(d.shift.opening)], ['المحصّل في الوردية', f.money(d.shift.collected)], ['المردود', f.money(d.shift.refunded)]]
      : [['ورديتي', 'لا توجد وردية مفتوحة']];
    return (
      <Panel title="الخزينة" link="../cashier/" linkText="فتح الخزينة">
        <Facts items={[['طلبات بانتظار التحصيل', f.num(d.pending), d.oldestSince ? `أقدمها منذ ${f.ago(d.oldestSince)}` : 'لا طلبات', d.oldestSince && minsSince(d.oldestSince) > 15 ? 'danger' : ''], ['قيمة المطلوب', f.money(d.pendingAmount)]]} />
        <KV rows={rows} />
      </Panel>
    );
  },
  lab: (d) => {
    const f = fmt();
    return (
      <Panel title="المعمل" link="../lab/" linkText="فتح المعمل">
        <Facts items={[['بانتظار سحب العينة', f.num(d.awaitingSample), d.oldestSince ? `أقدم طلب منذ ${f.ago(d.oldestSince)}` : ''], ['قيد التحليل', f.num(d.inProgress)], ['بانتظار الاعتماد', f.num(d.toVerify), '', d.toVerify ? 'danger' : '']]} />
      </Panel>
    );
  },
  stock: (d) => {
    const f = fmt();
    const rows: Array<[string, string]> = [
      ...(d.low as Any[]).slice(0, 5).map((i): [string, string] => [i.name, `${f.num(i.quantity)} / ${f.num(i.min)} ${i.unit || ''}`]),
      ...(d.expiring as Any[]).slice(0, 5).map((l): [string, string] => [`${l.name} · ${l.lot}`, f.date(l.expiry)])
    ];
    return (
      <Panel title="المخزون" link="../inventory/" linkText="فتح المخازن">
        <Facts items={[['أصناف تحت حد الطلب', f.num(d.low.length), '', d.low.length ? 'danger' : ''], ['تشغيلات تنتهي خلال 60 يوماً', f.num(d.expiring.length)]]} />
        <KV rows={rows} />
      </Panel>
    );
  },
  hr: (d) => {
    const f = fmt();
    return (
      <Panel title="الموارد البشرية" link="../hr/" linkText="فتح الموارد البشرية">
        <Facts items={[['طلبات إجازة', f.num(d.leaves)], ['سلف بانتظار الاعتماد', f.num(d.loans)], ['سلف بانتظار الصرف', f.num(d.loansToPay)], ['مسيرات مسودة', f.num(d.payrollDrafts)]]} />
      </Panel>
    );
  },
  approvals: (d) => (
    <Panel title="الاعتمادات" link="../approvals/" linkText="فتح الاعتمادات">
      <Facts items={[['طلبات بانتظار قرارك', fmt().num(d.pending), '', d.pending ? 'danger' : '']]} />
    </Panel>
  )
};

export function Screen() {
  const { data, error, reload, loading } = useLoad(async () => ({ ws: await api<Workspace>('/home/workspace'), at: new Date() }));
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) void reload(); }, 30000);
    return () => clearInterval(t);
  }, [reload]);
  useLive(['queue', 'billing', 'lab', 'stock', 'er', 'beds', 'appointments'], () => void reload());

  const ws = data?.ws;
  const panels = (ws?.sections || []).map((key) => {
    const part = ws![key] as Any | undefined;
    if (part?.error) return <Panel key={key} title={key}><p className="empty">تعذر تحميل هذا القسم</p></Panel>;
    const render = RENDER[key] as ((d: Any) => ReactNode) | undefined;
    return render && part ? <div className="contents" key={key}>{render(part)}</div> : null;
  }).filter(Boolean);

  return (
    <div className="home">
      <div className="head">
        <div>
          <h1>{user()?.fullName || 'مساحة عملي'}</h1>
          <p>{fmt().date(new Date(), { weekday: 'long', month: 'long' })}</p>
        </div>
        <span className="updated" role="status">{error ? error.message : data ? `آخر تحديث ${fmt().time(data.at)}` : ''}</span>
      </div>
      <div className="grid" aria-busy={loading}>
        {ws && (panels.length ? panels : (
          <Panel title="لا مهام معلّقة"><p className="empty">استخدم شريط التنقل بالأسفل أو Ctrl+/ للوصول لأي قسم.</p></Panel>
        ))}
      </div>
    </div>
  );
}
