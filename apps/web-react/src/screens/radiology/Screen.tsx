import { useRef, useState } from 'react';
import { api, editRecord, hasRole, patch, print, toast } from '../../lib/legacy';
import { useAction, useListNav, useLive, useLoad } from '../../lib/hooks';
import { dateTime } from '../../lib/format';
import { ExportButtons } from '../../components/ExportButtons';
import { ServicePicker } from '../../components/ServicePicker';

type Order = { id: number; patientId: number; patientName?: string; mrn?: string; visitNumber?: string; status: string; heldInvoiceNumber?: string | null; items?: Array<{ name?: string; modality?: string }> };
type Report = { id: number; modality: string; bodyPart?: string; status: string; findings?: string; impression?: string; recommendation?: string; reportedByName?: string; reportedAt: string };

const MODALITIES: [string, string][] = [['XRAY', 'أشعة سينية'], ['CT', 'مقطعية'], ['MRI', 'رنين مغناطيسي'], ['US', 'سونار'], ['MAMMO', 'ماموجرام']];
const REPORT_STATUS: Record<string, string> = { verified: 'معتمد', final: 'نهائي', draft: 'مسودة' };
const blank = { modality: 'XRAY', bodyPart: '', findings: '', impression: '', recommendation: '' };

export function Screen() {
  const canReport = hasRole('radiology_tech', 'general_manager');
  const { data: orders, error, reload } = useLoad(() => api<Order[]>('/orders/worklist/radiology?status=paid,in_progress'));
  const [selected, setSelected] = useState<Order | null>(null);
  const [form, setForm] = useState(blank);
  const reports = useLoad(() => (selected ? api<Report[]>(`/patients/${selected.patientId}/radiology-reports?limit=10`) : Promise.resolve([] as Report[])), String(selected?.id ?? ''));
  const { busy, run } = useAction();
  const listRef = useRef<HTMLDivElement>(null);
  useListNav(listRef, `${orders?.length}|${selected?.id}`);
  useLive(['radiology', 'billing', 'orders'], () => void reload());

  const choose = (o: Order) => {
    setSelected(o);
    const items = o.items || [];
    setForm({ ...blank, modality: items.map((i) => i.modality).find(Boolean) || 'XRAY', bodyPart: items.map((i) => i.name).filter(Boolean).join('، ') });
  };
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const save = (finalize: boolean) => run(async () => {
    if (!selected) throw new Error('اختر طلباً أولاً');
    if (finalize && !form.impression.trim()) throw new Error('أدخل الانطباع التشخيصي لاعتماد التقرير');
    await api('/radiology/reports', { orderId: selected.id, modality: form.modality, bodyPart: form.bodyPart.trim(), findings: form.findings.trim(), impression: form.impression.trim(), recommendation: form.recommendation.trim(), finalize });
    toast.success(finalize ? `تم اعتماد التقرير وإكمال الطلب${selected?.heldInvoiceNumber ? ` — لا تنسَ «إرسال الفاتورة للخزنة»` : ''}` : 'تم حفظ المسودة');
    await Promise.all([reload(), reports.reload()]);
  });
  // Reception sent this request before payment: radiology sends its invoice to the treasury when the service is done
  // More X-rays for the same patient: a new invoice that goes to the treasury
  const [picking, setPicking] = useState(false);
  const addServices = async (serviceIds: number[]) => {
    if (!selected) return;
    const res = await api<{ invoice: { invoiceNumber: string } }>(`/radiology/orders/${selected.id}/add-services`, { items: serviceIds.map((serviceId) => ({ serviceId, quantity: 1 })) });
    setPicking(false);
    toast.success(`أُرسلت الفاتورة ${res.invoice.invoiceNumber} للخزنة`);
    await reload();
  };
  const sendToCashier = () => run(async () => {
    if (!selected) return;
    const res = await api<{ invoiceNumber: string }>(`/orders/${selected.id}/send-to-cashier`, {});
    toast.success(`أُرسلت الفاتورة ${res.invoiceNumber} للخزنة`);
    setSelected((o) => (o ? { ...o, heldInvoiceNumber: null } : o));
    await reload();
  });
  const verify = (r: Report) => run(async () => {
    await api(`/radiology/reports/${r.id}/verify`, {});
    toast.success('تم اعتماد التقرير');
    await reports.reload();
  });
  const edit = (r: Report) => run(async () => {
    const done = await editRecord({
      title: 'تعديل تقرير الأشعة', values: r,
      fields: [
        { key: 'bodyPart', label: 'المنطقة', maxLength: 80 },
        { key: 'findings', label: 'الوصف', type: 'textarea' },
        { key: 'impression', label: 'الانطباع', type: 'textarea' },
        { key: 'recommendation', label: 'التوصية', type: 'textarea' }
      ],
      save: (payload) => patch(`/radiology/reports/${r.id}`, payload)
    });
    if (done) { toast.success('تم تعديل التقرير'); await reports.reload(); }
  });
  const printReport = (r?: Report) => {
    if (!r) { toast.error('لا يوجد تقرير للطباعة'); return; }
    try { print('printRadiologyReport', r, selected, null); } catch (e) { toast.error((e as Error).message); }
  };

  return (
    <>
      <div className="page-header"><h1 className="page-title">الأشعة</h1></div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <div className="ld rad-grid">
        <section className="panel">
          <div className="panel-title"><span>طلبات الأشعة</span>
            <ExportButtons title="طلبات الأشعة" rows={orders} columns={[
              { label: 'المريض', value: (o) => o.patientName }, { label: 'الرقم الطبي', value: (o) => o.mrn }, { label: 'الزيارة', value: (o) => o.visitNumber },
              { label: 'الفحوص', value: (o) => (o.items || []).map((i) => i.name).filter(Boolean).join('، ') },
              { label: 'الجهاز', value: (o) => (o.items || []).map((i) => MODALITIES.find(([k]) => k === i.modality)?.[1] || i.modality).filter(Boolean).join('، ') }
            ]} /><button className="btn btn-sm" type="button" onClick={() => void reload()}>تحديث</button></div>
          <div ref={listRef}>
            {!orders ? <div className="muted">جارٍ التحميل…</div> : orders.length ? orders.map((o) => (
              <div key={o.id} className={`order-row ld-row${selected?.id === o.id ? ' active' : ''}`} onClick={() => choose(o)} onKeyDown={(e) => { if (e.key === 'Enter') choose(o); }}>
                <div className="name">{`${o.patientName || ''} · ${o.mrn || ''}`}</div>
                <div className="meta">{`${(o.items || []).map((i) => i.name).filter(Boolean).join('، ') || 'أشعة'} · ${o.visitNumber || ''}`}</div>
                <span className={`badge badge-${o.status}`}>{o.heldInvoiceNumber ? 'قبل السداد' : o.status === 'paid' ? 'مدفوع' : 'جارٍ'}</span>
              </div>
            )) : <div className="muted">لا توجد طلبات أشعة</div>}
          </div>
        </section>

        <div className="ld-detail">
          {!selected ? (
            <section className="panel rad-empty">
              <div className="empty-state">
                <svg className="empty-icon" viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="12" cy="12" r="4" /></svg>
                <p className="empty-title">{orders?.length ? 'اختر طلب أشعة من القائمة' : 'لا توجد طلبات أشعة الآن'}</p>
                <p className="empty-hint">{orders?.length ? 'افتح الطلب لكتابة التقرير ورفع الصور واعتماد النتيجة.' : 'تظهر الطلبات هنا عند طلبها من الاستقبال أو الطبيب. بعد عمل الأشعة اضغط «إرسال الفاتورة للخزنة».'}</p>
              </div>
            </section>
          ) : (
            <>
              <section className="panel">
                <div className="panel-title"><span>{`${selected.patientName} · ${selected.visitNumber}`}</span>
                  {canReport && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => setPicking(true)}>إضافة خدمة أشعة (مطالبة جديدة للخزنة)</button>}</div>
                <ServicePicker open={picking} title="إضافة خدمة أشعة للطلب" category="radiology" noun="خدمة" onClose={() => setPicking(false)} onSend={addServices} />
                <div className="field-row">
                  <div className="field"><label htmlFor="r-mod">نوع الأشعة</label>
                    <select id="r-mod" value={form.modality} onChange={set('modality')}>{MODALITIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
                  <div className="field"><label htmlFor="r-part">منطقة التصوير</label><input id="r-part" value={form.bodyPart} onChange={set('bodyPart')} maxLength={80} /></div>
                </div>
                <div className="field"><label htmlFor="r-find">الوصف</label><textarea id="r-find" rows={4} value={form.findings} onChange={set('findings')} /></div>
                <div className="field"><label htmlFor="r-imp">الانطباع التشخيصي</label><textarea id="r-imp" rows={3} value={form.impression} onChange={set('impression')} /></div>
                <div className="field"><label htmlFor="r-rec">التوصية</label><input id="r-rec" value={form.recommendation} onChange={set('recommendation')} /></div>
                <div className="actions">
                  <button className="btn" type="button" disabled={busy || !canReport} onClick={() => void save(false)}>حفظ كمسودة</button>
                  <button className="btn btn-primary" type="button" disabled={busy || !canReport} onClick={() => void save(true)}>اعتماد التقرير</button>
                  {selected.heldInvoiceNumber && canReport && (
                    <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void sendToCashier()}>إرسال الفاتورة للخزنة</button>
                  )}
                </div>
                {selected.heldInvoiceNumber && <p className="muted">{`الفاتورة ${selected.heldInvoiceNumber} لم تُرسل للخزنة بعد: اضغط «إرسال الفاتورة للخزنة». تقدر تضيف خدمات وتكتب التقرير بعدها عادي.`}</p>}
              </section>
              <section className="panel">
                <div className="panel-title"><span>تقارير المريض</span>
                  <ExportButtons title="تقارير الأشعة" subtitle={`${selected.patientName || ''} · ${selected.mrn || ''}`} rows={reports.data} columns={[
                    { label: 'التاريخ', value: (r) => dateTime(r.reportedAt) }, { label: 'الجهاز', value: (r) => MODALITIES.find(([k]) => k === r.modality)?.[1] || r.modality },
                    { label: 'المنطقة', value: (r) => r.bodyPart }, { label: 'النتائج', value: (r) => r.findings }, { label: 'الانطباع', value: (r) => r.impression },
                    { label: 'التوصية', value: (r) => r.recommendation }, { label: 'الطبيب', value: (r) => r.reportedByName },
                    { label: 'الحالة', tr: true, value: (r) => REPORT_STATUS[r.status] || r.status }
                  ]} /><button className="btn btn-sm" type="button" onClick={() => printReport(reports.data?.[0])}>طباعة آخر تقرير</button></div>
                {(reports.data || []).length ? reports.data!.map((r) => (
                  <div className="report" key={r.id}>
                    <div className="head">
                      <strong>{`${r.modality}${r.bodyPart ? ` · ${r.bodyPart}` : ''}`}</strong>
                      <span className="row-actions">
                        <span className={`badge badge-${r.status}`}>{REPORT_STATUS[r.status] || r.status}</span>
                        <button className="btn btn-sm" type="button" onClick={() => printReport(r)}>طباعة</button>
                        {r.status === 'final' && canReport && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void verify(r)}>اعتماد</button>}
                        {r.status !== 'verified' && canReport && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void edit(r)}>تعديل</button>}
                      </span>
                    </div>
                    {r.impression && <div>{`الانطباع: ${r.impression}`}</div>}
                    {r.findings && <div className="muted">{r.findings}</div>}
                    <div className="muted">{`${r.reportedByName || ''} · ${dateTime(r.reportedAt)}`}</div>
                  </div>
                )) : <div className="muted">لا توجد تقارير سابقة</div>}
              </section>
            </>
          )}
        </div>
      </div>
    </>
  );
}
