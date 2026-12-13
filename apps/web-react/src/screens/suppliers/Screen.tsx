import { useEffect, useState, type FormEvent } from 'react';
import { can, api, ask, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { Segmented } from '../../components/Segmented';
import { Orders, Payables } from './Procurement';

type Supplier = { id: number; code: string; tradeName: string; legalName?: string; supplierType?: string; phone?: string; status: string; outstanding?: string };
type Dashboard = { suppliers?: { total?: number; active?: number; pending?: number }; orders?: { pending?: number; value?: string }; expiringDocuments?: number };
type Order = { orderNumber: string; supplierName?: string; status: string; total: string; createdAt: string };
type PurchaseRequest = { requestNumber: string; status: string; createdAt: string };

const LABELS: Record<string, string> = { draft: 'مسودة', pending_review: 'مراجعة', pending_approval: 'اعتماد', active: 'نشط', suspended: 'موقوف', blocked: 'محظور', approved: 'معتمد', sent: 'مرسل', confirmed: 'مؤكد', completed: 'مكتمل', cancelled: 'ملغى', submitted: 'مرسل' };
type Tab = 'directory' | 'orders' | 'payables';
const TABS: Array<[Tab, string]> = [['directory', 'دليل الموردين'], ['orders', 'أوامر الشراء والاستلام'], ['payables', 'المستحقات والدفع']];
const tabFromHash = (): Tab => (TABS.some(([k]) => k === location.hash.slice(1)) ? (location.hash.slice(1) as Tab) : 'directory');
const money = (x: unknown) => Number(x || 0).toFixed(2);
function Badge({ s }: { s: string }) {
  const tone = s === 'active' || s === 'approved' ? 'active' : ['suspended', 'blocked', 'pending_approval'].includes(s) ? 'warn' : 'neutral';
  return <span className={`badge ${tone}`}>{LABELS[s] || s || '—'}</span>;
}

export function Screen() {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [adding, setAdding] = useState(false);
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const pick = (t: Tab) => { setTab(t); history.replaceState(null, '', `#${t}`); };
  const active = useLoad(() => api<Supplier[]>('/suppliers?status=active'));
  useEffect(() => { const t = setTimeout(() => setQuery(q), 350); return () => clearTimeout(t); }, [q]);

  const { data, error, reload } = useLoad(() => Promise.all([
    api<Dashboard>('/suppliers/dashboard'),
    api<Supplier[]>('/suppliers?' + new URLSearchParams({ q: query, status })),
    can('procurement:order', 'procurement:receive', 'procurement:inspect', 'procurement:approve') ? api<Order[]>('/procurement/orders') : Promise.resolve([]),
    can('procurement:request', 'procurement:approve', 'procurement:order') ? api<PurchaseRequest[]>('/procurement/requests') : Promise.resolve([])
  ]), `${query}|${status}`);
  const { busy, run } = useAction();
  const [dash, list, orders, requests] = data || [{} as Dashboard, [], [], []];
  const d = dash.suppliers || {};

  const openSupplier = (id: number) => run(async () => {
    const s = await api<{ tradeName: string; documents: unknown[]; evaluations: unknown[] }>('/suppliers/' + id);
    toast.info(`المورد: ${s.tradeName} | مستندات: ${s.documents.length} | تقييمات: ${s.evaluations.length}`);
  });

  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
    void run(async () => {
      const s = await api<{ tradeName: string }>('/suppliers', {
        code: f.code, tradeName: f.tradeName, legalName: f.legalName, supplierType: f.supplierType, taxId: f.taxId,
        commercialRegister: f.commercialRegister, phone: f.phone, email: f.email, defaultVatRate: Number(f.vat),
        contact: { name: f.contactName, phone: f.contactPhone, email: f.contactEmail }, notes: f.notes
      });
      toast.success(`تم إنشاء المورد ${s.tradeName}`);
      form.reset();
      setAdding(false);
      await reload();
    });
  };

  const quickRequest = () => run(async () => {
    const vals = await ask({ title: 'طلب شراء سريع', saveLabel: 'إنشاء الطلب', fields: [
      { name: 'description', label: 'اسم الصنف أو الخدمة', required: true, maxLength: 300 },
      { name: 'quantity', label: 'الكمية', type: 'number', value: '1' }
    ] });
    if (!vals) return;
    await api('/procurement/requests', { items: [{ description: vals.description, quantity: Number(vals.quantity) || 1 }], reason: 'طلب من شاشة الموردين' });
    toast.success('تم إنشاء طلب الشراء');
    await reload();
  });

  const ops = [
    ...requests.map((x) => ({ type: 'طلب شراء', number: x.requestNumber, supplier: '—', status: x.status, total: '—', date: x.createdAt })),
    ...orders.map((x) => ({ type: 'أمر شراء', number: x.orderNumber, supplier: x.supplierName || '—', status: x.status, total: money(x.total) + ' ج.م', date: x.createdAt }))
  ].slice(0, 30);

  return (
    <>
      <div className="page-header">
        <h1 className="page-title">الموردون والمشتريات</h1>
        <p className="page-subtitle">دليل موحد للموردين، التأهيل، طلبات الشراء وأوامر التوريد.</p>
      </div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <section className="stat-grid">
        {([['إجمالي الموردين', d.total], ['الموردون النشطون', d.active], ['طلبات معلقة', Number(dash.orders?.pending || 0) + Number(d.pending || 0)],
          ['مستندات ستنتهي', dash.expiringDocuments], ['قيمة أوامر الشراء', money(dash.orders?.value) + ' ج.م']] as Array<[string, unknown]>)
          .map(([l, v]) => <div className="stat" key={l}>{l}<b>{data ? String(v ?? 0) : '—'}</b></div>)}
      </section>
      <div className="tabs-row"><Segmented label="أقسام الموردين" value={tab} options={TABS} onChange={pick} /></div>
      {tab === 'orders' && <Orders suppliers={active.data || []} />}
      {tab === 'payables' && <Payables suppliers={active.data || []} />}
      {tab === 'directory' && <>
      <section className="panel">
        <div className="toolbar-row">
          <div className="field" style={{ flex: 1, minWidth: 220 }}><label htmlFor="q">بحث بالكود أو الاسم أو الرقم الضريبي</label><input id="q" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <div className="field"><label htmlFor="status">الحالة</label>
            <select id="status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">كل الحالات</option><option value="active">نشط</option><option value="draft">مسودة</option><option value="pending_review">مراجعة</option><option value="suspended">موقوف</option><option value="blocked">محظور</option>
            </select></div>
          <button className="btn" type="button" onClick={() => void reload()}>تحديث</button>
          {can('supplier:create') && <button className="btn btn-primary" type="button" onClick={() => setAdding(true)}>إضافة مورد</button>}
        </div>
      </section>
      {adding && (
        <section className="panel">
          <div className="panel-title"><span>تسجيل مورد جديد</span></div>
          <form onSubmit={save}>
            <div className="form-grid">
              <div className="field"><label>الكود</label><input name="code" required maxLength={40} /></div>
              <div className="field"><label>الاسم التجاري</label><input name="tradeName" required maxLength={200} /></div>
              <div className="field"><label>الاسم القانوني</label><input name="legalName" maxLength={200} /></div>
              <div className="field"><label>نوع المورد</label><select name="supplierType"><option value="company">شركة</option><option value="individual">فرد</option><option value="manufacturer">مصنع</option><option value="distributor">موزع</option><option value="service_provider">مقدم خدمة</option></select></div>
              <div className="field"><label>الرقم الضريبي</label><input name="taxId" maxLength={60} /></div>
              <div className="field"><label>السجل التجاري</label><input name="commercialRegister" maxLength={80} /></div>
              <div className="field"><label>الهاتف</label><input name="phone" maxLength={40} /></div>
              <div className="field"><label>البريد الإلكتروني</label><input name="email" type="email" maxLength={200} /></div>
              <div className="field"><label>نسبة الضريبة الافتراضية</label><input name="vat" type="number" min={0} max={100} step=".01" defaultValue={14} /></div>
              <div className="field"><label>مسؤول الحساب</label><input name="contactName" maxLength={160} /></div>
              <div className="field"><label>هاتف المسؤول</label><input name="contactPhone" maxLength={40} /></div>
              <div className="field"><label>بريد المسؤول</label><input name="contactEmail" type="email" maxLength={200} /></div>
            </div>
            <div className="field" style={{ marginTop: 12 }}><label>ملاحظات</label><textarea name="notes" /></div>
            <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ المورد</button><button className="btn" type="button" onClick={() => setAdding(false)}>إلغاء</button></div>
          </form>
        </section>
      )}
      <section className="panel">
        <div className="panel-title"><span>دليل الموردين</span><span className="muted">{`${list.length} مورد`}</span></div>
        <div className="table-wrap">
          <table className="plain-table">
            <thead><tr><th>الكود</th><th>المورد</th><th>التصنيف</th><th>الهاتف</th><th>الحالة</th><th>المستحق</th><th>إجراء</th></tr></thead>
            <tbody>
              {!data ? <tr><td colSpan={7}>جارٍ التحميل...</td></tr> : list.length ? list.map((s) => (
                <tr key={s.id}>
                  <td dir="ltr"><strong>{s.code}</strong></td>
                  <td><strong>{s.tradeName}</strong><br /><span className="muted">{s.legalName || ''}</span></td>
                  <td>{s.supplierType || '—'}</td><td dir="ltr">{s.phone || '—'}</td><td><Badge s={s.status} /></td>
                  <td className="num">{`${money(s.outstanding)} ج.م`}</td>
                  <td><button className="btn" type="button" disabled={busy} onClick={() => void openSupplier(s.id)}>فتح الملف</button></td>
                </tr>
              )) : <tr><td colSpan={7}>لا يوجد موردون</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel">
        <div className="panel-title"><span>طلبات وأوامر الشراء</span>{can('procurement:request') && <button className="btn" type="button" disabled={busy} onClick={() => void quickRequest()}>طلب شراء سريع</button>}</div>
        <div className="table-wrap">
          <table className="plain-table">
            <thead><tr><th>النوع</th><th>الرقم</th><th>المورد</th><th>الحالة</th><th>الإجمالي</th><th>التاريخ</th></tr></thead>
            <tbody>
              {!data ? <tr><td colSpan={6}>جارٍ التحميل...</td></tr> : ops.length ? ops.map((x) => (
                <tr key={x.type + x.number}><td>{x.type}</td><td><bdi>{x.number}</bdi></td><td>{x.supplier}</td><td><Badge s={x.status} /></td><td className="num">{x.total}</td><td className="num">{new Date(x.date).toLocaleDateString('ar-EG')}</td></tr>
              )) : <tr><td colSpan={6}>لا توجد عمليات</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      </>}
    </>
  );
}
