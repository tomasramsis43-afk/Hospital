import { useState, type FormEvent } from 'react';
import { can, api, confirmDialog, editRecord, patch, toast } from '../../lib/legacy';
import { useAction } from '../../lib/hooks';
import { byText, deptOptions, jobTitleOptions, money, norm, ROLE_CHOICES, STAFF_LABELS, STAFF_ORDER, type Ctx, type Employee } from './shared';

function SpecialtyPicker({ options, value, onChange }: { options: string[]; value: string[]; onChange(v: string[]): void }) {
  if (!options.length) return <p className="muted">لا تخصصات في قائمة النظام</p>;
  return (
    <div className="chips-pick" role="group" aria-label="التخصصات">
      {options.map((o) => { const on = value.includes(o); return <button key={o} type="button" className={`chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== o) : [...value, o])}>{o}</button>; })}
    </div>
  );
}

function NewEmployee({ ctx, onCreated }: { ctx: Ctx; onCreated(e: Employee): void }) {
  const { busy, run } = useAction();
  const [cat, setCat] = useState('admin');
  const [dept, setDept] = useState('');
  const [title, setTitle] = useState('');
  const [specs, setSpecs] = useState<string[]>([]);
  const depts = deptOptions(cat, ctx.specialties, ctx.orgDepartments);
  const titles = jobTitleOptions(cat);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget; const f = new FormData(form); const s = (k: string) => String(f.get(k) || '').trim();
    void run(async () => {
      const created = await api<Employee>('/hr/employees', {
        employeeCode: s('code') || undefined, fullName: s('name'), department: (dept || depts[0][0]) || 'عام', jobTitle: title || titles[0][0], phone: s('phone') || undefined,
        baseSalary: Number(s('salary') || 0), isInsured: f.get('insured') === 'on', staffCategory: cat, isDoctor: cat === 'doctor', specialties: specs
      });
      toast.success(`تم حفظ الموظف · ${created.employeeCode}. أكمل بياناته الشخصية من الملف أدناه`);
      form.reset(); setCat('admin'); setDept(''); setTitle(''); setSpecs([]);
      await ctx.reloadEmployees();
      onCreated(created);
    });
  };
  return (
    <div className="new-emp">
      <h3>موظف جديد</h3>
      <form className="stack" onSubmit={submit}>
        <div className="row">
          <div className="field"><label htmlFor="e-code">الكود</label><input id="e-code" name="code" maxLength={40} placeholder="يُولَّد تلقائياً" /></div>
          <div className="field"><label htmlFor="e-name">الاسم *</label><input id="e-name" name="name" required maxLength={200} autoFocus /></div>
        </div>
        <div className="row">
          <div className="field"><label htmlFor="e-cat">الفئة</label><select id="e-cat" data-no-search value={cat} onChange={(e) => { setCat(e.target.value); setDept(''); setTitle(''); }}>{STAFF_ORDER.map((k) => <option key={k} value={k}>{STAFF_LABELS[k]}</option>)}</select></div>
          <div className="field"><label htmlFor="e-dept">القسم</label><select id="e-dept" required value={dept || depts[0][0]} onChange={(e) => setDept(e.target.value)}>{depts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          <div className="field"><label htmlFor="e-title">الوظيفة</label><select id="e-title" data-no-search value={title || titles[0][0]} onChange={(e) => setTitle(e.target.value)}>{titles.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          <div className="field"><label htmlFor="e-phone">الهاتف</label><input id="e-phone" name="phone" type="tel" maxLength={30} /></div>
          <div className="field"><label htmlFor="e-salary">الراتب الأساسي</label><input id="e-salary" name="salary" type="number" min={0} step="0.01" defaultValue="0" /></div>
          <div className="field check-field"><label className="check"><input name="insured" type="checkbox" defaultChecked /> مؤمَّن عليه (تأمينات اجتماعية)</label></div>
        </div>
        <div className="field"><span className="label">التخصصات (من قائمة النظام)</span><SpecialtyPicker options={ctx.specialties} value={specs} onChange={setSpecs} /></div>
        <div><button className="btn btn-primary" type="submit" disabled={busy}>حفظ الموظف</button></div>
      </form>
      <p className="muted">لا يشترط ربط الموظف بحساب دخول على النظام. اختيار فئة «الأطباء» يُفعِّل الطبيب من هنا ويظهرون في الاستقبال وجداول العيادات.</p>
    </div>
  );
}

function EmployeeRow({ e, ctx, onOpen }: { e: Employee; ctx: Ctx; onOpen(e: Employee): void }) {
  const { busy, run } = useAction();
  const done = async (m: string) => { toast.success(m); await ctx.reloadEmployees(); };
  const edit = () => void run(async () => {
    const r = await editRecord({ title: `تعديل الموظف ${e.employeeCode}`, values: e, fields: [
      { key: 'fullName', label: 'الاسم', required: true, maxLength: 200 },
      { key: 'department', label: 'القسم', required: true, type: 'select', options: [], dependsOn: 'staffCategory', optionsFor: (c) => deptOptions(c, ctx.specialties, ctx.orgDepartments) },
      { key: 'staffCategory', label: 'الفئة', type: 'select', options: STAFF_ORDER.map((k): [string, string] => [k, STAFF_LABELS[k]]) },
      { key: 'jobTitle', label: 'الوظيفة', type: 'select', options: [], dependsOn: 'staffCategory', optionsFor: jobTitleOptions },
      { key: 'specialties', label: 'التخصصات', type: 'multiselect', options: ctx.specialties.map((n): [string, string] => [n, n]), placeholder: 'اختر التخصصات', hint: 'يمكن اختيار أكثر من تخصص' },
      { key: 'phone', label: 'الهاتف', type: 'tel', maxLength: 30 },
      { key: 'hireDate', label: 'تاريخ التعيين', type: 'date' },
      { key: 'baseSalary', label: 'الراتب الأساسي', type: 'number' },
      { key: 'isInsured', label: 'مؤمَّن عليه (تأمينات اجتماعية)', type: 'checkbox', wide: true },
      { key: 'isActive', label: 'على رأس العمل', type: 'checkbox', wide: true }
    ], save: (p) => patch(`/hr/employees/${e.id}`, p) });
    if (r) await done('تم تعديل بيانات الموظف');
  });
  const createAccount = () => void run(async () => {
    const r = await editRecord({ title: `إنشاء حساب دخول لـ ${e.fullName}`, sendAll: true, values: { role: e.isDoctor ? 'doctor' : '' }, fields: [
      { key: 'username', label: 'اسم المستخدم', required: true, maxLength: 50 },
      { key: 'password', label: 'كلمة المرور (12 حرفًا فأكثر)', type: 'password', required: true },
      { key: 'role', label: 'الدور', type: 'select', required: true, options: [['', 'اختر الدور'], ...ROLE_CHOICES] }
    ], save: (v) => api(`/hr/employees/${e.id}/account`, { username: v.username, password: v.password, roles: [v.role] }) });
    if (r) await done('تم إنشاء الحساب وربطه بالموظف');
  });
  const link = () => void run(async () => {
    const users = (await api<Array<{ id: number; fullName: string; username: string; employee?: unknown }>>('/users?active=true&limit=300')).filter((u) => !u.employee);
    if (!users.length) throw new Error('لا توجد حسابات غير مرتبطة بموظف');
    const r = await editRecord({ title: `ربط حساب دخول بالموظف ${e.fullName}`, sendAll: true, values: { userId: '', addDoctorRole: !!e.isDoctor }, fields: [
      { key: 'userId', label: 'الحساب', type: 'select', required: true, options: [['', 'اختر الحساب'], ...users.map((u): [string, string] => [String(u.id), `${u.fullName} (${u.username})`])] },
      ...(e.isDoctor ? [{ key: 'addDoctorRole', label: 'إضافة دور طبيب للحساب', type: 'checkbox', wide: true }] : [])
    ], save: (v) => api(`/hr/employees/${e.id}/account`, { userId: Number(v.userId), addDoctorRole: !!v.addDoctorRole }, { method: 'PUT' }) });
    if (r) await done('تم ربط الحساب');
  });
  const unlink = () => void run(async () => {
    if (!(await confirmDialog('فك ربط الحساب', `فك ربط الحساب ${e.account!.username} عن هذا الموظف؟ الحساب نفسه لا يُحذف.`, 'فك الربط'))) return;
    await api(`/hr/employees/${e.id}/account`, { userId: null }, { method: 'PUT' });
    await done('تم فك الربط');
  });
  return (
    <tr>
      <td><bdi>{e.employeeCode}</bdi></td><td translate="no">{e.fullName}</td><td>{e.department || ''}</td><td>{e.jobTitle || ''}</td>
      <td><span className={`employee-status ${e.isActive ? 'active' : 'inactive'}`}>{e.isActive ? 'نشط' : 'غير نشط'}</span></td>
      <td>{(e.specialties || []).join('، ') || '—'}</td><td className="num">{money(e.baseSalary)}</td>
      <td className="emp-actions">
        <div className="btns">
          {can('hr:manage') && <button className="btn btn-sm" type="button" disabled={busy} onClick={edit}>تعديل</button>}
          <button className="btn btn-sm" type="button" onClick={() => onOpen(e)}>ملف الموظف</button>
          {can('hr:manage') && can('user:manage') && (!e.account ? <><button className="btn btn-sm" type="button" disabled={busy} onClick={createAccount}>إنشاء حساب</button><button className="btn btn-sm" type="button" disabled={busy} onClick={link}>ربط بحساب</button></>
            : <button className="btn btn-sm" type="button" disabled={busy} onClick={unlink}>فك الربط</button>)}
        </div>
        <div className="muted acct">{e.account ? <><bdi>{e.account.username}</bdi>{!e.account.isActive && ' (معطّل)'}</> : 'بدون حساب دخول'}</div>
      </td>
    </tr>
  );
}

const BLANK = { q: '', dept: '', type: '', status: 'active', sort: 'default' };

export function Employees({ ctx, loaded, onOpen }: { ctx: Ctx; loaded: boolean; onOpen(e: Employee): void }) {
  const [showNew, setShowNew] = useState(false);
  const [f, setF] = useState(BLANK);
  const all = ctx.employees;
  const q = norm(f.q);
  const shown = all.filter((e) => {
    if (q && !norm([e.employeeCode, e.fullName, e.department, e.jobTitle, e.phone, ...(e.specialties || [])].join(' ')).includes(q)) return false;
    if (f.dept && (e.department || 'عام') !== f.dept) return false;
    if (f.type && e.staffCategory !== f.type) return false;
    if (f.status === 'active' && !e.isActive) return false;
    if (f.status === 'inactive' && e.isActive) return false;
    return true;
  }).sort((a, b) => (f.sort === 'name' ? byText(a.fullName, b.fullName) : f.sort === 'code' ? byText(a.employeeCode, b.employeeCode) : byText(a.department, b.department) || byText(a.fullName, b.fullName)));
  const departments = [...new Set(all.map((e) => (e.department || 'عام').trim()).filter(Boolean))].sort(byText);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <section className="panel">
      <div className="section-bar">
        <h2>الموظفون</h2>
        {can('hr:manage') && <button className="btn btn-primary" type="button" aria-expanded={showNew} onClick={() => setShowNew(!showNew)}>موظف جديد</button>}
      </div>
      {showNew && <NewEmployee ctx={ctx} onCreated={(e) => { setShowNew(false); onOpen(e); }} />}
      <div className="employee-filters" role="search" aria-label="بحث وتصفية الموظفين">
        <div className="field search"><label htmlFor="emp-q">بحث بالاسم أو الكود أو الهاتف أو التخصص</label><input id="emp-q" type="search" autoComplete="off" placeholder="اكتب اسمًا أو كودًا أو تخصصًا…" value={f.q} onChange={set('q')} /></div>
        <div className="field"><label htmlFor="emp-dept">القسم</label><select id="emp-dept" value={f.dept} onChange={set('dept')}><option value="">كل الأقسام</option>{departments.map((d) => <option key={d} value={d}>{d}</option>)}</select></div>
        <div className="field"><label htmlFor="emp-type">الفئة</label><select id="emp-type" data-no-search value={f.type} onChange={set('type')}><option value="">كل الفئات</option>{STAFF_ORDER.map((k) => <option key={k} value={k}>{STAFF_LABELS[k]}</option>)}</select></div>
        <div className="field"><label htmlFor="emp-status">الحالة</label><select id="emp-status" data-no-search value={f.status} onChange={set('status')}><option value="active">على رأس العمل</option><option value="inactive">غير نشط</option><option value="">الكل</option></select></div>
        <div className="field"><label htmlFor="emp-sort">الترتيب</label><select id="emp-sort" data-no-search value={f.sort} onChange={set('sort')}><option value="default">القسم ثم الاسم</option><option value="name">الاسم</option><option value="code">الكود</option><option value="department">القسم</option></select></div>
        <button className="btn" type="button" onClick={() => setF({ ...BLANK, status: '' })}>مسح الفلاتر</button>
      </div>
      <p className="muted" aria-live="polite">{loaded ? `عرض ${shown.length} من ${all.length} موظف` : ''}</p>
      {!loaded ? <p className="muted">جارٍ التحميل…</p> : !all.length ? <p className="muted">لا يوجد موظفون — أضف من النموذج (بدون الحاجة لحساب دخول)</p> : !shown.length ? <p className="muted">لا توجد نتائج مطابقة للفلاتر الحالية.</p> : (
        <div className="emp-list">
          {STAFF_ORDER.map((cat) => {
            const rows = shown.filter((e) => (STAFF_LABELS[e.staffCategory] ? e.staffCategory : 'other') === cat);
            if (!rows.length) return null;
            return (
              <section className="emp-group" key={cat}>
                <h4>{`${STAFF_LABELS[cat]} (${rows.length})`}</h4>
                <div className="emp-group-scroll">
                  <table data-no-search><thead><tr><th>الكود</th><th>الاسم</th><th>القسم</th><th>المسمى</th><th>الحالة</th><th>التخصصات</th><th>الراتب</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
                    <tbody>{rows.map((e) => <EmployeeRow key={e.id} e={e} ctx={ctx} onOpen={onOpen} />)}</tbody></table>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}
