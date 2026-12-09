import type { FormEvent } from 'react';
import { api, ask, editRecord, patch, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';

type Indicator = { code: string; records: number; avg_value: string | number };
type Incident = { id: number; title: string; category: string; severity: string; status: string; description?: string; resolutionNotes?: string };

export function Screen() {
  const { data, error, loading, reload } = useLoad(() => Promise.all([
    api<Indicator[]>('/quality/summary'),
    api<Incident[]>('/quality/incidents')
  ]));
  const { busy, run } = useAction();
  const [summary, incidents] = data || [[], []];

  const submit = (path: string, body: (f: FormData) => unknown, done: string) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      await api(path, body(f));
      toast.success(done);
      form.reset();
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
        <div className="stack">
          <section className="panel">
            <div className="panel-title"><span>مؤشر جودة</span></div>
            <form onSubmit={submit('/quality/indicators', (f) => ({ code: text(f, 'code'), name: text(f, 'name'), value: f.get('value'), period: f.get('period'), notes: f.get('notes') || undefined }), 'تم الحفظ')}>
              <div className="field-row">
                <div className="field"><label>الكود *</label><input name="code" required /></div>
                <div className="field"><label>الاسم *</label><input name="name" required /></div>
              </div>
              <div className="field-row">
                <div className="field"><label>القيمة *</label><input name="value" required inputMode="decimal" /></div>
                <div className="field"><label>الفترة</label><select name="period"><option value="monthly">شهري</option><option value="quarterly">ربع سنوي</option><option value="yearly">سنوي</option></select></div>
              </div>
              <div className="field"><label>ملاحظات</label><textarea name="notes" rows={2} /></div>
              <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ</button></div>
            </form>
          </section>
          <section className="panel">
            <div className="panel-title"><span>بلاغ حادث</span></div>
            <form onSubmit={submit('/quality/incidents', (f) => ({ title: text(f, 'title'), category: f.get('category'), severity: f.get('severity'), description: f.get('description') || undefined }), 'تم البلاغ')}>
              <div className="field"><label>العنوان *</label><input name="title" required /></div>
              <div className="field-row">
                <div className="field"><label>التصنيف</label><select name="category"><option value="clinical">سريري</option><option value="medication">دواء</option><option value="fall">سقوط</option><option value="infection">عدوى</option><option value="complaint">شكوى</option><option value="other">أخرى</option></select></div>
                <div className="field"><label>الخطورة</label><select name="severity"><option value="minor">بسيطة</option><option value="moderate">متوسطة</option><option value="major">كبيرة</option><option value="sentinel">حارس</option></select></div>
              </div>
              <div className="field"><label>الوصف</label><textarea name="description" rows={2} /></div>
              <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>تسجيل</button></div>
            </form>
          </section>
        </div>
        <div className="stack">
          <section className="panel">
            <div className="panel-title"><span>ملخص المؤشرات</span><button className="btn" type="button" onClick={() => void reload()}>تحديث</button></div>
            {loading && !data ? <div className="muted">جارٍ التحميل…</div> : summary.length ? (
              <table className="plain-table">
                <thead><tr><th>كود</th><th>عدد</th><th>متوسط</th></tr></thead>
                <tbody>{summary.map((r) => <tr key={r.code}><td><bdi>{r.code}</bdi></td><td className="num">{r.records}</td><td className="num">{r.avg_value}</td></tr>)}</tbody>
              </table>
            ) : <div className="muted">لا مؤشرات</div>}
          </section>
          <section className="panel">
            <div className="panel-title"><span>الحوادث</span></div>
            <div className="scroll-y">
              <table className="plain-table">
                <thead><tr><th>#</th><th>العنوان</th><th>خطورة</th><th>حالة</th><th></th></tr></thead>
                <tbody>
                  {incidents.length ? incidents.map((x) => (
                    <tr key={x.id}>
                      <td className="num">{x.id}</td><td>{x.title}</td><td>{x.severity}</td><td>{x.status}</td>
                      <td><div className="row-actions">
                        {(x.status === 'open' || x.status === 'investigating') && <button className="btn" type="button" disabled={busy} onClick={() => void resolve(x)}>إغلاق</button>}
                        <button className="btn" type="button" disabled={busy} onClick={() => void edit(x)}>تعديل</button>
                      </div></td>
                    </tr>
                  )) : <tr><td colSpan={5} style={{ textAlign: 'center' }}>لا حوادث</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
