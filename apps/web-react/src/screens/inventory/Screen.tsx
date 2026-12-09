import { useEffect, useState, type FormEvent } from 'react';
import { api, editRecord, patch, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { money } from '../../lib/format';

type Item = { id: number; sku: string; barcode?: string; edaCode?: string; name: string; category: string; quantity: number; minStock: number; unit: string; unitCost: string | number; branchId?: number; isActive?: boolean };
type Lot = { name: string; lotNumber?: string; expiryDate: string; quantity: number };

const CATS: [string, string][] = [['general', 'عام'], ['drug', 'دواء'], ['supply', 'إمدادات'], ['consumable', 'استهلاكية'], ['equipment', 'معدات']];
const catLabel = (c: string) => CATS.find(([k]) => k === c)?.[1] || c;
const isLow = (i: Item) => Number(i.quantity) <= Number(i.minStock);
const daysLeft = (d: string) => Math.ceil((+new Date(d) - Date.now()) / 86400000);

export function Screen() {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [open, setOpen] = useState<'item' | 'move' | null>(null);
  const [moveSku, setMoveSku] = useState('');
  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 250); return () => clearTimeout(t); }, [q]);

  const items = useLoad(() => {
    const p = new URLSearchParams();
    if (lowOnly) p.set('lowStockOnly', 'true');
    if (query) p.set('q', query);
    return api<Item[]>('/inventory/items?' + p);
  }, `${lowOnly}|${query}`);
  const side = useLoad(() => Promise.all([api<Item[]>('/inventory/items?lowStockOnly=true'), api<Lot[]>('/inventory/expiring?days=90')]));
  const { busy, run } = useAction();
  const [low, expiring] = side.data || [[], []];
  const reloadAll = () => Promise.all([items.reload(), side.reload()]);
  const err = items.error || side.error;

  const n = (f: FormData, k: string) => Number(f.get(k) || 0);
  const s = (f: FormData, k: string) => String(f.get(k) || '').trim();
  const submitItem = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      await api('/inventory/items', { sku: s(f, 'sku'), name: s(f, 'name'), category: s(f, 'category'), unit: s(f, 'unit'), minStock: n(f, 'minStock'), quantity: 0, unitCost: n(f, 'unitCost'), edaCode: s(f, 'edaCode') || undefined, barcode: s(f, 'barcode') || undefined, expiryDate: s(f, 'expiryDate') || null, lotNumber: s(f, 'lotNumber') || null });
      toast.success('تم حفظ الصنف');
      setOpen(null);
      await reloadAll();
    });
  };
  const submitMove = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void run(async () => {
      await api('/inventory/move', { sku: s(f, 'sku'), quantity: n(f, 'quantity'), type: s(f, 'type'), reason: s(f, 'reason'), lotNumber: s(f, 'lotNumber') || null, unitCost: n(f, 'unitCost') });
      toast.success('تم تسجيل حركة المخزون');
      setOpen(null);
      await reloadAll();
    });
  };
  const edit = (it: Item) => run(async () => {
    const saved = await editRecord({
      title: 'تعديل الصنف ' + it.sku, values: it,
      fields: [
        { key: 'name', label: 'الاسم', required: true, maxLength: 200 },
        { key: 'category', label: 'التصنيف', type: 'select', options: CATS },
        { key: 'unit', label: 'الوحدة', required: true, maxLength: 30 },
        { key: 'minStock', label: 'حد إعادة الطلب', type: 'number', min: 0 },
        { key: 'unitCost', label: 'تكلفة الوحدة', type: 'number', min: 0 },
        { key: 'edaCode', label: 'كود هيئة الدواء (EDA)', maxLength: 40 },
        { key: 'barcode', label: 'الباركود', maxLength: 64 },
        { key: 'isActive', label: 'الصنف فعّال', type: 'checkbox', wide: true }
      ],
      save: (payload) => patch('/inventory/items/' + it.id, payload)
    });
    if (saved) { toast.success('تم تعديل الصنف'); await reloadAll(); }
  });
  const startMove = (sku = '') => { setMoveSku(sku); setOpen('move'); };

  return (
    <>
      <div className="page-header page-header-row">
        <h1 className="page-title">المخازن</h1>
        <div className="row-actions">
          <button className="btn btn-primary" type="button" onClick={() => setOpen(open === 'item' ? null : 'item')}>إضافة صنف جديد</button>
          <button className="btn" type="button" onClick={() => (open === 'move' ? setOpen(null) : startMove())}>إدخال / صرف</button>
          <button className="btn" type="button" onClick={() => void reloadAll()}>تحديث البيانات</button>
        </div>
      </div>
      {err && <p className="message error" role="alert">{err.message}</p>}

      {open === 'item' && (
        <section className="panel">
          <div className="panel-title"><span>بيانات الصنف</span></div>
          <form onSubmit={submitItem}>
            <div className="form-grid">
              <div className="field"><label htmlFor="i-sku">الكود (SKU)</label><input id="i-sku" name="sku" required maxLength={80} autoFocus /></div>
              <div className="field"><label htmlFor="i-name">اسم الصنف</label><input id="i-name" name="name" required maxLength={200} /></div>
              <div className="field"><label htmlFor="i-cat">الفئة</label><select id="i-cat" name="category">{CATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
              <div className="field"><label htmlFor="i-unit">الوحدة</label><input id="i-unit" name="unit" defaultValue="piece" /></div>
              <div className="field"><label htmlFor="i-eda">كود هيئة الدواء (EDA)</label><input id="i-eda" name="edaCode" maxLength={40} dir="ltr" /></div>
              <div className="field"><label htmlFor="i-bar">الباركود</label><input id="i-bar" name="barcode" maxLength={64} dir="ltr" autoComplete="off" /></div>
              <div className="field"><label htmlFor="i-min">الحد الأدنى للمخزون</label><input id="i-min" name="minStock" type="number" defaultValue={10} /></div>
              <div className="field"><label htmlFor="i-cost">السعر التكلفة للوحدة</label><input id="i-cost" name="unitCost" type="number" step="0.01" min={0} defaultValue={0} /></div>
              <div className="field"><label htmlFor="i-exp">تاريخ الصلاحية (للدفعة)</label><input id="i-exp" name="expiryDate" type="date" /></div>
              <div className="field"><label htmlFor="i-lot">رقم الدفعة</label><input id="i-lot" name="lotNumber" maxLength={100} /></div>
            </div>
            <div className="actions">
              <button className="btn btn-primary" type="submit" disabled={busy}>حفظ الصنف</button>
              <button className="btn" type="button" onClick={() => setOpen(null)}>إلغاء</button>
            </div>
          </form>
        </section>
      )}

      {open === 'move' && (
        <section className="panel">
          <div className="panel-title"><span>تسجيل حركة مخزون</span></div>
          <form onSubmit={submitMove} key={moveSku}>
            <div className="form-grid">
              <div className="field"><label htmlFor="m-sku">كود الصنف (SKU)</label><input id="m-sku" name="sku" required maxLength={80} defaultValue={moveSku} autoFocus={!moveSku} list="sku-list" /></div>
              <div className="field"><label htmlFor="m-type">نوع الحركة</label><select id="m-type" name="type"><option value="in">إدخال</option><option value="out">صرف</option><option value="adjustment">تعديل رصيد</option></select></div>
              <div className="field"><label htmlFor="m-qty">الكمية</label><input id="m-qty" name="quantity" type="number" step="0.001" min="0.001" required autoFocus={!!moveSku} /></div>
              <div className="field"><label htmlFor="m-lot">رقم الدفعة (للمواد ذات صلاحية)</label><input id="m-lot" name="lotNumber" maxLength={100} /></div>
              <div className="field"><label htmlFor="m-reason">سبب الحركة</label><input id="m-reason" name="reason" placeholder="مثال: توريد جديد / صرف لعيادة" /></div>
              <div className="field"><label htmlFor="m-cost">السعر التكلفة (لإدخال جديد)</label><input id="m-cost" name="unitCost" type="number" step="0.01" min={0} defaultValue={0} /></div>
            </div>
            <datalist id="sku-list">{(items.data || []).map((i) => <option key={i.id} value={i.sku}>{i.name}</option>)}</datalist>
            <div className="actions">
              <button className="btn btn-primary" type="submit" disabled={busy}>تسجيل الحركة</button>
              <button className="btn" type="button" onClick={() => setOpen(null)}>إلغاء</button>
            </div>
          </form>
        </section>
      )}

      <div className="two-col">
        <section className="panel">
          <div className="panel-title"><span>أصناف منخفضة المخزون</span><span className={`badge${low.length ? ' warn' : ''}`}>{low.length}</span></div>
          <div className="table-wrap scroll-y"><table className="plain-table" data-no-search>
            <thead><tr><th>الكود</th><th>الصنف</th><th>الكمية</th><th>الحد الأدنى</th></tr></thead>
            <tbody>{low.length ? low.map((i) => <tr key={i.id}><td className="num"><strong>{i.sku}</strong></td><td>{i.name}</td><td className="num text-danger">{i.quantity}</td><td className="num">{i.minStock}</td></tr>)
              : <tr><td colSpan={4} className="empty">لا توجد أصناف منخفضة المخزون</td></tr>}</tbody>
          </table></div>
        </section>
        <section className="panel">
          <div className="panel-title"><span>تنبيهات قرب انتهاء الصلاحية</span><span className={`badge${expiring.length ? ' warn' : ''}`}>{expiring.length}</span></div>
          <div className="table-wrap scroll-y"><table className="plain-table" data-no-search>
            <thead><tr><th>الصنف</th><th>رقم الدفعة</th><th>تاريخ الانتهاء</th><th>الكمية</th><th>المتبقي (أيام)</th></tr></thead>
            <tbody>{expiring.length ? expiring.map((l, i) => <tr key={i}><td>{l.name}</td><td className="num">{l.lotNumber || '—'}</td><td className="num">{l.expiryDate.slice(0, 10)}</td><td className="num">{l.quantity}</td><td className="num text-danger">{`${daysLeft(l.expiryDate)} يوماً`}</td></tr>)
              : <tr><td colSpan={5} className="empty">لا توجد أصناف قريبة من انتهاء الصلاحية</td></tr>}</tbody>
          </table></div>
        </section>
      </div>

      <section className="panel">
        <div className="panel-title">
          <span>جميع الأصناف</span>
          <div className="toolbar-row">
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="بحث بالكود أو الباركود أو EDA أو الاسم" aria-label="بحث في الأصناف" autoComplete="off" className="inv-search" />
            <label className="check"><input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> عرض المنخفض مخزوناً فقط</label>
          </div>
        </div>
        <div className="table-wrap"><table className="plain-table" data-no-search>
          <thead><tr><th>الكود</th><th>الباركود</th><th>EDA</th><th>الصنف</th><th>الفئة</th><th>الكمية</th><th>الوحدة</th><th>السعر</th><th>الحالة</th><th>الإجراءات</th></tr></thead>
          <tbody>{!items.data ? <tr><td colSpan={10}>جارٍ التحميل...</td></tr> : items.data.length ? items.data.map((i) => (
            <tr key={i.id}>
              <td className="num"><strong>{i.sku}</strong></td><td dir="ltr" className="num">{i.barcode || '—'}</td><td dir="ltr" className="num">{i.edaCode || '—'}</td>
              <td>{i.name}</td><td>{catLabel(i.category)}</td>
              <td className={`num${isLow(i) ? ' text-danger' : ''}`}>{i.quantity}</td><td>{i.unit}</td><td className="num">{money(i.unitCost)}</td>
              <td><span className={`badge${isLow(i) ? ' warn' : ''}`}>{isLow(i) ? 'منخفض' : 'طبيعي'}</span></td>
              <td className="row-actions">
                <button className="btn btn-sm" type="button" onClick={() => void edit(i)}>تعديل</button>
                <button className="btn btn-sm" type="button" onClick={() => startMove(i.sku)}>حركة</button>
              </td>
            </tr>
          )) : <tr><td colSpan={10} className="empty">لا توجد أصناف</td></tr>}</tbody>
        </table></div>
      </section>
    </>
  );
}
