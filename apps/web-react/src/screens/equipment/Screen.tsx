import { useState, type FormEvent } from 'react';
import { can, api, confirmDialog, editRecord, patch, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { date } from '../../lib/format';
import { AddButton, Sheet } from '../../components/Sheet';

type Asset = { id: number; code: string; name: string; category: string; location?: string; nextMaintenanceDate?: string; status: string };
type Maint = { id: number; assetCode?: string; assetName?: string; maintenanceType: string; nextDue?: string; performedAt?: string; notes?: string };

const STATUS: Record<string, string> = { active: 'يعمل', maintenance: 'صيانة', retired: 'خارج الخدمة' };
const TYPES: [string, string][] = [['routine', 'دورية'], ['repair', 'إصلاح'], ['calibration', 'معايرة'], ['inspection', 'فحص']];
const typeLabel = (t: string) => TYPES.find(([k]) => k === t)?.[1] || t;
const today = () => new Date().toISOString().slice(0, 10);

export function Screen() {
  const canManage = can('inventory:manage', 'workorder:manage');
  const { data, error, reload } = useLoad(() => Promise.all([api<Asset[]>('/equipment'), api<Maint[]>('/equipment/maintenance')]));
  const { busy, run } = useAction();
  const [assets, maint] = data || [[], []];
  const [sheet, setSheet] = useState<null | 'asset' | { assetId?: number }>(null);
  const due = assets.filter((a) => a.status !== 'retired' && a.nextMaintenanceDate && a.nextMaintenanceDate.slice(0, 10) <= today()).length;

  const submit = (fn: (f: FormData) => Promise<unknown>, done: string) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => { await fn(f); toast.success(done); form.reset(); setSheet(null); await reload(); });
  };
  const v = (f: FormData, k: string) => String(f.get(k) || '').trim();

  const edit = (a: Asset) => run(async () => {
    const saved = await editRecord({
      title: 'تعديل الجهاز ' + a.code,
      values: a,
      fields: [
        { key: 'name', label: 'الاسم', required: true, maxLength: 200 },
        { key: 'category', label: 'التصنيف', required: true, maxLength: 40 },
        { key: 'location', label: 'الموقع', maxLength: 200 },
        { key: 'status', label: 'الحالة', type: 'select', options: Object.entries(STATUS) },
        { key: 'nextMaintenanceDate', label: 'الصيانة القادمة', type: 'date' }
      ],
      save: (payload) => patch('/equipment/' + a.id, payload)
    });
    if (saved) { toast.success('تم تعديل الجهاز'); await reload(); }
  });
  const remove = (a: Asset) => run(async () => {
    if (!(await confirmDialog('حذف الجهاز', `تأكيد حذف الجهاز ${a.code}؟`, 'حذف'))) return;
    await api('/equipment/' + a.id, null, { method: 'DELETE' });
    toast.success('تم الحذف');
    await reload();
  });

  return (
    <>
      <div className="page-header"><h1 className="page-title">صيانة الأجهزة</h1></div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <section className="stat-grid">
        <div className="stat">الأجهزة<b>{assets.length}</b></div>
        <div className="stat">تعمل<b>{assets.filter((a) => a.status === 'active').length}</b></div>
        <div className="stat">في الصيانة<b>{assets.filter((a) => a.status === 'maintenance').length}</b></div>
        <div className={`stat${due ? ' warn' : ''}`}>صيانة مستحقة<b>{due}</b></div>
      </section>
      <div className="stack">
        <section className="panel">
          <div className="panel-title"><span>الأجهزة</span><div className="title-actions"><button className="btn btn-sm" type="button" onClick={() => void reload()}>تحديث</button>{canManage && <AddButton label="تسجيل جهاز" onClick={() => setSheet('asset')} />}</div></div>
          <div className="table-wrap scroll-y"><table className="plain-table">
            <thead><tr><th>كود</th><th>اسم</th><th>موقع</th><th>صيانة قادمة</th><th>حالة</th><th>إجراءات</th></tr></thead>
            <tbody>{assets.length ? assets.map((a) => {
              const overdue = a.status !== 'retired' && !!a.nextMaintenanceDate && a.nextMaintenanceDate.slice(0, 10) <= today();
              return (
                <tr key={a.id}>
                  <td className="num">{a.code}</td><td>{a.name}</td><td>{a.location || '—'}</td>
                  <td className={`num${overdue ? ' text-danger' : ''}`}>{date(a.nextMaintenanceDate)}</td>
                  <td><span className={`badge${a.status === 'active' ? ' active' : a.status === 'maintenance' ? ' warn' : ''}`}>{STATUS[a.status] || a.status}</span></td>
                  <td className="row-actions">
                    {canManage && a.status !== 'retired' && <button className="btn btn-sm" type="button" onClick={() => setSheet({ assetId: a.id })}>صيانة</button>}
                    {canManage && <button className="btn btn-sm" type="button" onClick={() => void edit(a)}>تعديل</button>}
                    {canManage && <button className="btn btn-sm" type="button" onClick={() => void remove(a)}>حذف</button>}
                  </td>
                </tr>
              );
            }) : <tr><td colSpan={6} className="empty-cell">لا أجهزة مسجلة. أضف أول جهاز من زر «تسجيل جهاز».</td></tr>}</tbody>
          </table></div>
        </section>
        <section className="panel">
          <div className="panel-title"><span>سجل الصيانة</span><AddButton label="تسجيل صيانة" onClick={() => setSheet({})} disabled={!assets.some((a) => a.status !== 'retired')} /></div>
          <div className="table-wrap scroll-y"><table className="plain-table">
            <thead><tr><th>الجهاز</th><th>نوع الصيانة</th><th>الموعد القادم</th><th>التاريخ</th></tr></thead>
            <tbody>{maint.length ? maint.map((m) => (
              <tr key={m.id}><td>{m.assetCode || m.assetName || '—'}</td><td>{typeLabel(m.maintenanceType)}</td><td className="num">{date(m.nextDue)}</td><td className="num">{date(m.performedAt)}</td></tr>
            )) : <tr><td colSpan={4} className="empty">لا سجلات صيانة</td></tr>}</tbody>
          </table></div>
        </section>
      </div>
      <Sheet title="تسجيل جهاز" open={sheet === 'asset'} onClose={() => setSheet(null)}>
        <form onSubmit={submit((f) => api('/equipment', { code: v(f, 'code'), name: v(f, 'name'), category: v(f, 'category') || 'general', location: v(f, 'location') || undefined, nextMaintenanceDate: v(f, 'nextMaintenanceDate') || undefined }), 'تم الحفظ')}>
          <div className="field-row">
            <div className="field"><label htmlFor="eq-code">الكود *</label><input id="eq-code" name="code" required maxLength={40} /></div>
            <div className="field"><label htmlFor="eq-name">الاسم *</label><input id="eq-name" name="name" required maxLength={200} /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="eq-cat">التصنيف</label><input id="eq-cat" name="category" defaultValue="general" maxLength={40} /></div>
            <div className="field"><label htmlFor="eq-loc">الموقع</label><input id="eq-loc" name="location" maxLength={200} /></div>
          </div>
          <div className="field"><label htmlFor="eq-next">موعد الصيانة القادم</label><input id="eq-next" name="nextMaintenanceDate" type="date" /></div>
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ</button><button className="btn" type="button" onClick={() => setSheet(null)}>إلغاء</button></div>
        </form>
      </Sheet>
      <Sheet title="تسجيل صيانة" open={!!sheet && sheet !== 'asset'} onClose={() => setSheet(null)}>
        <form onSubmit={submit((f) => api('/equipment/maintenance', { assetId: Number(v(f, 'assetId')), maintenanceType: v(f, 'maintenanceType'), notes: v(f, 'notes'), nextDue: v(f, 'nextDue') || undefined }), 'تم تسجيل الصيانة')}>
          <div className="field-row">
            <div className="field"><label htmlFor="mt-asset">الجهاز *</label>
              <select id="mt-asset" name="assetId" required defaultValue={typeof sheet === 'object' && sheet?.assetId ? String(sheet.assetId) : ''}>
                <option value="" disabled>اختر الجهاز</option>
                {assets.filter((a) => a.status !== 'retired').map((a) => <option key={a.id} value={a.id}>{`${a.code} — ${a.name}`}</option>)}
              </select></div>
            <div className="field"><label htmlFor="mt-type">النوع</label>
              <select id="mt-type" name="maintenanceType">{TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          </div>
          <div className="field"><label htmlFor="mt-next">الموعد القادم</label><input id="mt-next" name="nextDue" type="date" /></div>
          <div className="field"><label htmlFor="mt-notes">ملاحظات</label><textarea id="mt-notes" name="notes" rows={2} maxLength={1000} /></div>
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>تسجيل</button><button className="btn" type="button" onClick={() => setSheet(null)}>إلغاء</button></div>
        </form>
      </Sheet>
    </>
  );
}
