import type { FormEvent } from 'react';
import { api, confirmDialog, editRecord, notice, patch, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';

type Department = { id: number; code: string; nameAr: string; nameEn?: string; isActive: boolean; assignedUsers?: number };
type Role = { id: number; code: string; nameAr: string; permissions?: string[] };
type Assignment = { id: number; fullName: string; username: string; departmentName: string; startsAt: string; endsAt?: string | null; status: string };

export function Screen() {
  const { data, error, loading, reload } = useLoad(() => Promise.all([
    api<Department[]>('/organization/departments'),
    api<Role[]>('/organization/roles'),
    api<Assignment[]>('/organization/assignments')
  ]));
  const { busy, run } = useAction();
  const [departments, roles, assignments] = data || [[], [], []];
  const waiting = loading && !data;

  const editDepartment = (d: Department) => run(async () => {
    try {
      const saved = await editRecord({
        title: 'تعديل القسم ' + d.code,
        values: d,
        fields: [
          { key: 'nameAr', label: 'الاسم بالعربية', required: true, maxLength: 160 },
          { key: 'nameEn', label: 'الاسم بالإنجليزية', maxLength: 160 },
          { key: 'isActive', label: 'القسم فعّال', type: 'checkbox', wide: true }
        ],
        save: (payload) => patch('/organization/departments/' + d.id, payload)
      });
      if (saved) await reload();
    } catch (e) { await notice('تنبيه', (e as Error).message); }
  });

  const endAssignment = (a: Assignment) => run(async () => {
    if (!(await confirmDialog('إنهاء التكليف', 'إنهاء التكليف الآن؟', 'إنهاء'))) return;
    await api(`/organization/assignments/${a.id}/end`, {}, { method: 'POST' });
    toast.success('تم إنهاء التكليف');
    await reload();
  });

  const addAssignment = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      await api('/organization/assignments', {
        userId: Number(f.get('userId')),
        departmentId: Number(f.get('departmentId')),
        startsAt: f.get('startsAt') || undefined,
        endsAt: f.get('endsAt') || undefined,
        isPrimary: f.get('isPrimary') === 'on'
      });
      form.reset();
      toast.success('تم حفظ التكليف');
      await reload();
    });
  };

  return (
    <>
      <div className="page-header"><h1 className="page-title">الهيكل التنظيمي</h1></div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <section className="org-grid">
        <article className="panel">
          <div className="panel-title"><span>الأقسام</span></div>
          <ul className="org-list">
            {waiting ? <li>جارٍ التحميل…</li> : departments.length ? departments.map((d) => (
              <li key={d.id}>
                <span>{d.nameAr}<small><bdi>{d.code}</bdi></small></span>
                <b className="num">{d.assignedUsers || 0}</b>
                <button className="btn" type="button" disabled={busy} onClick={() => void editDepartment(d)}>تعديل</button>
              </li>
            )) : <li>لا توجد أقسام</li>}
          </ul>
        </article>
        <article className="panel">
          <div className="panel-title"><span>الأدوار الديناميكية</span></div>
          <ul className="org-list">
            {waiting ? <li>جارٍ التحميل…</li> : roles.length ? roles.map((r) => (
              <li key={r.id}><span>{r.nameAr}<small><bdi>{r.code}</bdi></small></span><b className="num">{(r.permissions || []).length}</b></li>
            )) : <li>لا توجد أدوار</li>}
          </ul>
        </article>
      </section>

      <section className="panel">
        <div className="panel-title">
          <span>التكليفات الحالية<small className="muted" style={{ display: 'block', fontWeight: 400 }}>تنتهي تلقائياً بعد تاريخ النهاية ولا تمنح وصولاً دائماً.</small></span>
          <button className="btn" type="button" onClick={() => void reload()}>تحديث</button>
        </div>
        <div className="table-wrap">
          <table className="data-table assignment-table">
            <thead><tr><th>الموظف</th><th>القسم</th><th>البداية</th><th>النهاية</th><th>الحالة</th><th></th></tr></thead>
            <tbody>
              {waiting ? <tr><td colSpan={6}>جارٍ التحميل…</td></tr> : assignments.length ? assignments.map((a) => (
                <tr key={a.id}>
                  <td>{a.fullName}<br /><small className="muted"><bdi>{a.username}</bdi></small></td>
                  <td>{a.departmentName}</td>
                  <td className="num">{String(a.startsAt).slice(0, 10)}</td>
                  <td className="num">{a.endsAt ? String(a.endsAt).slice(0, 10) : 'مفتوح'}</td>
                  <td>{a.status}</td>
                  <td><button className="btn btn-danger" type="button" disabled={busy} onClick={() => void endAssignment(a)}>إنهاء</button></td>
                </tr>
              )) : <tr><td colSpan={6}>لا توجد تكليفات فعالة</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <div className="panel-title"><span>إضافة تكليف قسم</span></div>
        <form className="org-form" onSubmit={addAssignment}>
          <label>معرف المستخدم<input name="userId" type="number" min={1} required /></label>
          <label>معرف القسم<input name="departmentId" type="number" min={1} required /></label>
          <label>يبدأ في<input name="startsAt" type="date" /></label>
          <label>ينتهي في<input name="endsAt" type="date" /></label>
          <label className="checkbox"><input name="isPrimary" type="checkbox" /> القسم الأساسي</label>
          <button className="btn btn-primary" type="submit" disabled={busy}>حفظ التكليف</button>
        </form>
      </section>
    </>
  );
}
