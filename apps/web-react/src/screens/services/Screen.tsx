import { memo, useMemo, useState, type FormEvent } from 'react';
import { amountField, api, ask, confirmDialog, editRecord, notice, patch, reasonField, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';

type Service = {
  id: number; code: string; nameAr: string; nameEn?: string; category: string; specialty?: string | null; specialtyCode?: string | null; visitKind?: string;
  price: string; priceMode?: string; minPrice?: string | null; maxPrice?: string | null; vatRate?: string | number; doctorShareType?: string; doctorShareValue?: string | number; isActive?: boolean;
};
type Cost = { serviceId: number; name: string; cost: string };
type Spec = { nameAr: string };

const CATS: Record<string, string> = {
  clinic: 'العيادات الخارجية', dental: 'الأسنان', emergency: 'الطوارئ', lab: 'المعمل', radiology: 'الأشعة', pharmacy: 'الصيدلية', inpatient: 'الإقامة الداخلية',
  intermediate: 'العناية المتوسطة', icu: 'العناية المركزة', nursery: 'الحضانة', dialysis: 'غسيل الكلى', room: 'غرفة وسرير', nursing: 'تمريض',
  procedure: 'إجراء طبي', other: 'أخرى'
};
const NEW_CATS: Record<string, string> = { ...CATS, room: 'رسم غرفة وسرير (يومي)', nursing: 'خدمة تمريضية' };
const money = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n.toFixed(2) : '0.00'; };
const norm = (v: unknown) => String(v ?? '').normalize('NFKC').toLocaleLowerCase('ar-EG').replace(/\s+/g, ' ').trim();
const collator = new Intl.Collator('ar', { sensitivity: 'base', numeric: true });

type RowProps = { x: Service; costs: Cost[]; specs: Spec[]; act(fn: () => Promise<unknown>, ok: string): void };
const ServiceRow = memo(function ServiceRow({ x, costs, specs, act }: RowProps) {
  const variable = x.priceMode !== 'fixed';
  const name = x.nameAr || '';
  const toggleVariable = (on: boolean) => act(async () => {
    const body: Record<string, string> = { priceMode: on ? 'variable' : 'fixed', reason: on ? 'تفعيل القيمة المتغيرة' : 'إلغاء القيمة المتغيرة' };
    if (on) {
      const b = await ask({
        title: 'حدود القيمة المتغيرة (اختياري)', saveLabel: 'حفظ', message: 'اتركها فارغة للسماح بأي قيمة. أي سعر خارج الحدود يحتاج موافقة مشرف في الاستقبال.',
        fields: [{ name: 'minPrice', label: 'الحد الأدنى', type: 'number', step: '0.01', min: 0 }, { name: 'maxPrice', label: 'الحد الأقصى', type: 'number', step: '0.01', min: 0 }]
      });
      if (!b) return false;
      if (b.minPrice) body.minPrice = String(b.minPrice);
      if (b.maxPrice) body.maxPrice = String(b.maxPrice);
    }
    await api(`/services/${x.id}/open-pricing`, body, { method: 'PUT' });
  }, on ? 'الاستقبال يقدر يعدل قيمة هذه الخدمة' : 'قيمة الخدمة ثابتة');
  const changePrice = () => act(async () => {
    const v = await ask({ title: `تغيير السعر · ${name}`, saveLabel: 'حفظ السعر', fields: [amountField('السعر الجديد (ج.م)', money(x.price)), reasonField('سبب التغيير')] });
    if (!v) return false;
    await api(`/services/${x.id}/price`, { price: v.amount, reason: v.reason }, { method: 'PUT' });
  }, 'تم تسجيل السعر الجديد');
  const changeVat = () => act(async () => {
    const v = await ask({ title: `تغيير الضريبة · ${name}`, saveLabel: 'حفظ الضريبة', fields: [{ name: 'rate', label: 'نسبة الضريبة (%) — 0 للمعفاة', type: 'number', step: '0.01', min: 0, max: 100, required: true, value: x.vatRate ?? 0 }, reasonField('سبب التغيير')] });
    if (!v) return false;
    const rate = Number(v.rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('النسبة يجب أن تكون بين 0 و100');
    await api(`/services/${x.id}/vat`, { vatRate: rate, reason: v.reason }, { method: 'PUT' });
  }, 'تم تسجيل نسبة الضريبة');
  const changeShare = () => act(async () => {
    const v = await ask({
      title: `نصيب الطبيب · ${name}`, saveLabel: 'حفظ النصيب',
      fields: [
        { name: 'type', label: 'نوع النصيب', type: 'select', value: x.doctorShareType || 'none', options: [['none', 'بدون'], ['percent', 'نسبة مئوية %'], ['fixed', 'مبلغ ثابت (ج.م)']] },
        { name: 'value', label: 'القيمة (نسبة أو مبلغ)', type: 'number', step: '0.01', min: 0, value: x.doctorShareValue ?? 0 }, reasonField('سبب التغيير')
      ]
    });
    if (!v) return false;
    await api(`/services/${x.id}/doctor-share`, { type: v.type, value: Number(v.value || 0), reason: v.reason }, { method: 'PUT' });
  }, 'تم حفظ نصيب الطبيب');
  const editCosts = () => act(async () => {
    const v = await ask({ title: `تكلفة الموردين · ${name}`, saveLabel: 'حفظ', fields: [{ name: 'lines', label: 'كل مورد في سطر: الاسم | التكلفة', type: 'textarea', value: costs.map((c) => `${c.name} | ${c.cost}`).join('\n') }] });
    if (!v) return false;
    const providers = String(v.lines || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [n, c] = l.split('|').map((s) => s.trim()); return { name: n, cost: String(Number(c)) }; });
    if (providers.some((p) => !p.name || p.cost === 'NaN')) throw new Error('اكتب كل سطر بصيغة: الاسم | التكلفة');
    await api(`/external-costs/services/${x.id}`, { providers }, { method: 'PUT' });
  }, 'تم حفظ التكلفة');
  const history = () => act(async () => {
    const h = await api<Array<{ old_price?: string; new_price: string; reason?: string }>>(`/services/${x.id}/history`);
    await notice(h.length ? `سجل الأسعار · ${name}` : 'سجل الأسعار', h.length ? h.map((r) => `${r.old_price ?? '—'} ← ${r.new_price}${r.reason ? ` | ${r.reason}` : ''}`).join('\n') : 'لا يوجد سجل أسعار لهذه الخدمة.');
    return false;
  }, '');
  const edit = () => act(async () => {
    const r = await editRecord({
      title: `تعديل الخدمة ${x.code || ''}`,
      values: { ...x, specialty: x.specialtyCode ? x.specialty : '' },
      fields: [
        { key: 'nameAr', label: 'الاسم بالعربية', required: true, maxLength: 160 }, { key: 'nameEn', label: 'الاسم بالإنجليزية', maxLength: 160 },
        { key: 'category', label: 'التصنيف', type: 'select', options: Object.entries(CATS) },
        { key: 'specialty', label: 'التخصص', type: 'select', options: [['', '— اختر التخصص —'], ...specs.map((c): [string, string] => [c.nameAr, c.nameAr])] },
        { key: 'isActive', label: 'الخدمة فعّالة', type: 'checkbox', wide: true }
      ],
      save: (payload) => patch(`/services/${x.id}`, payload)
    });
    if (!r) return false;
  }, 'تم تعديل الخدمة');

  return (
    <tr>
      <td dir="auto">{name}</td>
      {!x.specialty ? <td>{x.category === 'clinic' ? 'بدون تخصص' : '—'}</td>
        : !x.specialtyCode ? <td className="spec-unmatched" title="اختر التخصص من القائمة عبر زر تعديل">{`${x.specialty} · غير مطابق للكتالوج`}</td>
          : <td>{x.specialty}</td>}
      <td><bdi>{x.code}</bdi></td>
      <td className="price-cell">
        <div>{`${money(x.price)} ج.م`}</div>
        <label className="muted"><input type="checkbox" checked={variable} onChange={(e) => toggleVariable(e.target.checked)} /> قيمة متغيرة</label>
        {variable && (x.minPrice != null || x.maxPrice != null) && <div className="muted">{`الحدود: ${x.minPrice != null ? money(x.minPrice) : '—'} – ${x.maxPrice != null ? money(x.maxPrice) : '—'}`}</div>}
        {!!costs.length && <div className="muted">{`تكلفة: ${costs.map((c) => `${c.name} ${money(c.cost)}`).join(' · ')}`}</div>}
      </td>
      <td>{Number(x.vatRate) > 0 ? `${Number(x.vatRate)}%` : 'معفاة'}</td>
      <td>{x.doctorShareType === 'percent' ? `${Number(x.doctorShareValue)}%` : x.doctorShareType === 'fixed' ? `${money(x.doctorShareValue)} ج.م` : '—'}</td>
      <td><div className="row-actions">
        <button className="btn" type="button" onClick={changePrice}>تغيير السعر</button>
        <button className="btn" type="button" onClick={changeVat}>تغيير الضريبة</button>
        <button className="btn" type="button" onClick={changeShare}>نصيب الطبيب</button>
        <button className="btn" type="button" onClick={editCosts}>تكلفة الموردين</button>
        <button className="btn" type="button" onClick={history}>السجل</button>
        <button className="btn" type="button" onClick={edit}>تعديل</button>
      </div></td>
    </tr>
  );
});

export function Screen() {
  const data = useLoad(async () => {
    const [services, costs] = await Promise.all([api<Service[]>('/services'), api<Cost[]>('/external-costs/services').catch(() => [] as Cost[])]);
    return { services: Array.isArray(services) ? services : [], costs };
  });
  const specs = useLoad(() => api<Spec[]>('/specialties/catalog').catch(() => [] as Spec[]));
  const { busy, run } = useAction();
  const [f, setF] = useState({ q: '', cat: '', min: '', max: '', sort: 'default' });
  const [newCat, setNewCat] = useState('clinic');
  const all = useMemo(() => data.data?.services || [], [data.data]);
  const costs = data.data?.costs || [];
  const specList = specs.data || [];

  const reload = data.reload;
  const act = useMemo(() => (fn: () => Promise<unknown>, ok: string) => void run(async () => {
    if ((await fn()) === false) return;
    if (ok) toast.success(ok);
    await reload();
  }), [run, reload]);

  const list = useMemo(() => {
    const q = norm(f.q);
    const min = f.min.trim() ? Number(f.min) : null;
    const max = f.max.trim() ? Number(f.max) : null;
    const rows = all.filter((s) => {
      const price = Number(s.price);
      if (q && !norm([s.nameAr, s.nameEn, s.code, s.specialty].join(' ')).includes(q)) return false;
      if (f.cat && s.category !== f.cat) return false;
      if (min !== null && Number.isFinite(min) && price < min) return false;
      if (max !== null && Number.isFinite(max) && price > max) return false;
      return true;
    });
    if (f.sort === 'name') rows.sort((a, b) => collator.compare(a.nameAr || '', b.nameAr || ''));
    if (f.sort === 'priceAsc') rows.sort((a, b) => Number(a.price) - Number(b.price) || collator.compare(a.nameAr || '', b.nameAr || ''));
    if (f.sort === 'priceDesc') rows.sort((a, b) => Number(b.price) - Number(a.price) || collator.compare(a.nameAr || '', b.nameAr || ''));
    return rows;
  }, [all, f]);
  const order = [...Object.keys(CATS), ...[...new Set(list.map((x) => x.category))].filter((k) => !(k in CATS))];
  const clinic = all.filter((s) => s.category === 'clinic');
  const special = clinic.filter((s) => s.specialty);
  const general = (code: string) => { const s = clinic.find((x) => x.code === code); return s ? money(s.price) : ''; };

  const saveGeneral = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const applyToAll = fd.get('applyToAll') === 'on';
    act(async () => {
      if (applyToAll && special.length && !(await confirmDialog('توحيد الأسعار', `سيتم إلغاء الأسعار الخاصة (حتى ${special.length}) ونصيب الطبيب المسجل عليها، للأنواع التي أدخلت سعرها.`))) return false;
      await api('/services/clinic-general', { exam: String(fd.get('exam')).trim() || undefined, consultation: String(fd.get('cons')).trim() || undefined, applyToAll, reason: 'تحديث السعر العام' }, { method: 'PUT' });
    }, 'تم حفظ السعر العام');
  };
  const saveException = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    act(() => api('/services/clinic-exception', { specialty: fd.get('specialty'), visitKind: fd.get('kind'), price: String(fd.get('price')).trim(), reason: 'سعر خاص بالتخصص' }, { method: 'PUT' }), 'تم حفظ السعر الخاص');
  };
  const addService = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const v = (k: string) => String(fd.get(k) || '').trim();
    act(async () => {
      await api('/services', {
        code: v('code'), nameAr: v('nameAr'), nameEn: v('nameEn') || undefined, category: v('category'),
        visitKind: v('category') === 'clinic' ? v('visitKind') : undefined, price: v('price'), priceVariable: fd.get('priceVariable') === 'on',
        vatRate: Number(v('vatRate')) || 0, specialty: v('specialty') || undefined
      });
      form.reset(); setNewCat('clinic');
    }, 'تمت إضافة الخدمة بنجاح');
  };

  return (
    <div className="services-layout">
      <div className="stack">
        <section className="panel">
          <h2>سعر العيادات الخارجية الموحّد</h2>
          <form onSubmit={saveGeneral} key={`g-${general('CLINIC-ALL-EXAM')}-${general('CLINIC-ALL-CONS')}`}>
            <div className="field-row">
              <div className="field"><label htmlFor="sv-exam">الكشف (ج.م)</label><input id="sv-exam" name="exam" inputMode="decimal" defaultValue={general('CLINIC-ALL-EXAM')} /></div>
              <div className="field"><label htmlFor="sv-cons">الاستشارة (ج.م)</label><input id="sv-cons" name="cons" inputMode="decimal" defaultValue={general('CLINIC-ALL-CONS')} /></div>
            </div>
            <label className="check"><input type="checkbox" name="applyToAll" /> طبّقه على كل التخصصات وألغِ الأسعار الخاصة</label>
            <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ السعر العام</button></div>
          </form>
          <h3>سعر خاص لتخصص مختلف</h3>
          <form onSubmit={saveException}>
            <div className="field-row">
              <div className="field"><label htmlFor="sv-exs">التخصص</label><select id="sv-exs" name="specialty" required><option value="">— اختر —</option>{specList.map((c) => <option key={c.nameAr}>{c.nameAr}</option>)}</select></div>
              <div className="field"><label htmlFor="sv-exk">النوع</label><select id="sv-exk" name="kind" data-no-search><option value="exam">كشف</option><option value="consultation">استشارة</option></select></div>
              <div className="field"><label htmlFor="sv-exp">السعر (ج.م)</label><input id="sv-exp" name="price" required inputMode="decimal" /></div>
            </div>
            <div className="actions"><button className="btn" type="submit" disabled={busy}>حفظ السعر الخاص</button></div>
          </form>
          <p>{special.length ? `تخصصات بسعر خاص (${special.length})` : 'كل التخصصات على السعر العام.'}</p>
          {special.map((s) => (
            <div className="row-actions exception" key={s.id}>
              <span>{`${s.specialty} · ${s.visitKind === 'consultation' ? 'استشارة' : 'كشف'} · ${money(s.price)} ج.م`}</span>
              <button className="btn" type="button" onClick={() => act(() => api(`/services/${s.id}/use-general`, {}), 'رجع للسعر العام')}>رجّع للعام</button>
            </div>
          ))}
        </section>
        <section className="panel">
          <h2>إضافة خدمة جديدة</h2>
          <form onSubmit={addService}>
            <div className="field-row">
              <div className="field"><label htmlFor="sv-code">الكود *</label><input id="sv-code" name="code" required maxLength={40} placeholder="مثال: LAB-CBC" /></div>
              <div className="field"><label htmlFor="sv-name">اسم الخدمة *</label><input id="sv-name" name="nameAr" required maxLength={160} placeholder="اسم الخدمة بالعربية" /></div>
            </div>
            <div className="field-row">
              <div className="field"><label htmlFor="sv-cat">القسم *</label><select id="sv-cat" name="category" value={newCat} onChange={(e) => setNewCat(e.target.value)}>{Object.entries(NEW_CATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
              <div className="field">
                <label htmlFor="sv-price">السعر (ج.م) *</label><input id="sv-price" name="price" required inputMode="decimal" placeholder="0.00" />
                <label className="muted check"><input type="checkbox" name="priceVariable" /> قيمة متغيرة</label>
              </div>
              <div className="field"><label htmlFor="sv-vat">ضريبة القيمة المضافة (%)</label><input id="sv-vat" name="vatRate" inputMode="decimal" defaultValue="0" /></div>
            </div>
            {newCat === 'clinic' && <div className="field"><label htmlFor="sv-vk">نوع خدمة العيادة</label><select id="sv-vk" name="visitKind" data-no-search><option value="exam">كشف</option><option value="consultation">استشارة</option></select></div>}
            <div className="field-row">
              <div className="field"><label htmlFor="sv-en">الاسم بالإنجليزية</label><input id="sv-en" name="nameEn" maxLength={160} placeholder="Service name (EN)" /></div>
              <div className="field"><label htmlFor="sv-spec">التخصص (من القائمة الموحّدة)</label><select id="sv-spec" name="specialty"><option value="">— بدون تخصص —</option>{specList.map((c) => <option key={c.nameAr}>{c.nameAr}</option>)}</select></div>
            </div>
            <div className="actions">
              <button className="btn btn-primary" type="submit" disabled={busy}>حفظ الخدمة</button>
              <button className="btn" type="reset" onClick={() => setNewCat('clinic')}>مسح</button>
            </div>
          </form>
        </section>
      </div>
      <div className="stack">
        <section className="panel">
          <div className="panel-title"><span>الخدمات المسجلة</span><button className="btn" type="button" onClick={() => void data.reload()}>تحديث</button></div>
          <div className="service-filters" role="search" aria-label="بحث وتصفية الخدمات">
            <div className="field search"><label htmlFor="sf-q">بحث بالاسم أو الكود أو التخصص</label><input id="sf-q" type="search" autoComplete="off" placeholder="اكتب اسم الخدمة أو كودها…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></div>
            <div className="field"><label htmlFor="sf-cat">القسم</label><select id="sf-cat" value={f.cat} onChange={(e) => setF({ ...f, cat: e.target.value })}><option value="">كل الأقسام</option>{Object.entries(CATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div className="field"><label htmlFor="sf-min">أقل سعر</label><input id="sf-min" type="number" min={0} step="0.01" inputMode="decimal" placeholder="من" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /></div>
            <div className="field"><label htmlFor="sf-max">أعلى سعر</label><input id="sf-max" type="number" min={0} step="0.01" inputMode="decimal" placeholder="إلى" value={f.max} onChange={(e) => setF({ ...f, max: e.target.value })} /></div>
            <div className="field"><label htmlFor="sf-sort">الترتيب</label><select id="sf-sort" data-no-search value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value })}><option value="default">القسم والاسم</option><option value="name">الاسم</option><option value="priceAsc">السعر: الأقل أولًا</option><option value="priceDesc">السعر: الأعلى أولًا</option></select></div>
            <button className="btn" type="button" onClick={() => setF({ q: '', cat: '', min: '', max: '', sort: 'default' })}>مسح الفلاتر</button>
          </div>
          {data.error && <p className="message error" role="alert">{data.error.message}</p>}
          <p className="service-filter-meta" aria-live="polite">{data.data ? `عرض ${list.length} من ${all.length} خدمة` : 'جارٍ التحميل…'}</p>
          <div className="groups">
            {data.data && !list.length && <p className="muted center">{all.length ? 'لا توجد خدمات مطابقة للفلاتر الحالية.' : 'لا توجد خدمات مسجلة بعد.'}</p>}
            {order.map((cat) => {
              const rows = list.filter((x) => x.category === cat);
              if (!rows.length) return null;
              return (
                <section className="price-group" key={cat}>
                  <h3><span>{CATS[cat] || cat}</span><small>{`${rows.length} خدمة`}</small></h3>
                  <div className="scroll-box">
                    <table className="services-table" data-no-search>
                      <thead><tr><th>الخدمة</th><th>التخصص</th><th>الكود</th><th>السعر</th><th>الضريبة</th><th>نصيب الطبيب</th><th>إجراءات</th></tr></thead>
                      <tbody>{rows.map((x) => <ServiceRow key={x.id} x={x} costs={costs.filter((c) => c.serviceId === x.id)} specs={specList} act={act} />)}</tbody>
                    </table>
                  </div>
                </section>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
