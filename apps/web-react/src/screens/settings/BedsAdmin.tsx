import { useMemo, useRef, useState, type FormEvent } from 'react';
import { api, confirmDialog, hasRole, toast } from '../../lib/legacy';
import { useAction, useLive, useLoad } from '../../lib/hooks';
import { nextCode } from './bed-code';

type Bed = { id: number; code: string; ward: string; status: string; building: string; floor: string; room: string; unitType: string; patientName?: string | null };
type Draft = { code: string; ward: string; unitType: string; building: string; floor: string; room: string };

const UNIT: Array<[string, string]> = [['inpatient', 'جناح داخلي'], ['icu', 'عناية مركزة'], ['intermediate', 'عناية متوسطة'], ['nursery', 'حضانة'], ['dialysis', 'غسيل كلى']];
const UNIT_LABEL = Object.fromEntries(UNIT);
const STATUS: Record<string, [string, string]> = {
  available: ['متاح', 'success'], occupied: ['مشغول', 'info'], reserved: ['محجوز', 'warn'], maintenance: ['صيانة', 'danger'], cleaning: ['تنظيف', 'warn']
};
const UNNAMED = ['المبنى الرئيسي', 'غير محدد', 'غير محددة'];
const EMPTY: Draft = { code: '', ward: '', unitType: 'inpatient', building: '', floor: '', room: '' };
const named = (v: string) => (UNNAMED.includes(v) ? '' : v);

/**
 * Settings → beds: the layout the ward's bed map and admissions read from. Managers add, edit and
 * delete beds; status (cleaning, maintenance) is still changed from the ward screen.
 */
export function BedsAdmin() {
  const beds = useLoad(() => api<Bed[]>('/beds'));
  useLive('beds', () => void beds.reload());
  const { busy, run } = useAction();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [editing, setEditing] = useState<Bed | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  const list = useMemo(() => beds.data || [], [beds.data]);
  const wards = useMemo(() => [...new Set(list.map((b) => b.ward))].sort(), [list]);
  const buildings = useMemo(() => [...new Set(list.map((b) => named(b.building)).filter(Boolean))].sort(), [list]);
  const counts = useMemo(() => list.reduce<Record<string, number>>((acc, b) => ({ ...acc, [b.status]: (acc[b.status] || 0) + 1 }), {}), [list]);

  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [k]: e.target.value }));
  const cancel = () => { setEditing(null); setDraft(EMPTY); };
  const startEdit = (b: Bed) => {
    setEditing(b);
    setDraft({ code: b.code, ward: b.ward, unitType: b.unitType, building: named(b.building), floor: named(b.floor), room: named(b.room) });
    codeRef.current?.focus();
  };

  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = { ...draft, code: draft.code.trim(), ward: draft.ward.trim(), building: draft.building.trim(), floor: draft.floor.trim(), room: draft.room.trim() };
    void run(async () => {
      if (editing) {
        await api(`/beds/${editing.id}`, body, { method: 'PATCH' });
        toast.success(`تم تعديل السرير ${body.code}`);
        cancel();
      } else {
        await api('/beds', body);
        toast.success(`تمت إضافة السرير ${body.code}`);
        // Keep the ward and location, and move to the next code, for adding a row of beds quickly.
        setDraft((d) => ({ ...d, code: nextCode(body.code) }));
        codeRef.current?.focus();
      }
      await beds.reload();
    });
  };

  const remove = async (b: Bed) => {
    if (!await confirmDialog('حذف السرير', `سيُحذف السرير ${b.code} من ${b.ward}. السرير الذي سبق إدخال مريض عليه لا يُحذف؛ حوّل حالته إلى صيانة من شاشة الأقسام الداخلية.`, 'حذف')) return;
    void run(async () => {
      await api(`/beds/${b.id}`, undefined, { method: 'DELETE' });
      toast.success(`تم حذف السرير ${b.code}`);
      if (editing?.id === b.id) cancel();
      await beds.reload();
    });
  };

  // Settings opens for general managers and super admins (nav.tsx); both hold bed:configure.
  if (!hasRole('general_manager')) return null;
  // Inpatient is not in the hospital's contract: the panel has nothing to manage.
  if (beds.error?.code === 'MODULE_DISABLED') return null;
  return (
    <section className="panel" id="beds" aria-labelledby="beds-title">
      <div className="panel-title">
        <span id="beds-title">الأسرّة</span>
        <button className="btn" type="button" onClick={() => void beds.reload()}>تحديث</button>
      </div>
      <p className="list-meta">الأسرّة التي تظهر في خريطة الأقسام الداخلية ويُدخل عليها المرضى. حالة السرير (تنظيف، صيانة) تتغير من شاشة الأقسام الداخلية.</p>

      <form className="beds-form" onSubmit={save} aria-label={editing ? 'تعديل سرير' : 'إضافة سرير'}>
          <div className="field"><label htmlFor="bd-code">كود السرير *</label>
            <input id="bd-code" ref={codeRef} required maxLength={20} dir="ltr" placeholder="M-05" value={draft.code} onChange={set('code')} autoComplete="off" /></div>
          <div className="field"><label htmlFor="bd-ward">القسم *</label>
            <input id="bd-ward" required maxLength={50} list="bd-wards" placeholder="الباطنة" value={draft.ward} onChange={set('ward')} autoComplete="off" /></div>
          <div className="field"><label htmlFor="bd-unit">نوع الوحدة</label>
            <select id="bd-unit" value={draft.unitType} onChange={set('unitType')} data-no-search>{UNIT.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          <div className="field"><label htmlFor="bd-bld">المبنى</label>
            <input id="bd-bld" maxLength={100} list="bd-buildings" placeholder="المبنى الرئيسي" value={draft.building} onChange={set('building')} autoComplete="off" /></div>
          <div className="field"><label htmlFor="bd-floor">الدور</label>
            <input id="bd-floor" maxLength={50} value={draft.floor} onChange={set('floor')} autoComplete="off" /></div>
          <div className="field"><label htmlFor="bd-room">الغرفة</label>
            <input id="bd-room" maxLength={50} value={draft.room} onChange={set('room')} autoComplete="off" /></div>
          <div className="field beds-form-actions">
            <button className="btn btn-primary" type="submit" disabled={busy}>{editing ? 'حفظ التعديلات' : 'إضافة سرير'}</button>
            {editing && <button className="btn" type="button" onClick={cancel}>إلغاء</button>}
          </div>
          <datalist id="bd-wards">{wards.map((w) => <option key={w} value={w} />)}</datalist>
          <datalist id="bd-buildings">{buildings.map((w) => <option key={w} value={w} />)}</datalist>
        </form>

      {beds.error ? <p className="message error" role="alert">{beds.error.message}</p>
        : !beds.data ? <p className="muted">جارٍ التحميل…</p>
          : !list.length ? <p className="muted">لا أسرّة بعد. أضف أول سرير من النموذج بالأعلى.</p>
            : <>
              <p className="list-meta num beds-count">{`${list.length} سرير · ${counts.available || 0} متاح · ${counts.occupied || 0} مشغول`}</p>
              <div className="beds-scroll">
                <table>
                  <thead><tr><th>السرير</th><th>القسم</th><th>نوع الوحدة</th><th>المكان</th><th>الحالة</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
                  <tbody>
                    {list.map((b) => {
                      const [label, tone] = STATUS[b.status] || [b.status, ''];
                      const place = [named(b.building), b.floor && named(b.floor) && `الدور ${b.floor}`, b.room && named(b.room) && `غرفة ${b.room}`].filter(Boolean).join(' · ');
                      return (
                        <tr key={b.id} className={editing?.id === b.id ? 'is-editing' : undefined}>
                          <td><strong><bdi>{b.code}</bdi></strong></td>
                          <td>{b.ward}</td>
                          <td>{UNIT_LABEL[b.unitType] || b.unitType}</td>
                          <td>{place || '—'}</td>
                          <td><span className={`badge ${tone}`}>{label}</span>{b.patientName && <div className="list-meta">{b.patientName}</div>}</td>
                            <td className="row-actions">
                              <button className="btn btn-sm" type="button" disabled={busy || b.status === 'occupied'} title={b.status === 'occupied' ? 'السرير مشغول، يُعدَّل بعد خروج المريض' : undefined} onClick={() => startEdit(b)}>تعديل</button>
                              <button className="btn btn-sm" type="button" disabled={busy || b.status === 'occupied'} onClick={() => void remove(b)}>حذف</button>
                            </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>}
    </section>
  );
}
