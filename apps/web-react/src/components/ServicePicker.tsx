import { useEffect, useState } from 'react';
import { api } from '../lib/legacy';
import { useAction } from '../lib/hooks';
import { Sheet } from './Sheet';
import './service-picker.css';

/** Names saved with HTML codes (e.g. "&amp;" from an import) show as plain text. */
export const plainText = (s?: string | null) => String(s ?? '').replace(/&(amp;)+/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'");

type Svc = { id: number; code?: string; nameAr?: string; name_ar?: string; price?: string };
export type PickerPanel = { id: number; name: string; serviceIds: Array<number | undefined>; testNames: string[] };
type Props = { title: string; category: 'lab' | 'radiology'; noun: string; panels?: PickerPanel[]; onClose(): void; onSend(serviceIds: number[]): Promise<void> };

/**
 * Add services to a lab or radiology order: a wide searchable list with multi-select (instead of a small
 * dropdown). What is picked becomes a new invoice for the treasury.
 */
export function ServicePicker({ open, ...props }: Props & { open: boolean }) {
  return <Sheet title={props.title} open={open} onClose={props.onClose} wide><PickerBody {...props} /></Sheet>;
}

const norm = (s: string) => s.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');

function PickerBody({ category, noun, panels = [], onClose, onSend }: Props) {
  const [services, setServices] = useState<Svc[] | null>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState('');
  const { busy, run } = useAction();
  useEffect(() => {
    api<Svc[]>(`/services?category=${category}`).then(setServices).catch((e: Error) => setError(e.message));
  }, [category]);
  const rows: Array<{ key: string; name: string; sub: string; price?: string }> = [
    ...panels.map((p) => ({ key: `p${p.id}`, name: plainText(p.name), sub: `باقة · ${p.testNames.length} ${noun}` })),
    ...(services || []).map((x) => ({ key: `s${x.id}`, name: plainText(x.nameAr || x.name_ar), sub: x.code || '', price: x.price }))
  ].filter((r) => !q.trim() || norm(`${r.name} ${r.sub}`).includes(norm(q.trim())));
  const toggle = (k: string) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  const send = () => void run(async () => {
    setError('');
    const ids: number[] = [];
    for (const k of picked) {
      if (k[0] === 's') { ids.push(Number(k.slice(1))); continue; }
      const panel = panels.find((p) => `p${p.id}` === k)!;
      const unlinked = panel.testNames.filter((_, i) => !panel.serviceIds[i]);
      if (unlinked.length) { setError(`اربط هذه الخدمات بقائمة الأسعار أولاً: ${unlinked.join('، ')}`); return; }
      ids.push(...(panel.serviceIds as number[]));
    }
    if (!ids.length) { setError('اختر خدمة واحدة على الأقل'); return; }
    try { await onSend([...new Set(ids)]); } catch (e) { setError((e as Error).message); }
  });
  return (
    <div className="svc-pick">
      <input type="search" className="svc-pick-q" placeholder="ابحث بالاسم أو الكود…" aria-label="بحث الخدمات" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="svc-pick-list" role="listbox" aria-multiselectable="true" aria-label="الخدمات">
        {!services && !error ? <div className="muted">جارٍ التحميل…</div> : rows.length ? rows.map((r) => (
          <label key={r.key} className={`svc-pick-row${picked.includes(r.key) ? ' on' : ''}`} role="option" aria-selected={picked.includes(r.key)}>
            <input type="checkbox" checked={picked.includes(r.key)} onChange={() => toggle(r.key)} />
            <span className="svc-pick-name"><bdi>{r.name}</bdi>{r.sub && <small className="muted"><bdi>{r.sub}</bdi></small>}</span>
            {r.price != null && <span className="svc-pick-price">{r.price}</span>}
          </label>
        )) : <div className="muted">لا توجد نتائج</div>}
      </div>
      {error && <p className="message error" role="alert">{error}</p>}
      <div className="actions svc-pick-foot">
        <span className="muted">{picked.length ? `تم اختيار ${picked.length}` : 'اختر خدمة أو أكثر'}</span>
        <button className="btn" type="button" onClick={onClose}>إلغاء</button>
        <button className="btn btn-primary" type="button" disabled={busy || !picked.length} onClick={send}>إرسال للخزنة</button>
      </div>
    </div>
  );
}
