import { useState, type FormEvent } from 'react';
import { can, api, ask, confirmDialog, toast, type ApiError } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { HospitalProfile } from './HospitalProfile';
import { DataImport } from './DataImport';
import { SpecialtyServices } from './SpecialtyServices';
import { DoctorShare } from './DoctorShare';
import { ConsentSettings } from './ConsentSettings';
import { BedsAdmin } from './BedsAdmin';
import { MessagesAdmin } from '../../components/PatientMessages';
import { SessionsAdmin } from './SessionsAdmin';

type User = { id: number; username: string; fullName?: string; roles?: string[]; isActive?: boolean; specialties?: string[]; employee?: { code: string; jobTitle?: string; department?: string } };
type Clinic = { id: number; name: string; specialty?: string; floor?: number | null };
type Specialty = { code: string; nameAr: string; nameEn?: string; doctorCount: number; isActive: boolean; aliases: string[]; sortOrder: number };
type Setting = { key: string; description?: string; value: Record<string, unknown> | null };
type FieldMeta = { label?: string; type?: string; min?: number; max?: number; default?: unknown };

const ROLES: Array<[string, string, string]> = [
  ['super_admin', 'مدير النظام', 'كل الصلاحيات'], ['general_manager', 'المدير العام', 'إدارة وتشغيل وتقارير'],
  ['medical_director', 'المدير الطبي', 'إشراف طبي وملف المريض'], ['financial_director', 'المدير المالي', 'مالية وخصومات وتقارير'],
  ['accountant', 'محاسب', 'فواتير وتقارير مالية'], ['cashier', 'خزنة', 'وردية وتحصيل'], ['cashier_supervisor', 'مشرف خزنة', 'اعتماد وإلغاء فواتير'],
  ['reception', 'استقبال', 'مرضى وزيارات ومواعيد'], ['reception_supervisor', 'مشرف استقبال', 'استقبال + دمج ملفات'],
  ['doctor', 'طبيب', 'عيادات وملف طبي وطلبات'], ['nurse', 'تمريض', 'تمريض وأسرّة وطوارئ'], ['lab_tech', 'فني معمل', 'نتائج المعمل'],
  ['radiology_tech', 'فني أشعة', 'تقارير الأشعة'], ['pharmacist', 'صيدلي', 'بيع وصرف الصيدلية وتحصيلها'], ['storekeeper', 'أمين مخزن', 'مخازن ومشتريات الصيدلية وجردها وتسوياتها'],
  ['quality', 'جودة', 'مؤشرات وحوادث'], ['data_protection_officer', 'حماية بيانات', 'حماية بيانات وتدقيق'],
  ['internal_auditor', 'مراجع داخلي', 'مراجعة داخلية'], ['it_admin', 'تقنية معلومات', 'إدارة المستخدمين'],
  ['admin_director', 'مدير إداري', 'التقرير الإداري والمتابعة'],
  ['facility_engineer', 'مهندس صيانة ومرافق', 'أوامر الشغل والصيانة الوقائية والمرافق'],
  ['services_supervisor', 'مشرف الخدمات الفندقية والحركة', 'التغذية والمغسلة والنظافة والنفايات والسيارات'],
  ['security_officer', 'مسؤول الأمن', 'سجل الزوار والبلاغات الأمنية'],
  ['hr_manager', 'مدير الموارد البشرية', 'الموظفون والحضور والإجازات ومسير الرواتب']
];
const LABEL = Object.fromEntries(ROLES.map(([k, l]) => [k, l]));
const DESC = Object.fromEntries(ROLES.map(([k, , d]) => [k, d]));
const TEMPLATES: Array<[string, string]> = [['طبيب', 'doctor'], ['تمريض', 'nurse'], ['استقبال', 'reception'], ['خزنة', 'cashier'], ['محاسب', 'accountant'], ['معمل', 'lab_tech'], ['أشعة', 'radiology_tech'], ['صيدلي', 'pharmacist'], ['مخازن', 'storekeeper'], ['جودة', 'quality'], ['تقنية معلومات', 'it_admin']];
const SETTING_META: Record<string, { title: string; fields: Record<string, FieldMeta> }> = {
  clinic: { title: 'إعدادات العيادات', fields: { openHour: { label: 'ساعة الفتح', type: 'time' }, closeHour: { label: 'ساعة الإغلاق', type: 'time' }, slotMinutes: { label: 'مدة الموعد (دقيقة)', min: 5, max: 240 } } },
  discount: { title: 'حدود الخصم حسب المستوى', fields: { requireReason: { label: 'إلزام كتابة سبب الخصم' }, managerMaxPercent: { label: 'أقصى خصم للمدير (%)', min: 0, max: 100 }, receptionMaxPercent: { label: 'أقصى خصم للاستقبال (%)', min: 0, max: 100 }, supervisorMaxPercent: { label: 'أقصى خصم للمشرف (%)', min: 0, max: 100 } } },
  features: { title: 'مفاتيح الميزات', fields: { sms: { label: 'الرسائل النصية SMS' }, fhir: { label: 'FHIR' }, whatsapp: { label: 'واتساب' }, patientPortal: { label: 'بوابة المريض' }, offlineCashier: { label: 'الكاشير أوفلاين' } } },
  messaging: { title: 'رسائل المرضى', fields: { appointmentConfirmation: { label: 'رسالة تأكيد عند حجز موعد' }, reminderHoursBefore: { label: 'التذكير قبل الموعد بـ (ساعة، صفر = بدون تذكير)', min: 0, max: 168 }, labReady: { label: 'رسالة عند جاهزية نتيجة التحاليل (غير الحرجة)' } } },
  queue: { title: 'إعدادات النداء', fields: { callWindowSeconds: { label: 'مدة نداء المريض (ثانية)', min: 5, max: 3600 }, displayRefreshSeconds: { label: 'تحديث شاشة العرض (ثانية)', min: 1, max: 600 } } },
  treasury: { title: 'حدود الخزنة والبنك (صفر = بدون حد)', fields: { drawerMax: { label: 'أقصى رصيد في درج الوردية', min: 0 }, directorApprovalAbove: { label: 'صرف من الخزنة يعتمده المدير المالي فوق', min: 0 }, bankOverdraftLimit: { label: 'حد السحب على المكشوف من البنك (صفر = لا سحب فوق الرصيد)', min: 0, default: 0 } } },
  surgery_fees: { title: 'أجر كل دور في العملية', fields: { nurse: { label: 'الممرض', min: 0 }, surgeon: { label: 'الجراح', min: 0 }, assistant: { label: 'المساعد', min: 0 }, anesthetist: { label: 'المخدر', min: 0 } } }
};

function SettingCard({ row }: { row: Setting }) {
  const meta = SETTING_META[row.key] || { title: row.description || row.key, fields: {} };
  // Keys a newer release reads but an older row lacks show with their default, so they can be set.
  const defaults = Object.fromEntries(Object.entries(meta.fields).filter(([, f]) => f.default !== undefined).map(([k, f]) => [k, f.default]));
  const value = { ...defaults, ...(row.value && typeof row.value === 'object' ? row.value : {}) };
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const kindOf = (k: string, v: unknown) => {
    const fm = meta.fields[k] || {};
    if (typeof v === 'boolean') return 'bool';
    if (fm.type === 'time') return 'time';
    if (typeof v === 'number') return 'num';
    if (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)) && fm.min != null) return 'numstr';
    return 'text';
  };
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const kind = kindOf(k, v);
      const fm = meta.fields[k] || {};
      const input = form.elements.namedItem(k) as HTMLInputElement;
      const label = fm.label || k;
      if (kind === 'bool') { out[k] = input.checked; continue; }
      if (kind === 'num' || kind === 'numstr') {
        const n = Number(input.value);
        if (input.value.trim() === '' || !Number.isFinite(n)) return setStatus(`قيمة غير صحيحة: ${label}`);
        if (fm.min != null && n < fm.min) return setStatus(`${label}: أقل قيمة ${fm.min}`);
        if (fm.max != null && n > fm.max) return setStatus(`${label}: أقصى قيمة ${fm.max}`);
        out[k] = kind === 'numstr' ? String(n) : n;
        continue;
      }
      if (kind === 'time' && !/^\d{2}:\d{2}$/.test(input.value)) return setStatus(`وقت غير صحيح: ${label}`);
      out[k] = input.value;
    }
    if (row.key === 'clinic' && String(out.openHour) >= String(out.closeHour)) return setStatus('ساعة الفتح لازم تكون قبل الإغلاق');
    setBusy(true); setStatus('جارٍ الحفظ…');
    try { await api(`/settings/${encodeURIComponent(row.key)}`, out, { method: 'PUT' }); setStatus('تم الحفظ'); }
    catch (err) { setStatus((err as Error).message || 'تعذر الحفظ'); }
    finally { setBusy(false); }
  };
  return (
    <form className="set-card" onSubmit={save}>
      <h3>{meta.title}</h3>
      <div className="set-fields">
        {Object.entries(value).map(([k, v]) => {
          const kind = kindOf(k, v);
          const fm = meta.fields[k] || {};
          const id = `set-${row.key}-${k}`;
          return kind === 'bool'
            ? <label key={k} className="set-field toggle" htmlFor={id}><input id={id} name={k} type="checkbox" defaultChecked={!!v} /><span>{fm.label || k}</span></label>
            : <label key={k} className="set-field" htmlFor={id}><span>{fm.label || k}</span>
              <input id={id} name={k} type={kind === 'time' ? 'time' : kind === 'text' ? 'text' : 'number'} step={kind.startsWith('num') ? 'any' : undefined} min={fm.min} max={fm.max} defaultValue={String(v ?? '')} /></label>;
        })}
      </div>
      <div className="set-actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ</button><span className="list-meta" role="status">{status}</span></div>
    </form>
  );
}

function SpecialtyRow({ c, act }: { c: Specialty; act(fn: () => Promise<unknown>, ok: string): void }) {
  const [alias, setAlias] = useState('');
  const path = `/specialties/${encodeURIComponent(c.code)}`;
  return (
    <div className={`spec-row${c.isActive ? '' : ' off'}`}>
      <div className="spec-name">
        <strong>{c.nameAr}</strong>
        <div className="list-meta">{[c.nameEn, `${c.doctorCount} طبيب`, c.isActive ? '' : 'معطّل'].filter(Boolean).join(' · ')}</div>
        {!!c.aliases.length && <div className="list-meta">{`مرادفات: ${c.aliases.join('، ')}`}</div>}
      </div>
      <input type="number" min={0} max={32000} className="spec-sort" aria-label="الترتيب" title="الترتيب" defaultValue={c.sortOrder}
        onChange={(e) => { const v = Number(e.target.value); act(() => api(path, { sortOrder: v }, { method: 'PATCH' }), 'تم تحديث الترتيب'); }} />
      <input className="spec-alias" aria-label="مرادف جديد" placeholder="مرادف جديد" maxLength={120} value={alias} onChange={(e) => setAlias(e.target.value)} />
      <button className="btn" type="button" onClick={() => { if (alias.trim()) act(() => api(`${path}/aliases`, { alias: alias.trim() }), 'تمت إضافة المرادف'); }}>إضافة مرادف</button>
      <button className="btn" type="button" onClick={() => act(() => api(path, { isActive: !c.isActive }, { method: 'PATCH' }), c.isActive ? 'تم التعطيل' : 'تم التفعيل')}>{c.isActive ? 'تعطيل' : 'تفعيل'}</button>
    </div>
  );
}

export function Screen() {
  const [filters, setFilters] = useState({ q: '', role: '', active: '' });
  const [applied, setApplied] = useState(filters);
  const users = useLoad(() => {
    const p = new URLSearchParams();
    if (applied.q.trim()) p.set('q', applied.q.trim());
    if (applied.role) p.set('role', applied.role);
    if (applied.active) p.set('active', applied.active);
    return api<User[]>(`/users?${p}`);
  }, JSON.stringify(applied));
  const clinics = useLoad(() => api<Clinic[]>('/clinics'));
  const specs = useLoad(() => (can('schedule:manage') ? api<Specialty[]>('/specialties/catalog/all') : Promise.resolve([])));
  const settings = useLoad(() => api<Setting[]>('/settings'));
  const { busy, run } = useAction();
  const [editing, setEditing] = useState<User | null>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const [formKey, setFormKey] = useState(0);
  const [imported, setImported] = useState(0);

  const resetForm = () => { setEditing(null); setRoles([]); setFormKey((k) => k + 1); };
  const fillEdit = (u: User) => { setEditing(u); setRoles(u.roles || []); setFormKey((k) => k + 1); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const specAct = (fn: () => Promise<unknown>, ok: string) => void run(async () => { try { await fn(); toast.success(ok); } finally { await specs.reload(); } });
  const toggleRole = (r: string, on: boolean) => setRoles((list) => (on ? [...list, r] : list.filter((x) => x !== r)));

  const saveUser = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const password = String(f.get('password') || '');
    void run(async () => {
      if (!roles.length) throw new Error('اختر دوراً واحداً على الأقل');
      if (editing) {
        await api(`/users/${editing.id}`, { fullName: String(f.get('fullName')).trim(), roles, ...(password ? { password } : {}) }, { method: 'PATCH' });
        toast.success('تم تحديث الموظف');
      } else {
        if (password.length < 12) throw new Error('كلمة المرور 12 حرفاً على الأقل');
        await api('/users', { username: String(f.get('username')).trim(), password, fullName: String(f.get('fullName')).trim(), roles });
        toast.success('تم إنشاء الموظف');
      }
      resetForm();
      await users.reload();
    });
  };
  const addSpecialty = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    specAct(async () => { await api('/specialties', { nameAr: String(f.get('nameAr')).trim(), nameEn: String(f.get('nameEn')).trim() || undefined }); form.reset(); }, 'تمت إضافة التخصص');
  };
  const toggleUser = (u: User) => void run(async () => {
    await api(`/users/${u.id}/${u.isActive === false ? 'activate' : 'deactivate'}`, {});
    toast.success(u.isActive === false ? 'تم التفعيل' : 'تم التعطيل');
    await users.reload();
  });
  const resetPassword = async (u: User) => {
    if (!await confirmDialog('إعادة تعيين كلمة المرور', `ستُنشأ كلمة مرور مؤقتة لـ ${u.fullName || u.username}، ويخرج من كل الأجهزة، ويُطلب منه اختيار كلمة مرور جديدة عند الدخول.`, 'إعادة التعيين')) return;
    try {
      const r = await api<{ temporaryPassword: string; username: string }>(`/users/${u.id}/reset-password`, {});
      // Shown in a field so it can be selected and copied; it is not shown again.
      await ask({ title: 'كلمة المرور المؤقتة', saveLabel: 'إغلاق',
        message: `أعطها للمستخدم ${r.username} بنفسك. لا تظهر مرة أخرى، وسيُطلب منه تغييرها عند الدخول.`,
        fields: [{ name: 'temporaryPassword', label: 'كلمة المرور المؤقتة', value: r.temporaryPassword, dir: 'ltr' }] });
    } catch (err) {
      toast.error((err as ApiError).message);
    }
  };
  const empInfo = !editing ? 'يُربط الحساب بالموظف من شاشة الموارد البشرية، والتخصصات تؤخذ منه تلقائيًا.'
    : editing.employee ? `${editing.employee.code} · ${editing.employee.jobTitle || 'موظف'} · ${editing.employee.department || ''} — التخصصات: ${(editing.specialties || []).join('، ') || 'غير محددة'}`
      : 'غير مرتبط بموظف — اربطه من شاشة الموارد البشرية لتظهر التخصصات.';

  return (
    <div className="settings">
      <HospitalProfile />
      <DataImport onSaved={() => { setImported((n) => n + 1); void specs.reload(); void users.reload(); }} />
      {can('schedule:manage') && <SpecialtyServices key={imported} specs={specs.data || []} />}
      <DoctorShare />
      <ConsentSettings />
      {can('bed:read') && <BedsAdmin />}
      <section className="panel">
        <div className="panel-title"><span>العيادات والأسعار</span><a className="btn btn-primary" href="../services/">إدارة الخدمات والأسعار</a></div>
        <p className="list-meta">العيادات المعرفة في النظام (قوالب الكشف). الأسعار تُدار من صفحة الخدمات.</p>
        {clinics.error ? <p className="message error">{clinics.error.message}</p> : !clinics.data ? <p className="muted">جارٍ التحميل…</p> : !clinics.data.length ? <p className="muted">لا عيادات</p> : (
          <div className="clinic-grid">{clinics.data.map((c) => <div key={c.id} className="clinic-card"><strong>{c.name}</strong><div className="list-meta">{`${c.specialty || ''} · الدور ${c.floor ?? '-'}`}</div></div>)}</div>
        )}
      </section>

      {can('schedule:manage') && (
      <section className="panel">
        <div className="panel-title"><span>التخصصات الطبية</span><button className="btn" type="button" onClick={() => void specs.reload()}>تحديث</button></div>
        <p className="list-meta">القائمة الرسمية التي يقرأ منها الاستقبال والموارد البشرية وجداول العيادات. الاسم العربي لا يتغيّر بعد الإضافة؛ لإيقاف تخصص عطّله، ولاختلاف الكتابة أضف مرادفاً.</p>
        <form className="field-row spec-form" onSubmit={addSpecialty}>
          <div className="field"><label htmlFor="spec-ar">اسم التخصص *</label><input id="spec-ar" name="nameAr" maxLength={50} required /></div>
          <div className="field"><label htmlFor="spec-en">بالإنجليزية</label><input id="spec-en" name="nameEn" maxLength={120} /></div>
          <div className="field"><button className="btn btn-primary" type="submit" disabled={busy}>إضافة تخصص</button></div>
        </form>
        <div className="spec-box">
          {specs.error ? <p className="message error">{specs.error.message}</p> : !specs.data ? <p className="muted">جارٍ التحميل…</p> : !specs.data.length ? <p className="muted">لا تخصصات</p>
            : specs.data.map((c) => <SpecialtyRow key={`${c.code}-${c.sortOrder}-${c.isActive}-${c.aliases.length}`} c={c} act={specAct} />)}
        </div>
      </section>
      )}

      <MessagesAdmin />

      <div className="two-col">
        <div className="stack">
          <section className="panel">
            <h2>{editing ? `تعديل: ${editing.fullName || editing.username}` : 'موظف جديد'}</h2>
            <form key={formKey} onSubmit={saveUser} autoComplete="off">
              <div className="field-row">
                <div className="field"><label htmlFor="st-user">اسم المستخدم *</label><input id="st-user" name="username" required={!editing} disabled={!!editing} defaultValue={editing?.username || ''} autoComplete="off" data-lpignore="true" /></div>
                <div className="field"><label htmlFor="st-name">الاسم الكامل *</label><input id="st-name" name="fullName" required defaultValue={editing?.fullName || ''} /></div>
              </div>
              <div className="field-row">
                <div className="field"><label htmlFor="st-pass">{editing ? 'كلمة مرور جديدة (اختياري)' : 'كلمة المرور * (12+)'}</label><input id="st-pass" name="password" type="password" minLength={12} required={!editing} autoComplete="new-password" data-lpignore="true" /></div>
                <div className="field"><span className="label">الموظف المرتبط والتخصصات</span><div className="list-meta">{empInfo}</div></div>
              </div>
              <div className="field">
                <span className="label">قوالب سريعة</span>
                <div className="actions templates">{TEMPLATES.map(([l, r]) => <button key={r} className="btn btn-sm" type="button" onClick={() => setRoles([r])}>{l}</button>)}</div>
              </div>
              <fieldset className="field">
                <legend>الأدوار * (يمكن اختيار أكثر من دور)</legend>
                <div className="role-list">
                  {ROLES.map(([k, l, d]) => (
                    <label key={k} title={d}><input type="checkbox" checked={roles.includes(k)} onChange={(e) => toggleRole(k, e.target.checked)} /><span><strong>{l}</strong><br /><span className="list-meta">{d}</span></span></label>
                  ))}
                </div>
                <p className="list-meta role-hint">{roles.length ? roles.map((r) => `${LABEL[r] || r}: ${DESC[r] || ''}`).join(' · ') : 'اختر الأدوار المناسبة لمهام الموظف'}</p>
              </fieldset>
              <div className="actions">
                <button className="btn btn-primary" type="submit" disabled={busy}>{editing ? 'حفظ التعديلات' : 'حفظ الموظف'}</button>
                <button className="btn" type="button" onClick={resetForm}>تفريغ</button>
              </div>
            </form>
          </section>
          <section className="panel">
            <h2>إعدادات النظام</h2>
            <div className="settings-box">
              {settings.error ? <p className="muted">{settings.error.message || 'لا يمكن عرض الإعدادات'}</p> : !settings.data ? <p className="muted">جارٍ التحميل…</p>
                : !settings.data.length ? <p className="muted">لا إعدادات مسجّلة بعد</p> : settings.data.filter((r) => r.key !== 'hospital_profile' && r.key !== 'doctor_share').map((r) => <SettingCard key={r.key} row={r} />)}
            </div>
          </section>
        </div>
        <div className="stack">
          <section className="panel">
            <div className="panel-title"><span>دليل الموظفين</span><button className="btn" type="button" onClick={() => void users.reload()}>تحديث</button></div>
            <form className="filters" onSubmit={(e) => { e.preventDefault(); setApplied(filters); }}>
              <div className="field"><label htmlFor="uf-q">بحث</label><input id="uf-q" placeholder="اسم أو مستخدم" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} /></div>
              <div className="field"><label htmlFor="uf-role">الدور</label>
                <select id="uf-role" value={filters.role} onChange={(e) => { const v = { ...filters, role: e.target.value }; setFilters(v); setApplied(v); }}><option value="">الكل</option>{ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
              <div className="field"><label htmlFor="uf-act">الحالة</label>
                <select id="uf-act" value={filters.active} onChange={(e) => { const v = { ...filters, active: e.target.value }; setFilters(v); setApplied(v); }} data-no-search><option value="">الكل</option><option value="true">نشط</option><option value="false">معطّل</option></select></div>
              <button className="btn" type="submit">بحث</button>
            </form>
            {users.error && <p className="message error" role="alert">{users.error.message}</p>}
            <div className="users-scroll">
              <table>
                <thead><tr><th>الاسم</th><th>المستخدم</th><th>الأدوار</th><th>حالة</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
                <tbody>
                  {users.data && !users.data.length && <tr><td colSpan={5} className="center">لا موظفين</td></tr>}
                  {users.data?.map((u) => (
                    <tr key={u.id}>
                      <td>{u.fullName || ''}{u.employee && <div className="list-meta">{`${u.employee.jobTitle || 'موظف'} · ${u.employee.department || ''}`}</div>}</td>
                      <td><bdi>{u.username}</bdi></td>
                      <td>{u.roles?.length ? u.roles.map((r) => <span key={r} className="badge">{LABEL[r] || r}</span>) : '—'}</td>
                      <td>{u.isActive === false ? <span className="badge off">معطّل</span> : <span className="badge">نشط</span>}</td>
                      <td className="row-actions">
                        <button className="btn btn-sm" type="button" onClick={() => fillEdit(u)}>تعديل</button>
                        <button className="btn btn-sm" type="button" disabled={busy || u.isActive === false} onClick={() => void resetPassword(u)}>إعادة تعيين كلمة المرور</button>
                        <button className="btn btn-sm" type="button" disabled={busy} onClick={() => toggleUser(u)}>{u.isActive === false ? 'تفعيل' : 'تعطيل'}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <SessionsAdmin />
        </div>
      </div>
    </div>
  );
}
