import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../lib/legacy';

export type PatientHit = { id: number; fullName: string; mrn: string; phone?: string; nationalId?: string };

type Props = { id?: string; label?: string; required?: boolean; value: PatientHit | null; onChange(p: PatientHit | null): void; autoFocus?: boolean };

/** Accessible patient search (combobox): type 2+ characters of a name, MRN, phone or national ID. */
export function PatientPicker({ id, label = 'المريض', required, value, onChange, autoFocus }: Props) {
  const auto = useId();
  const inputId = id || `pp-${auto}`;
  const listId = `${inputId}-list`;
  const [q, setQ] = useState(value ? `${value.fullName} · ${value.mrn}` : '');
  const [hits, setHits] = useState<PatientHit[] | null>(null);
  const [active, setActive] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const term = q.trim();
    if (value || term.length < 2) return;
    const n = ++seq.current;
    const t = setTimeout(() => {
      api<PatientHit[]>(`/patients?q=${encodeURIComponent(term)}&limit=8`)
        .then((r) => { if (n === seq.current) { setHits(r); setActive(0); } })
        .catch(() => { if (n === seq.current) setHits([]); });
    }, 300);
    return () => clearTimeout(t);
  }, [q, value]);

  const pick = (p: PatientHit) => { onChange(p); setQ(`${p.fullName} · ${p.mrn}`); setHits(null); };
  const open = !value && !!hits && q.trim().length >= 2;

  return (
    <div className="field patient-picker">
      <label htmlFor={inputId}>{required ? `${label} *` : label}</label>
      <input
        id={inputId} type="search" autoComplete="off" required={required} autoFocus={autoFocus}
        role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={open && hits?.length ? `${listId}-${active}` : undefined}
        placeholder="الاسم أو الرقم الطبي أو الهاتف" value={q}
        onChange={(e) => { setQ(e.target.value); if (value) onChange(null); if (e.target.value.trim().length < 2) setHits(null); }}
        onKeyDown={(e) => {
          if (!open || !hits?.length) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter') { e.preventDefault(); pick(hits[active]); }
          else if (e.key === 'Escape') setHits(null);
        }}
      />
      {open && (
        <ul className="picker-list" id={listId} role="listbox">
          {hits!.length ? hits!.map((p, i) => (
            <li key={p.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
              onMouseDown={(e) => { e.preventDefault(); pick(p); }} onMouseEnter={() => setActive(i)}>
              <strong>{p.fullName}</strong><span className="num">{p.mrn}</span>{p.phone && <span className="num">{p.phone}</span>}
            </li>
          )) : <li className="empty" role="option" aria-disabled="true" aria-selected="false">لا توجد نتائج</li>}
        </ul>
      )}
    </div>
  );
}
