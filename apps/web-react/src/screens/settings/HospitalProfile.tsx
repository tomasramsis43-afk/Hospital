import { useEffect, useState, type FormEvent } from 'react';
import { api, print } from '../../lib/legacy';
import { useLoad } from '../../lib/hooks';

/** Settings → بيانات المستشفى: names, contact, registration numbers and logo printed on every document. */
type Profile = { nameAr: string; nameEn: string; address: string; phone: string; email: string; commercialRegister: string; taxNumber: string; logo: string };
const EMPTY: Profile = { nameAr: '', nameEn: '', address: '', phone: '', email: '', commercialRegister: '', taxNumber: '', logo: '' };
const MAX_LOGO = 350 * 1024;

const FIELDS: Array<{ key: Exclude<keyof Profile, 'logo'>; label: string; max: number; ltr?: boolean; wide?: boolean; type?: string; placeholder?: string }> = [
  { key: 'nameAr', label: 'اسم المستشفى بالعربي *', max: 120 },
  { key: 'nameEn', label: 'اسم المستشفى بالإنجليزي', max: 120, ltr: true },
  { key: 'address', label: 'العنوان', max: 250, wide: true },
  { key: 'phone', label: 'أرقام التليفون', max: 120, ltr: true, placeholder: '02 1234 5678 - 0100 000 0000' },
  { key: 'email', label: 'البريد الإلكتروني', max: 120, ltr: true, type: 'email' },
  { key: 'commercialRegister', label: 'السجل التجاري', max: 60, ltr: true },
  { key: 'taxNumber', label: 'الرقم الضريبي', max: 60, ltr: true }
];

/** Reads the picked image as a data: URL (the CSP allows data: images, not blob:) and shrinks its longest side to 360px. */
function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('الملف ده مش صورة صالحة'));
    const reader = new FileReader();
    reader.onerror = fail;
    reader.onload = () => {
      const img = new Image();
      img.onerror = fail;
      img.onload = () => {
        const k = Math.min(1, 360 / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k));
        c.height = Math.max(1, Math.round(img.naturalHeight * k));
        const ctx = c.getContext('2d');
        if (!ctx) return fail();
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, c.width, c.height);
        let out = c.toDataURL('image/png');
        if (out.length > MAX_LOGO) out = c.toDataURL('image/webp', 0.9);
        if (!/^data:image\/(png|webp)/.test(out) || out.length > MAX_LOGO) out = c.toDataURL('image/jpeg', 0.88);
        resolve(out);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function HospitalProfile() {
  const loaded = useLoad(() => api<Profile>('/settings/hospital-profile'));
  const [p, setP] = useState<Profile>(EMPTY);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (loaded.data) setP({ ...EMPTY, ...loaded.data }); }, [loaded.data]); // eslint-disable-line react-hooks/set-state-in-effect

  const set = (key: keyof Profile, value: string) => setP((old) => ({ ...old, [key]: value }));
  const clean = (): Profile => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, k === 'logo' ? v : String(v).trim()])) as Profile;

  const pick = async (file?: File) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return setStatus('اختر صورة PNG أو JPG');
    if (file.size > 8 * 1024 * 1024) return setStatus('الصورة أكبر من 8 ميجا');
    try { set('logo', await shrink(file)); setStatus('اضغط حفظ لتثبيت الشعار'); }
    catch (err) { setStatus((err as Error).message); }
  };

  const preview = () => {
    const d = clean();
    print('applyHospitalProfile', d, { persist: false });
    print('printGenericReport', 'معاينة رأس الطباعة', 'معاينة', [], ['البند', 'القيمة'],
      [['اسم المستشفى', d.nameAr || '—'], ['الاسم بالإنجليزي', d.nameEn || '—'], ['العنوان', d.address || '—'], ['التليفون', d.phone || '—'],
        ['البريد الإلكتروني', d.email || '—'], ['السجل التجاري', d.commercialRegister || '—'], ['الرقم الضريبي', d.taxNumber || '—']],
      'معاينة فقط — البيانات لا تُحفظ إلا بعد الضغط على حفظ');
    void print('loadHospitalProfile');
  };

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const d = clean();
    const form = e.currentTarget;
    if (!d.nameAr) { setStatus('اسم المستشفى بالعربي مطلوب'); (form.elements.namedItem('nameAr') as HTMLInputElement)?.focus(); return; }
    const email = form.elements.namedItem('email') as HTMLInputElement;
    if (d.email && !email.checkValidity()) { setStatus('البريد الإلكتروني غير صحيح'); email.focus(); return; }
    setBusy(true); setStatus('جارٍ الحفظ…');
    try {
      const saved = await api<Profile>('/settings/hospital-profile', d, { method: 'PUT' });
      setP({ ...EMPTY, ...saved });
      print('applyHospitalProfile', saved);
      setStatus('تم الحفظ ✓ — المطبوعات هتستخدم البيانات الجديدة');
    } catch (err) { setStatus((err as Error).message || 'تعذر الحفظ'); }
    finally { setBusy(false); }
  };

  return (
    <section className="panel hospital-profile" aria-labelledby="hp-title">
      <div className="panel-title"><span id="hp-title">بيانات المستشفى والشعار</span></div>
      <p className="list-meta">تظهر في رأس الفواتير والإيصالات والتقارير وكل المطبوعات.</p>
      {loaded.error ? <p className="muted">{loaded.error.message || 'تعذر تحميل بيانات المستشفى'}</p> : (
        <form className="hp-form" onSubmit={save} noValidate>
          <div className="hp-body">
            <div className="hp-grid">
              {FIELDS.map((f) => (
                <label key={f.key} className={`set-field${f.wide ? ' wide' : ''}`} htmlFor={`hp-${f.key}`}>
                  <span>{f.label}</span>
                  <input id={`hp-${f.key}`} name={f.key} type={f.type || 'text'} maxLength={f.max} dir={f.ltr ? 'ltr' : undefined}
                    placeholder={f.placeholder} value={p[f.key]} onChange={(e) => set(f.key, e.target.value)} disabled={loaded.loading && !loaded.data} />
                </label>
              ))}
            </div>
            <div className="hp-logo">
              <div className="hp-logo-box">{p.logo ? <img src={p.logo} alt="شعار المستشفى" /> : <span className="list-meta">بدون شعار</span>}</div>
              <strong>الشعار (اللوجو)</strong>
              <span className="list-meta">PNG أو JPG — يُفضّل خلفية شفافة، وبيتصغّر تلقائياً للطباعة.</span>
              <div className="row-actions">
                <label className="btn" htmlFor="hp-logo-file">اختيار صورة</label>
                <input id="hp-logo-file" type="file" accept="image/png,image/jpeg,image/webp" hidden
                  onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
                <button className="btn" type="button" disabled={!p.logo} onClick={() => { set('logo', ''); setStatus('اضغط حفظ لتثبيت الإزالة'); }}>إزالة الشعار</button>
              </div>
            </div>
          </div>
          <div className="set-actions">
            <button className="btn btn-primary" type="submit" disabled={busy}>حفظ بيانات المستشفى</button>
            <button className="btn" type="button" onClick={preview}>معاينة رأس الطباعة</button>
            <span className="list-meta" role="status">{status}</span>
          </div>
        </form>
      )}
    </section>
  );
}
