import type { FormEvent } from 'react';
import { api, editRecord, patch, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';

type Unit = { id: number; bloodType: string; volumeMl: number; expiryDate?: string; donorId?: string; status: string };
const TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

export function Screen() {
  const { data, error, loading, reload } = useLoad(() => Promise.all([
    api<Record<string, number>>('/blood/summary'),
    api<Unit[]>('/blood/units')
  ]));
  const { busy, run } = useAction();
  const [summary, units] = data || [{}, []];

  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      await api('/blood/units', {
        bloodType: f.get('bloodType'),
        volumeMl: Number(f.get('volumeMl') || 450),
        expiryDate: f.get('expiryDate'),
        donorId: f.get('donorId') || undefined
      });
      toast.success('تمت الإضافة');
      form.reset();
      await reload();
    });
  };

  const issue = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      await api('/blood/issue', { unitId: Number(f.get('unitId')), patientId: Number(f.get('patientId')) });
      toast.success('تم الصرف');
      form.reset();
      await reload();
    });
  };

  const edit = (u: Unit) => run(async () => {
    const saved = await editRecord({
      title: 'تعديل وحدة الدم #' + u.id,
      values: u,
      fields: [
        { key: 'bloodType', label: 'الفصيلة', type: 'select', options: TYPES.map((b) => [b, b]) },
        { key: 'volumeMl', label: 'الحجم (مل)', type: 'number', min: 1, max: 600 },
        { key: 'expiryDate', label: 'تاريخ الصلاحية', type: 'date', required: true },
        { key: 'donorId', label: 'رقم المتبرع', maxLength: 80 }
      ],
      save: (payload) => patch('/blood/units/' + u.id, payload)
    });
    if (saved) { toast.success('تم تعديل الوحدة'); await reload(); }
  });

  return (
    <>
      <div className="page-header"><h1 className="page-title">بنك الدم</h1></div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <div className="summary-grid">
        {Object.entries(summary).map(([k, v]) => <div className="sum-card" key={k}><span><bdi>{k}</bdi></span><strong>{v}</strong></div>)}
      </div>
      <div className="two-col">
        <div className="stack">
          <section className="panel">
            <div className="panel-title"><span>إضافة وحدة</span></div>
            <form onSubmit={add}>
              <div className="field-row">
                <div className="field"><label>الفصيلة *</label><select name="bloodType" data-no-search>{TYPES.map((t) => <option key={t}>{t}</option>)}</select></div>
                <div className="field"><label>الحجم</label><input name="volumeMl" type="number" defaultValue={450} min={50} max={600} /></div>
              </div>
              <div className="field-row">
                <div className="field"><label>الصلاحية *</label><input name="expiryDate" type="date" required /></div>
                <div className="field"><label>المتبرع</label><input name="donorId" /></div>
              </div>
              <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ</button></div>
            </form>
          </section>
          <section className="panel">
            <div className="panel-title"><span>صرف لمريض</span></div>
            <form onSubmit={issue}>
              <div className="field-row">
                <div className="field"><label>معرّف الوحدة *</label><input name="unitId" required inputMode="numeric" /></div>
                <div className="field"><label>معرّف المريض *</label><input name="patientId" required inputMode="numeric" /></div>
              </div>
              <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>صرف</button></div>
            </form>
          </section>
        </div>
        <section className="panel">
          <div className="panel-title"><span>الوحدات</span><button className="btn" type="button" onClick={() => void reload()}>تحديث</button></div>
          <div className="scroll-y">
            <table className="plain-table">
              <thead><tr><th>#</th><th>فصيلة</th><th>حجم</th><th>صلاحية</th><th>حالة</th><th></th></tr></thead>
              <tbody>
                {loading && !data ? <tr><td colSpan={6}>جارٍ التحميل…</td></tr>
                  : units.length ? units.map((u) => (
                    <tr key={u.id}>
                      <td className="num">{u.id}</td><td><bdi>{u.bloodType}</bdi></td><td className="num">{u.volumeMl}</td>
                      <td className="num">{u.expiryDate ? String(u.expiryDate).slice(0, 10) : '—'}</td><td>{u.status}</td>
                      <td>{u.status === 'available' && <button className="btn" type="button" disabled={busy} onClick={() => void edit(u)}>تعديل</button>}</td>
                    </tr>
                  )) : <tr><td colSpan={6} style={{ textAlign: 'center' }}>لا وحدات</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
