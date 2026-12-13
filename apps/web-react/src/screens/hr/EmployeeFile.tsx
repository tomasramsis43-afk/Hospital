import { useEffect, useRef, useState, type FormEvent } from 'react';
import { can, api, confirmDialog, session, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { money, parseNid, today, type Ctx, type Employee } from './shared';

type Profile = Record<string, string | number | boolean | null | undefined> & { isActive: boolean; terminationDate?: string; terminationReason?: string };
const FIELDS: Array<[string, string]> = [['nationalId', ''], ['birthDate', ''], ['gender', ''], ['maritalStatus', ''], ['email', ''], ['address', ''], ['employmentType', 'permanent'], ['insuranceNumber', ''], ['annualLeaveDays', '21'], ['licenseNumber', ''], ['licenseExpiry', ''], ['qualifications', ''], ['emergencyName', ''], ['emergencyPhone', ''], ['emergencyRelation', ''], ['notes', '']];
const DOC_TYPES: Array<[string, string]> = [['employment_contract', 'عقد عمل'], ['national_id', 'هوية'], ['qualification', 'مؤهل دراسي'], ['license', 'ترخيص مهني'], ['certificate', 'شهادة'], ['other', 'أخرى']];
const C_STATUS: Record<string, string> = { active: 'ساري', draft: 'مسودة', expired: 'منتهي', terminated: 'موقوف' };
const authHeader = () => ({ Authorization: `Bearer ${session().token}` });

function ProfileForm({ emp, ctx }: { emp: Employee; ctx: Ctx }) {
  const prof = useLoad(() => api<Profile>(`/hr/employees/${emp.id}/profile`), String(emp.id));
  const [v, setV] = useState<Record<string, string> | null>(null);
  const [err, setErr] = useState('');
  const [end, setEnd] = useState({ date: today(), reason: 'استقالة' });
  const { busy, run } = useAction();
  const p = prof.data;
  const vals = v ?? (p ? Object.fromEntries(FIELDS.map(([k, d]) => [k, p[k] == null ? d : String(p[k])])) : null);
  if (!p || !vals) return <p className="muted">…</p>;
  const set = (k: string) => (e: { target: { value: string } }) => setV({ ...vals, [k]: e.target.value });
  const nid = vals.nationalId;
  const info = parseNid(nid);
  const onNid = (e: { target: { value: string } }) => { const d = e.target.value.replace(/\D/g, ''); const i = parseNid(d); setV({ ...vals, nationalId: d, ...(i ? { birthDate: i.birth, gender: i.gender } : {}) }); };
  const save = (e: FormEvent) => {
    e.preventDefault(); setErr('');
    if (nid && !info) { setErr('الرقم القومي غير صحيح'); return; }
    void run(async () => {
      try {
        await api(`/hr/employees/${emp.id}`, { ...vals, annualLeaveDays: vals.annualLeaveDays === '' ? undefined : Number(vals.annualLeaveDays) }, { method: 'PATCH' });
        toast.success('تم حفظ البيانات الشخصية');
      } catch (x) { setErr((x as Error).message); }
    });
  };
  const terminate = () => void run(async () => {
    if (!(await confirmDialog('إنهاء الخدمة', `تأكيد إنهاء خدمة ${emp.fullName}؟ يبقى ملفه محفوظاً ويخرج من الحضور والرواتب.`, 'إنهاء الخدمة'))) return;
    const r = await api<{ accountStillActive?: boolean }>(`/hr/employees/${emp.id}/terminate`, { date: end.date || undefined, reason: end.reason });
    toast.success(`تم إنهاء الخدمة${r.accountStillActive ? ' · الموظف له حساب على النظام، أوقفه من الإعدادات' : ''}`);
    await Promise.all([ctx.reloadEmployees(), prof.reload()]);
  });
  const F = ({ k, label, type, max, wide }: { k: string; label: string; type?: string; max?: number; wide?: boolean }) => (
    <div className={`field${wide ? ' wide' : ''}`}><label htmlFor={`pf-${k}`}>{label}</label><input id={`pf-${k}`} type={type} maxLength={max} value={vals[k]} onChange={set(k)} /></div>
  );
  const ended = !p.isActive && p.terminationDate;
  return (
    <form onSubmit={save} noValidate>
      <h3>البيانات الشخصية والمهنية</h3>
      {err && <p className="msg error" role="alert">{err}</p>}
      <fieldset className="pf-group"><legend>شخصية</legend><div className="pf-grid">
        <div className="field"><label htmlFor="pf-nid">الرقم القومي</label><input id="pf-nid" inputMode="numeric" maxLength={14} autoComplete="off" value={nid} onChange={onNid} /><div className="pf-hint">{!nid ? '14 رقماً، ويملأ تاريخ الميلاد والنوع' : nid.length < 14 ? `${nid.length} / 14` : info ? 'رقم صحيح' : 'الرقم القومي غير صحيح'}</div></div>
        {F({ k: 'birthDate', label: 'تاريخ الميلاد', type: 'date' })}
        <div className="field"><label htmlFor="pf-g">الجنس</label><select id="pf-g" data-no-search value={vals.gender} onChange={set('gender')}><option value="">—</option><option value="male">ذكر</option><option value="female">أنثى</option></select></div>
        <div className="field"><label htmlFor="pf-m">الحالة الاجتماعية</label><select id="pf-m" data-no-search value={vals.maritalStatus} onChange={set('maritalStatus')}><option value="">—</option><option value="single">أعزب</option><option value="married">متزوج</option><option value="divorced">مطلق</option><option value="widowed">أرمل</option></select></div>
        {F({ k: 'email', label: 'البريد الإلكتروني', type: 'email', max: 160 })}
        {F({ k: 'address', label: 'العنوان', max: 300, wide: true })}
      </div></fieldset>
      <fieldset className="pf-group"><legend>وظيفية ومهنية</legend><div className="pf-grid">
        <div className="field"><label htmlFor="pf-t">نوع التوظيف</label><select id="pf-t" data-no-search value={vals.employmentType} onChange={set('employmentType')}><option value="permanent">دائم</option><option value="contract">عقد</option><option value="part_time">جزئي</option><option value="visiting">زائر / استشاري</option><option value="trainee">متدرب</option></select></div>
        {F({ k: 'insuranceNumber', label: 'رقم التأمينات', max: 40 })}
        <div className="field"><label htmlFor="pf-ld">رصيد الإجازة السنوية (يوم)</label><input id="pf-ld" type="number" min={0} max={60} step={1} value={vals.annualLeaveDays} onChange={set('annualLeaveDays')} /></div>
        {F({ k: 'licenseNumber', label: 'رقم القيد بالنقابة / الترخيص', max: 60 })}
        {F({ k: 'licenseExpiry', label: 'انتهاء الترخيص', type: 'date' })}
        {F({ k: 'qualifications', label: 'المؤهل', max: 400, wide: true })}
      </div></fieldset>
      <fieldset className="pf-group"><legend>جهة اتصال للطوارئ</legend><div className="pf-grid">
        {F({ k: 'emergencyName', label: 'الاسم', max: 160 })}
        {F({ k: 'emergencyPhone', label: 'الهاتف', type: 'tel', max: 30 })}
        <div className="field"><label htmlFor="pf-er">صلة القرابة</label><select id="pf-er" data-no-search value={vals.emergencyRelation} onChange={set('emergencyRelation')}><option value="">—</option>{['أب', 'أم', 'زوج / زوجة', 'أخ / أخت', 'ابن / ابنة', 'قريب', 'صديق'].map((r) => <option key={r} value={r}>{r}</option>)}</select></div>
        {F({ k: 'notes', label: 'ملاحظات', max: 500, wide: true })}
      </div></fieldset>
      <div className="row top"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ البيانات الشخصية</button></div>
      {(p.isActive || ended) && (
        <div className="pf-end">
          {ended && <p className="muted">{`انتهت خدمته بتاريخ ${p.terminationDate}${p.terminationReason ? ` · ${p.terminationReason}` : ''}`}</p>}
          {p.isActive && (
            <div className="pf-grid">
              <div className="field"><label htmlFor="pf-end">تاريخ انتهاء الخدمة</label><input id="pf-end" type="date" value={end.date} onChange={(e) => setEnd({ ...end, date: e.target.value })} /></div>
              <div className="field"><label htmlFor="pf-endr">السبب</label><select id="pf-endr" data-no-search value={end.reason} onChange={(e) => setEnd({ ...end, reason: e.target.value })}>{['استقالة', 'انتهاء عقد', 'إنهاء خدمة', 'بلوغ سن المعاش', 'نقل', 'وفاة', 'أخرى'].map((r) => <option key={r} value={r}>{r}</option>)}</select></div>
              <div className="field end"><button className="btn danger-text" type="button" disabled={busy} onClick={terminate}>إنهاء الخدمة</button></div>
            </div>
          )}
        </div>
      )}
    </form>
  );
}

export function EmployeeFile({ emp, ctx, onClose }: { emp: Employee; ctx: Ctx; onClose(): void }) {
  const ref = useRef<HTMLElement>(null);
  const { busy, run } = useAction();
  const contracts = useLoad(() => api<Array<{ id: number; contractNumber: string; contractType: string; startDate: string; endDate?: string; baseSalary: number; status: string }>>(`/hr/employees/${emp.id}/contracts`), String(emp.id));
  const docs = useLoad(() => api<Array<{ id: number; documentType: string; fileName: string; sizeBytes: number; uploadedAt: string }>>(`/hr/employees/${emp.id}/documents`), String(emp.id));
  useEffect(() => { ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [emp.id]);
  const addContract = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget; const f = new FormData(form); const s = (k: string) => String(f.get(k) || '').trim();
    void run(async () => {
      await api(`/hr/employees/${emp.id}/contracts`, { contractNumber: s('num'), contractType: s('type'), startDate: s('start'), endDate: s('end') || null, baseSalary: Number(s('salary')), status: s('status'), notes: s('notes') || null });
      form.reset(); toast.success('تم تسجيل عقد العمل'); await contracts.reload();
    });
  };
  const upload = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget; const f = new FormData(form); const file = f.get('file') as File | null;
    void run(async () => {
      if (!file || !file.size) throw new Error('اختر ملفًا أولاً');
      if (file.size > 5 * 1024 * 1024) throw new Error('الحد الأقصى لحجم الملف 5 ميجابايت');
      const res = await fetch(`/api/hr/employees/${emp.id}/documents?description=${encodeURIComponent(String(f.get('desc') || '').trim())}`, { method: 'POST', headers: { ...authHeader(), 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name), 'X-Document-Type': String(f.get('type')) }, body: file });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error?.message || 'تعذر رفع المستند');
      form.reset(); toast.success('تم رفع المستند وحفظه مشفّرًا'); await docs.reload();
    });
  };
  const download = (d: { id: number; fileName: string }) => void run(async () => {
    const res = await fetch(`/api/hr/employees/${emp.id}/documents/${d.id}/download`, { headers: authHeader() });
    if (!res.ok) { const x = await res.json().catch(() => ({})); throw new Error(x.error?.message || 'تعذر تنزيل المستند'); }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = url; a.download = d.fileName; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
  return (
    <section className="panel" ref={ref} aria-labelledby="ef-title">
      <div className="section-bar"><h2 id="ef-title">ملف الموظف: <span translate="no">{emp.fullName}</span> · <bdi>{emp.employeeCode}</bdi></h2><button className="btn" type="button" onClick={onClose}>إغلاق</button></div>
      {can('hr:manage') && <ProfileForm key={emp.id} emp={emp} ctx={ctx} />}
      <div className="file-cols">
        <div>
          <h3>عقود العمل</h3>
          {can('hr:manage') && <form className="stack" onSubmit={addContract}>
            <div className="row"><div className="field"><label htmlFor="c-num">رقم العقد *</label><input id="c-num" name="num" required maxLength={80} /></div><div className="field"><label htmlFor="c-type">نوع العقد *</label><input id="c-type" name="type" required maxLength={60} placeholder="دائم، محدد المدة…" /></div></div>
            <div className="row">
              <div className="field"><label htmlFor="c-start">بداية العقد *</label><input id="c-start" name="start" type="date" required /></div>
              <div className="field"><label htmlFor="c-end">نهاية العقد</label><input id="c-end" name="end" type="date" /></div>
              <div className="field"><label htmlFor="c-sal">الراتب التعاقدي</label><input id="c-sal" name="salary" type="number" min={0} step="0.01" defaultValue="0" required /></div>
              <div className="field"><label htmlFor="c-st">الحالة</label><select id="c-st" name="status" data-no-search>{Object.entries(C_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            </div>
            <div className="field"><label htmlFor="c-notes">ملاحظات</label><input id="c-notes" name="notes" maxLength={2000} /></div>
            <div><button className="btn btn-primary" type="submit" disabled={busy}>إضافة عقد</button></div>
          </form>}
          {contracts.data && !contracts.data.length && <p className="muted">لا توجد عقود مسجلة</p>}
          {!!contracts.data?.length && <table className="top"><thead><tr><th>رقم العقد</th><th>النوع</th><th>الفترة</th><th>الراتب</th><th>الحالة</th></tr></thead>
            <tbody>{contracts.data.map((c) => <tr key={c.id}><td><bdi>{c.contractNumber}</bdi></td><td>{c.contractType}</td><td><bdi>{c.startDate}</bdi>{c.endDate ? <> — <bdi>{c.endDate}</bdi></> : ' — مفتوح'}</td><td className="num">{money(c.baseSalary)}</td><td>{C_STATUS[c.status] || c.status}</td></tr>)}</tbody></table>}
        </div>
        <div>
          <h3>مستندات الموظف</h3>
          {can('hr:manage') && <form className="stack" onSubmit={upload}>
            <div className="row">
              <div className="field"><label htmlFor="d-type">نوع المستند</label><select id="d-type" name="type" data-no-search>{DOC_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
              <div className="field"><label htmlFor="d-file">الملف (PDF / PNG / JPEG، حتى 5MB)</label><input id="d-file" name="file" type="file" accept="application/pdf,image/png,image/jpeg" required /></div>
            </div>
            <div className="field"><label htmlFor="d-desc">وصف</label><input id="d-desc" name="desc" maxLength={500} /></div>
            <div><button className="btn btn-primary" type="submit" disabled={busy}>رفع مستند مشفّر</button></div>
          </form>}
          {docs.data && !docs.data.length && <p className="muted">لا توجد مستندات محفوظة</p>}
          {!!docs.data?.length && <table className="top"><thead><tr><th>النوع</th><th>الملف</th><th>الحجم</th><th>تاريخ الرفع</th><th><span className="sr-only">تنزيل</span></th></tr></thead>
            <tbody>{docs.data.map((d) => <tr key={d.id}><td>{DOC_TYPES.find(([k]) => k === d.documentType)?.[1] || d.documentType}</td><td><bdi>{d.fileName}</bdi></td><td className="num">{`${(d.sizeBytes / 1024).toFixed(1)} KB`}</td><td>{new Date(d.uploadedAt).toLocaleDateString('ar-EG-u-nu-latn')}</td><td><button className="btn btn-sm" type="button" disabled={busy} onClick={() => download(d)}>تنزيل</button></td></tr>)}</tbody></table>}
        </div>
      </div>
    </section>
  );
}
