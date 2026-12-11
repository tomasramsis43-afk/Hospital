import { useState, type FormEvent } from 'react';
import { api, ask, editRecord, patch, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { AddButton, Sheet } from '../../components/Sheet';

type Indicator = { code: string; records: number; avg_value: string | number };
const SEVERITY: Record<string, [string, string]> = { minor: ['بسيطة', ''], moderate: ['متوسطة', 'warn'], major: ['كبيرة', 'danger'], sentinel: ['جسيمة', 'danger'] };
const INC_STATUS: Record<string, string> = { open: 'مفتوح', investigating: 'قيد التحقيق', resolved: 'مغلق', closed: 'مغلق' };
const CATEGORY: Record<string, string> = { clinical: 'سريري', medication: 'دوائي', fall: 'سقوط', infection: 'عدوى', complaint: 'شكوى', other: 'أخرى' };
type Incident = { id: number; title: string; category: string; severity: string; status: string; description?: string; resolutionNotes?: string };

export function Screen() {
  const { data, error, loading, reload } = useLoad(() => Promise.all([
    api<Indicator[]>('/quality/summary'),
    api<Incident[]>('/quality/incidents')
  ]));
  const { busy, run } = useAction();
  const [summary, incidents] = data || [[], []];
  const [sheet, setSheet] = useState<'indicator' | 'incident' | null>(null);

  const submit = (path: string, body: (f: FormData) => unknown, done: string) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      await api(path, body(f));
      toast.success(done);
      form.reset();
      setSheet(null);
      await reload();
    });
  };
  const text = (f: FormData, k: string) => String(f.get(k) || '').trim();

  const resolve = (x: Incident) => run(async () => {
    const vals = await ask({ title: 'إغلاق الحادثة', saveLabel: 'إغلاق', fields: [{ name: 'notes', label: 'ملاحظات الحل', type: 'textarea', maxLength: 1000 }] });
    if (!vals) return;
    await api('/quality/incidents/' + x.id + '/resolve', { resolutionNotes: vals.notes || '' }, { method: 'POST' });
    toast.success('تم الإغلاق');
    await reload();
  });

  const edit = (x: Incident) => run(async () => {
    const saved = await editRecord({
      title: 'تعديل الحادث #' + x.id,
      values: x,
      fields: [
        { key: 'title', label: 'العنوان', required: true, maxLength: 200, wide: true },
        { key: 'category', label: 'التصنيف', type: 'select', options: [['clinical', 'سريري'], ['medication', 'دوائي'], ['fall', 'سقوط'], ['infection', 'عدوى'], ['complaint', 'شكوى'], ['other', 'أخرى']] },
        { key: 'severity', label: 'الخطورة', type: 'select', options: [['minor', 'بسيط'], ['moderate', 'متوسط'], ['major', 'كبير'], ['sentinel', 'جسيم']] },
        { key: 'description', label: 'الوصف', type: 'textarea' },
        { key: 'resolutionNotes', label: 'ملاحظات الحل', type: 'textarea' }
      ],
      save: (payload) => patch('/quality/incidents/' + x.id, payload)
    });
    if (saved) { toast.success('تم تعديل الحادث'); await reload(); }
  });

  return (
    <>
      <div className="page-header"><h1 className="page-title">الجودة والحوادث</h1></div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <div className="two-col">
        <section className="panel">
          <div className="panel-title"><span>الحوادث</span>
            <div className="title-actions"><button className="btn btn-sm" type="button" onClick={() => void reload()}>تحديث</button><AddButton label="بلاغ حادث" onClick={() => setSheet('incident')} /></div></div>
          <div className="scroll-y">
            <table className="plain-table">
              <thead><tr><th>#</th><th>العنوان</th><th>التصنيف</th><th>الخطورة</th><th>الحالة</th><th></th></tr></thead>
              <tbody>
                {loading && !data ? <tr><td colSpan={6}>جارٍ التحميل…</td></tr> : incidents.length ? incidents.map((x) => (
                  <tr key={x.id}>
                    <td className="num">{x.id}</td><td>{x.title}</td><td>{CATEGORY[x.category] || x.category}</td>
                    <td><span className={`badge ${SEVERITY[x.severity]?.[1] || ''}`}>{SEVERITY[x.severity]?.[0] || x.severity}</span></td>
                    <td>{INC_STATUS[x.status] || x.status}</td>
                    <td className="row-actions">
                      {(x.status === 'open' || x.status === 'investigating') && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void resolve(x)}>إغلاق</button>}
                      <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void edit(x)}>تعديل</button>
                    </td>
                  </tr>
                )) : <tr><td colSpan={6} className="empty-cell">لا حوادث مسجلة.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
        <section className="panel">
          <div className="panel-title"><span>مؤشرات الجودة</span><AddButton label="تسجيل قراءة" onClick={() => setSheet('indicator')} /></div>
          {loading && !data ? <div className="muted">جارٍ التحميل…</div> : summary.length ? (
            <table className="plain-table">
              <thead><tr><th>الكود</th><th>عدد القراءات</th><th>المتوسط</th></tr></thead>
              <tbody>{summary.map((r) => <tr key={r.code}><td><bdi>{r.code}</bdi></td><td className="num">{r.records}</td><td className="num">{r.avg_value}</td></tr>)}</tbody>
            </table>
          ) : <p className="empty-cell">لا مؤشرات بعد. سجّل أول قراءة لمؤشر مثل نسبة العدوى أو زمن الانتظار.</p>}
        </section>
      </div>

      <Sheet title="بلاغ حادث" open={sheet === 'incident'} onClose={() => setSheet(null)}>
        <form onSubmit={submit('/quality/incidents', (f) => ({ title: text(f, 'title'), category: f.get('category'), severity: f.get('severity'), description: f.get('description') || undefined }), 'تم البلاغ')}>
          <div className="field"><label htmlFor="qi-title">العنوان *</label><input id="qi-title" name="title" required /></div>
          <div className="field-row">
            <div className="field"><label htmlFor="qi-cat">التصنيف</label><select id="qi-cat" name="category">{Object.entries(CATEGORY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div className="field"><label htmlFor="qi-sev">الخطورة</label><select id="qi-sev" name="severity">{Object.entries(SEVERITY).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></div>
          </div>
          <div className="field"><label htmlFor="qi-desc">الوصف</label><textarea id="qi-desc" name="description" rows={3} /></div>
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>تسجيل</button><button className="btn" type="button" onClick={() => setSheet(null)}>إلغاء</button></div>
        </form>
      </Sheet>
      <Sheet title="قراءة مؤشر جودة" open={sheet === 'indicator'} onClose={() => setSheet(null)}>
        <form onSubmit={submit('/quality/indicators', (f) => ({ code: text(f, 'code'), name: text(f, 'name'), value: f.get('value'), period: f.get('period'), notes: f.get('notes') || undefined }), 'تم الحفظ')}>
          <div className="field-row">
            <div className="field"><label htmlFor="qn-code">الكود *</label><input id="qn-code" name="code" required /></div>
            <div className="field"><label htmlFor="qn-name">الاسم *</label><input id="qn-name" name="name" required /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="qn-val">القيمة *</label><input id="qn-val" name="value" required inputMode="decimal" /></div>
            <div className="field"><label htmlFor="qn-per">الفترة</label><select id="qn-per" name="period"><option value="monthly">شهري</option><option value="quarterly">ربع سنوي</option><option value="yearly">سنوي</option></select></div>
          </div>
          <div className="field"><label htmlFor="qn-notes">ملاحظات</label><textarea id="qn-notes" name="notes" rows={2} /></div>
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ</button><button className="btn" type="button" onClick={() => setSheet(null)}>إلغاء</button></div>
        </form>
      </Sheet>
    </>
  );
}
