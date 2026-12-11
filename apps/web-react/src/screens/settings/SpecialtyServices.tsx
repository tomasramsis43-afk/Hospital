import { useMemo, useState, type FormEvent } from 'react';
import { amountField, api, ask, confirmDialog, lang, patch, reasonField, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';

type Service = {
  id: number; code: string; nameAr: string; nameEn?: string; category: string; specialty?: string | null; specialtyCode?: string | null;
  visitKind?: string | null; price: string; priceMode?: string; minPrice?: string | null; maxPrice?: string | null;
  doctorShareType?: string | null; doctorShareValue?: string | number | null;
};
type Spec = { code: string; nameAr: string; nameEn?: string; doctorCount?: number; isActive?: boolean };
type Bulk = { count: number; matched: number; changes: Array<{ nameAr: string; oldPrice: number; newPrice: number }> };

const CATS: Record<string, string> = {
  clinic: 'كشف / استشارة', procedure: 'إجراء طبي', lab: 'معمل', radiology: 'أشعة', dental: 'أسنان', emergency: 'طوارئ', pharmacy: 'صيدلية',
  inpatient: 'إقامة داخلية', intermediate: 'عناية متوسطة', icu: 'عناية مركزة', nursery: 'حضانة', dialysis: 'غسيل كلى', room: 'غرفة وسرير', nursing: 'تمريض', other: 'أخرى'
};
// Clinic visits first, then procedures, then the rest by department
const RANK = ['clinic', 'procedure', 'lab', 'radiology'];
const rank = (s: Service) => { const i = RANK.indexOf(s.category); return i < 0 ? RANK.length : i; };
const collator = new Intl.Collator('ar', { sensitivity: 'base', numeric: true });
const money = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) : '0'; };
const norm = (v: unknown) => String(v ?? '').toLowerCase()
  .replace(/[ً-ٰٟـ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
const kindLabel = (s: Service) => (s.category === 'clinic' ? (s.visitKind === 'consultation' ? 'استشارة' : 'كشف') : CATS[s.category] || s.category);
const share = (s: Service) => (s.doctorShareType === 'percent' ? `${Number(s.doctorShareValue)}%` : s.doctorShareType === 'fixed' ? `${money(s.doctorShareValue)} ج.م` : '—');
const priceText = (s: Service) => (s.priceMode === 'open' ? `${money(s.minPrice)} – ${money(s.maxPrice)}` : money(s.price));
const GENERAL = '__general__';

type Act = (fn: () => Promise<unknown>, ok: string) => void;

function ServiceLines({ list, specs, act }: { list: Service[]; specs: Spec[]; act: Act }) {
  const changePrice = (s: Service) => act(async () => {
    const v = await ask({ title: `تغيير السعر · ${s.nameAr}`, saveLabel: 'حفظ السعر', fields: [amountField('السعر الجديد (ج.م)', String(Number(s.price))), reasonField('سبب التغيير')] });
    if (!v) return false;
    await api(`/services/${s.id}/price`, { price: v.amount, reason: v.reason }, { method: 'PUT' });
  }, 'تم تسجيل السعر الجديد');
  const move = (s: Service) => act(async () => {
    const v = await ask({
      title: `نقل لتخصص آخر · ${s.nameAr}`, saveLabel: 'نقل',
      fields: [{ name: 'specialty', label: 'التخصص', type: 'select', required: false, value: s.specialtyCode ? s.specialty || '' : '',
        options: [['', '— خدمة عامة بدون تخصص —'], ...specs.map((c): [string, string] => [c.nameAr, c.nameAr])] }]
    });
    if (!v) return false;
    await patch(`/services/${s.id}`, { specialty: v.specialty || null });
  }, 'تم نقل الخدمة');
  if (!list.length) return <p className="muted ss-empty">لا توجد خدمات مسجلة تحت هذا التخصص بعد.</p>;
  return (
    <table className="plain-table ss-table" data-no-search>
      <thead><tr><th>الخدمة</th><th>النوع</th><th>السعر (ج.م)</th><th>نصيب الطبيب</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
      <tbody>
        {list.map((s) => (
          <tr key={s.id}>
            <td><span dir="auto">{s.nameAr}</span><div className="list-meta"><bdi>{s.code}</bdi></div></td>
            <td>{kindLabel(s)}</td>
            <td className="amount"><bdi>{priceText(s)}</bdi>{s.priceMode === 'variable' && <div className="list-meta">قيمة متغيرة</div>}{s.priceMode === 'open' && <div className="list-meta">يحدده الطبيب</div>}</td>
            <td>{share(s)}</td>
            <td><div className="row-actions">
              {s.priceMode !== 'open' && <button className="btn btn-sm" type="button" onClick={() => changePrice(s)}>تغيير السعر</button>}
              <button className="btn btn-sm" type="button" onClick={() => move(s)}>نقل</button>
            </div></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AddService({ spec, act }: { spec: Spec | null; act: Act }) {
  const [cat, setCat] = useState(spec ? 'procedure' : 'lab');
  const id = spec ? spec.code : GENERAL;
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const v = (k: string) => String(fd.get(k) || '').trim();
    act(async () => {
      await api('/services', {
        nameAr: v('nameAr'), category: cat, price: v('price').replace(/,/g, ''),
        visitKind: cat === 'clinic' ? v('visitKind') || 'exam' : undefined,
        specialty: spec?.nameAr
      });
      form.reset();
    }, spec ? `تمت إضافة الخدمة إلى ${spec.nameAr}` : 'تمت إضافة الخدمة');
  };
  return (
    <form className="ss-add" onSubmit={submit} aria-label={spec ? `إضافة خدمة إلى ${spec.nameAr}` : 'إضافة خدمة عامة'}>
      <div className="field grow"><label htmlFor={`ss-n-${id}`}>اسم الخدمة</label><input id={`ss-n-${id}`} name="nameAr" required maxLength={160} placeholder={spec ? 'مثال: رسم قلب' : 'مثال: صورة دم كاملة'} /></div>
      <div className="field"><label htmlFor={`ss-c-${id}`}>النوع</label>
        <select id={`ss-c-${id}`} value={cat} onChange={(e) => setCat(e.target.value)} data-no-search>
          {Object.entries(CATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select></div>
      {cat === 'clinic' && <div className="field"><label htmlFor={`ss-k-${id}`}>الكشف</label>
        <select id={`ss-k-${id}`} name="visitKind" data-no-search><option value="exam">كشف</option><option value="consultation">استشارة</option></select></div>}
      <div className="field price"><label htmlFor={`ss-p-${id}`}>السعر (ج.م)</label><input id={`ss-p-${id}`} name="price" required inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" placeholder="0" /></div>
      <button className="btn btn-primary" type="submit">إضافة</button>
    </form>
  );
}

/**
 * Settings: every specialty with the services and procedures that belong to it and their prices,
 * plus the general services that belong to no specialty. Prices change one by one or by a
 * percentage for the whole specialty.
 */
export function SpecialtyServices({ specs }: { specs: Spec[] }) {
  const data = useLoad(() => api<Service[]>('/services'));
  const { busy, run } = useAction();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const active = useMemo(() => specs.filter((s) => s.isActive !== false), [specs]);
  const act: Act = (fn, ok) => void run(async () => {
    if ((await fn()) === false) return;
    if (ok) toast.success(ok);
    await data.reload();
  });

  const groups = useMemo(() => {
    const all = data.data || [];
    const term = norm(q);
    const sort = (l: Service[]) => [...l].sort((a, b) => rank(a) - rank(b) || (a.visitKind === 'consultation' ? 1 : 0) - (b.visitKind === 'consultation' ? 1 : 0) || collator.compare(a.nameAr, b.nameAr));
    const match = (s: Service) => !term || norm(`${s.nameAr} ${s.nameEn || ''} ${s.code}`).includes(term);
    const known = new Set(active.map((s) => s.code));
    const out = active.map((spec) => {
      const own = all.filter((s) => s.specialtyCode === spec.code);
      const hitName = term && norm(`${spec.nameAr} ${spec.nameEn || ''}`).includes(term);
      return { key: spec.code, spec, all: own, list: sort(hitName ? own : own.filter(match)), hit: !term || hitName || own.some(match) };
    });
    const general = all.filter((s) => !s.specialtyCode || !known.has(s.specialtyCode));
    out.push({ key: GENERAL, spec: null as unknown as Spec, all: general, list: sort(general.filter(match)), hit: !term || general.some(match) });
    return out.filter((g) => g.hit);
  }, [data.data, active, q]);

  const toggle = (key: string, on: boolean) => setOpen((s) => { const n = new Set(s); if (on) n.add(key); else n.delete(key); return n; });
  const bulk = (spec: Spec) => act(async () => {
    const v = await ask({
      title: `تعديل أسعار ${spec.nameAr} بنسبة`, saveLabel: 'معاينة',
      message: 'اكتب النسبة: موجبة للزيادة (10) وسالبة للتخفيض (-5). الخدمات اللي سعرها يحدده الطبيب لا تتغير.',
      fields: [
        { name: 'percent', label: 'النسبة %', type: 'number', step: '0.5', min: -90, max: 500, required: true },
        { name: 'roundTo', label: 'التقريب', type: 'select', value: '5', options: [['0', 'بدون تقريب'], ['1', 'لأقرب جنيه'], ['5', 'لأقرب 5 جنيه'], ['10', 'لأقرب 10 جنيه'], ['50', 'لأقرب 50 جنيه']] },
        reasonField('السبب')
      ]
    });
    if (!v) return false;
    const body = { specialtyCode: spec.code, percent: Number(v.percent), roundTo: Number(v.roundTo), reason: String(v.reason || '').trim() || undefined };
    const pre = await api<Bulk>('/services/bulk-price', body);
    if (!pre.count) { toast.info('لا توجد أسعار ستتغير بهذه النسبة'); return false; }
    const sample = pre.changes.slice(0, 8).map((c) => `${c.nameAr}: ${money(c.oldPrice)} ← ${money(c.newPrice)}`).join('\n');
    const more = pre.count > 8 ? `\n… و${pre.count - 8} خدمة أخرى` : '';
    if (!(await confirmDialog(`تأكيد تعديل ${pre.count} سعر`, `${sample}${more}`, 'تطبيق'))) return false;
    await api('/services/bulk-price', { ...body, apply: true });
  }, 'تم تعديل الأسعار وتسجيلها في سجل الأسعار');

  return (
    <section className="panel specialty-services" aria-labelledby="ss-title">
      <div className="panel-title">
        <span id="ss-title">التخصصات وإجراءاتها</span>
        <div className="row-actions">
          <button className="btn btn-sm" type="button" onClick={() => setOpen(new Set(groups.map((g) => g.key)))}>فتح الكل</button>
          <button className="btn btn-sm" type="button" onClick={() => setOpen(new Set())}>إغلاق الكل</button>
          <a className="btn btn-sm" href="../services/">إدارة الخدمات التفصيلية</a>
        </div>
      </div>
      <p className="list-meta">كل تخصص وتحته الكشف والإجراءات الخاصة به وأسعارها. الخدمات العامة (تحاليل، أشعة) في آخر القائمة.</p>
      <div className="field ss-search">
        <label htmlFor="ss-q">بحث عن تخصص أو خدمة</label>
        <input id="ss-q" type="search" autoComplete="off" placeholder="مثال: باطنة أو رسم قلب" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {data.error && <p className="message error" role="alert">{data.error.message}</p>}
      {!data.data && !data.error && <p className="muted">جارٍ التحميل…</p>}
      {data.data && !groups.length && <p className="muted">لا نتائج مطابقة.</p>}
      <div className="ss-groups" aria-busy={busy || undefined}>
        {groups.map((g) => {
          const isOpen = open.has(g.key) || !!q.trim();
          const prices = g.all.filter((s) => s.priceMode !== 'open').map((s) => Number(s.price));
          const range = prices.length ? (Math.min(...prices) === Math.max(...prices) ? money(prices[0]) : `${money(Math.min(...prices))} – ${money(Math.max(...prices))}`) : '';
          return (
            <details key={g.key} className="ss-group" open={isOpen} onToggle={(e) => { if (!q.trim()) toggle(g.key, (e.currentTarget as HTMLDetailsElement).open); }}>
              <summary>
                <span className="ss-name">{g.spec ? (lang() === 'en' && g.spec.nameEn) || g.spec.nameAr : 'خدمات عامة بدون تخصص'}</span>
                <span className="ss-meta">
                  <span>{`${g.all.length} خدمة`}</span>
                  {g.spec && <span>{`${g.spec.doctorCount ?? 0} طبيب`}</span>}
                  {range && <span><bdi>{range}</bdi>{' ج.م'}</span>}
                </span>
              </summary>
              <div className="ss-body">
                {g.spec && g.all.length > 0 && (
                  <div className="row-actions ss-tools"><button className="btn btn-sm" type="button" disabled={busy} onClick={() => bulk(g.spec)}>تعديل كل الأسعار بنسبة %</button></div>
                )}
                <ServiceLines list={g.list} specs={active} act={act} />
                <AddService spec={g.spec} act={act} />
              </div>
            </details>
          );
        })}
      </div>
    </section>
  );
}
