/**
 * The shared dialogs, in React. Replaces apps/web/assets/js/edit-dialog.js (HospitalEdit: form dialog, ask, confirm,
 * notice, patient edit) and apps/web/assets/js/edit.js (Edit: the "تعديل" dialog that sends only what changed),
 * with the same markup and classes, so they look the same. Both are also put on window for src/runtime/treasury.ts.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import './dialogs.css';

/* ------------------------------------------------------------------ HospitalEdit (edit-dialog.js) */

export type EditField = {
  name: string; label: string; type?: string; required?: boolean; value?: unknown; maxLength?: number;
  options?: Array<[string, string]>; hint?: string; step?: string | number; min?: number | string; [k: string]: unknown;
};
type FormOpts = { title: string; fields: EditField[]; onSave(values: Record<string, string>): Promise<unknown> | unknown; saveLabel?: string; message?: string };

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function FormField({ field }: { field: EditField }) {
  const common = {
    id: `ed-${field.name}`, name: field.name, dir: 'auto', required: !!field.required,
    defaultValue: field.value == null ? '' : String(field.value)
  };
  let input;
  if (field.type === 'select') {
    input = <select {...common}>{(field.options || []).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>;
  } else if (field.type === 'textarea') {
    input = <textarea {...common} rows={3} maxLength={field.maxLength} />;
  } else {
    input = (
      <input {...common} type={field.type || 'text'} maxLength={field.maxLength}
        step={field.type === 'number' ? (field.step ?? 'any') : undefined} min={field.min ?? undefined} />
    );
  }
  return (
    <div className="field">
      <label htmlFor={common.id}>{field.label + (field.required ? ' *' : '')}</label>
      {input}
      {field.hint && <small className="muted">{field.hint}</small>}
    </div>
  );
}

function FormDialog({ opts, done }: { opts: FormOpts; done(): void }) {
  const { title, fields, onSave, saveLabel = 'حفظ التعديلات', message } = opts;
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>('.edit-dialog-body input, .edit-dialog-body select, .edit-dialog-body textarea')?.focus();
  }, []);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (!form.reportValidity()) return;
    const values: Record<string, string> = {};
    for (const f of fields) values[f.name] = String((form.elements.namedItem(f.name) as HTMLInputElement | null)?.value ?? '').trim();
    setBusy(true);
    setError('');
    try {
      await onSave(values);
      ref.current?.close();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog ref={ref} className="edit-dialog" onClose={done}>
      <form method="dialog" onSubmit={submit}>
        <h2>{title}</h2>
        <div className="edit-dialog-body">
          {message && <p className="edit-dialog-message">{message}</p>}
          {fields.map((f) => <FormField key={f.name} field={f} />)}
        </div>
        <p className="edit-dialog-error" role="alert">{error}</p>
        <div className="actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>{saveLabel}</button>
          <button className="btn" type="button" onClick={() => ref.current?.close()}>إلغاء</button>
        </div>
      </form>
    </dialog>
  );
}

/** A form dialog that stays open until onSave succeeds; an error from onSave is shown inside it. Returns the <dialog>. */
export function openFormDialog(opts: FormOpts): HTMLDialogElement {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const done = () => { setTimeout(() => { root.unmount(); host.remove(); }); };
  // Rendered at once: treasury.ts styles and wires the dialog right after opening it.
  flushSync(() => root.render(<FormDialog opts={opts} done={done} />));
  const dialog = host.querySelector('dialog')!;
  if (!dialog.open) dialog.showModal();
  return dialog;
}

/** Resolves with the typed values, or null when the person cancels. */
export function ask({ title, fields, saveLabel = 'تأكيد', message }: { title: string; fields: EditField[]; saveLabel?: string; message?: string }) {
  return new Promise<Record<string, string> | null>((resolve) => {
    let result: Record<string, string> | null = null;
    const dialog = openFormDialog({ title, fields, saveLabel, message, onSave: (values) => { result = values; } });
    dialog.addEventListener('close', () => resolve(result));
  });
}

/** Resolves true or false. */
export async function confirm({ title, message, confirmLabel = 'تأكيد' }: { title: string; message: string; confirmLabel?: string }) {
  window.sound?.play('confirm');
  return !!(await ask({ title, message, fields: [], saveLabel: confirmLabel }));
}

/** Read-only information box. */
export async function notice({ title, message }: { title: string; message: string }) {
  await ask({ title, message, fields: [], saveLabel: 'إغلاق' });
}

/** Only the fields whose value differs from the original; '' clears a value. */
export function changed(values: Record<string, string>, original: Record<string, unknown>) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) if (String(original[k] ?? '') !== v) out[k] = v;
  return out;
}

export const reasonField = (label = 'السبب'): EditField => ({ name: 'reason', label, type: 'textarea', required: true, maxLength: 500 });
export const amountField = (label: string, value?: string): EditField => ({ name: 'amount', label, type: 'number', step: '0.01', min: 0, required: true, value });

const GENDERS: Array<[string, string]> = [['', '—'], ['male', 'ذكر'], ['female', 'أنثى']];
const BLOOD: Array<[string, string]> = [['', '—'], ...['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((b): [string, string] => [b, b])];
type PatientFull = {
  fullName: string; mrn: string; phone?: string; nationalId?: string; dateOfBirth?: string; gender?: string; bloodType?: string; address?: string; allergies?: string[];
  chronicConditions?: string[]; currentMedications?: string[]; emergencyContact?: { name?: string; phone?: string; relation?: string } | null;
};
const LISTS = ['allergies', 'chronicConditions', 'currentMedications'] as const;
type Api = (path: string, body?: unknown, options?: { method?: string }) => Promise<unknown>;

/** Patient data form, shared by reception and the patient file. */
export async function editPatient(id: number, onSaved: (patient: unknown) => unknown) {
  const call = window.api as Api;
  const full = (await call(`/patients/${id}`)) as PatientFull;
  const ec = full.emergencyContact || {};
  const original: Record<string, unknown> = {
    ...full, dateOfBirth: (full.dateOfBirth || '').slice(0, 10),
    ...Object.fromEntries(LISTS.map((k) => [k, (full[k] || []).join('، ')])),
    emergencyContactName: ec.name || '', emergencyContactPhone: ec.phone || '', emergencyContactRelation: ec.relation || ''
  };
  return openFormDialog({
    title: `تعديل بيانات ${full.fullName} · ${full.mrn}`,
    fields: [
      { name: 'fullName', label: 'الاسم الكامل', required: true, maxLength: 200, value: original.fullName },
      { name: 'phone', label: 'رقم الموبايل (11 رقم)', type: 'tel', required: true, maxLength: 11, value: original.phone },
      { name: 'nationalId', label: 'الرقم القومي (14 رقم)', maxLength: 14, value: original.nationalId },
      { name: 'dateOfBirth', label: 'تاريخ الميلاد', type: 'date', value: original.dateOfBirth },
      { name: 'gender', label: 'النوع', type: 'select', options: GENDERS, value: original.gender },
      { name: 'bloodType', label: 'فصيلة الدم', type: 'select', options: BLOOD, value: original.bloodType },
      { name: 'address', label: 'العنوان', maxLength: 500, value: original.address },
      { name: 'allergies', label: 'الحساسية', type: 'textarea', value: original.allergies, hint: 'افصل بين كل حساسية والأخرى بفاصلة' },
      { name: 'chronicConditions', label: 'أمراض مزمنة', type: 'textarea', value: original.chronicConditions, hint: 'افصل بفاصلة، مثل: سكر، ضغط' },
      { name: 'currentMedications', label: 'أدوية يتناولها حالياً', type: 'textarea', value: original.currentMedications, hint: 'افصل بفاصلة' },
      { name: 'emergencyContactName', label: 'اسم للطوارئ', maxLength: 160, value: original.emergencyContactName },
      { name: 'emergencyContactPhone', label: 'هاتف للطوارئ', type: 'tel', maxLength: 20, value: original.emergencyContactPhone },
      { name: 'emergencyContactRelation', label: 'صلة القرابة', maxLength: 60, value: original.emergencyContactRelation }
    ],
    onSave: async (values) => {
      const body: Record<string, unknown> = changed(values, original);
      if (!Object.keys(body).length) return;
      for (const k of LISTS) if (typeof body[k] === 'string') body[k] = (body[k] as string).split(/[,،\n]/).map((a) => a.trim()).filter(Boolean);
      onSaved(await call(`/patients/${id}`, body, { method: 'PATCH' }));
    }
  });
}

/* ------------------------------------------------------------------ Edit (edit.js) */

export type EditFormField = {
  key: string; label: string; type?: string; required?: boolean; maxLength?: number; wide?: boolean; options?: Array<[string, string]>;
  min?: number; max?: number; step?: number | string; hint?: string; placeholder?: string;
  /** A select whose options follow another field of the same dialog. */
  dependsOn?: string; optionsFor?(value: string): Array<[string, string]>;
};
type EditOpts<V> = { title: string; values?: V; fields: EditFormField[]; sendAll?: boolean; save(payload: Record<string, unknown>): Promise<unknown> };
type Raw = string | boolean | string[];

const dateOnly = (v: unknown) => (v ? String(v).slice(0, 10) : '');
/** What the input shows for a stored value. */
function toRaw(field: EditFormField, value: unknown): Raw {
  switch (field.type) {
    case 'checkbox': return value === true || value === 'true';
    case 'multiselect': return Array.isArray(value) ? value.map(String) : [];
    case 'date': return dateOnly(value);
    case 'tags': return Array.isArray(value) ? value.join('، ') : String(value ?? '');
    default: return value == null ? '' : String(value);
  }
}
/** What is sent for what the input shows. */
function fromRaw(field: EditFormField, raw: Raw): unknown {
  switch (field.type) {
    case 'checkbox': return raw === true;
    case 'number': return raw === '' ? null : Number(raw);
    case 'multiselect': return raw;
    case 'tags': return String(raw).split(/[,،]/).map((x) => x.trim()).filter(Boolean);
    default: return String(raw).trim();
  }
}

/** Dropdown with checkboxes for picking several values from a fixed list. */
function MultiSelect({ id, options, value, placeholder = 'اختر من القائمة', onChange }: {
  id: string; options: Array<[string, string]>; value: string[]; placeholder?: string; onChange(v: string[]): void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  const opts = options.map(([v, l]): [string, string] => [String(v), String(l ?? v)]);
  // list order first, then anything selected that is no longer in the list (kept, never dropped silently)
  const ordered = [...opts.map(([v]) => v).filter((v) => value.includes(v)), ...value.filter((v) => !opts.some(([x]) => x === v))];
  const labelOf = (v: string) => (opts.find(([x]) => x === v) || [v, v])[1];
  const shown = opts.filter(([, l]) => !q.trim() || l.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (v: string, on: boolean) => onChange(on ? [...value, v] : value.filter((x) => x !== v));
  return (
    <div className="ms" ref={boxRef} onKeyDown={(e) => {
      if (e.key === 'Escape' && open) { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); setOpen(false); btnRef.current?.focus(); }
    }}>
      <button ref={btnRef} id={id} type="button" className="ms-btn" aria-expanded={open} onClick={() => { setQ(''); setOpen((o) => !o); }}>
        <span className="ms-chips">
          {!ordered.length && <span className="ms-ph">{placeholder}</span>}
          {ordered.map((v) => (
            <span key={v} className="ms-chip"><span>{labelOf(v)}</span>
              <b title="إزالة" onClick={(e) => { e.stopPropagation(); toggle(v, false); }}>×</b></span>
          ))}
        </span>
        <span>▾</span>
      </button>
      <div className="ms-panel" hidden={!open}>
        {open && <input type="search" className="ms-search" placeholder="بحث…" value={q} autoFocus onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />}
        <div className="ms-list">
          {!shown.length && <div className="ms-empty">{opts.length ? 'لا نتائج' : 'القائمة فارغة'}</div>}
          {shown.map(([v, l]) => (
            <label key={v} className="ms-opt"><input type="checkbox" checked={value.includes(v)} onChange={(e) => toggle(v, e.target.checked)} /><span>{l}</span></label>
          ))}
        </div>
      </div>
    </div>
  );
}

function EditBox<V>({ opts, done }: { opts: EditOpts<V>; done(result: unknown): void }) {
  const { title, fields, save, sendAll = false } = opts;
  const values = (opts.values || {}) as Record<string, unknown>;
  // Dependent selects (dependsOn + optionsFor): their options follow the other field; the stored value is kept
  // until that field changes, even when it is not in the list.
  const [moved, setMoved] = useState<Record<string, boolean>>({});
  const optionsOf = (f: EditFormField, state: Record<string, Raw>): Array<[string, string]> => {
    if (!f.dependsOn || typeof f.optionsFor !== 'function') return f.options || [];
    const src = fields.find((x) => x.key === f.dependsOn);
    if (!src) return f.options || [];
    const list = f.optionsFor(fromRaw(src, state[src.key]) as string) || [];
    const cur = String(values[f.key] ?? '');
    return !moved[f.key] && cur && !list.some(([v]) => v === cur) ? [...list, [cur, cur]] : list;
  };
  const [initial] = useState(() => {
    const state: Record<string, Raw> = {};
    for (const f of fields) state[f.key] = toRaw(f, values[f.key]);
    for (const f of fields) {
      if (!f.dependsOn || typeof f.optionsFor !== 'function') continue;
      const list = optionsOf(f, state);
      if (!state[f.key]) state[f.key] = list[0]?.[0] ?? '';
    }
    return state;
  });
  const [state, setState] = useState(initial);
  const initialOut = useMemo(() => Object.fromEntries(fields.map((f) => [f.key, JSON.stringify(fromRaw(f, initial[f.key]))])), [fields, initial]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>('.ed-f input, .ed-f select, .ed-f textarea, .ed-f .ms-btn')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') done(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [done]);

  const set = (f: EditFormField, raw: Raw) => {
    const next = { ...state, [f.key]: raw };
    // a field that others depend on: they go back to their first option
    const dependents = fields.filter((d) => d.dependsOn === f.key && typeof d.optionsFor === 'function');
    for (const d of dependents) next[d.key] = d.optionsFor!(fromRaw(f, raw) as string)?.[0]?.[0] ?? '';
    if (dependents.length) setMoved((m) => ({ ...m, ...Object.fromEntries(dependents.map((d) => [d.key, true])) }));
    setState(next);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: Record<string, unknown> = {};
    for (const f of fields) {
      const v = fromRaw(f, state[f.key]);
      if (sendAll || JSON.stringify(v) !== initialOut[f.key]) payload[f.key] = v === '' ? null : v;
    }
    if (!Object.keys(payload).length) { done(null); return; }
    setBusy(true);
    setError('');
    try {
      done(await save(payload));
    } catch (ex) {
      setError(errorText(ex));
      setBusy(false);
    }
  };

  return (
    <div className="ed-back" onMouseDown={(e) => { if (e.target === e.currentTarget) done(null); }}>
      <form className="ed-box" role="dialog" aria-modal="true" ref={formRef} onSubmit={submit}>
        <h3>{title}</h3>
        <div className="ed-grid">
          {fields.map((f) => {
            const id = `ed-${f.key}`;
            const raw = state[f.key];
            const wide = f.type === 'textarea' || f.type === 'multiselect' || f.wide;
            const label = <label htmlFor={id}>{f.label + (f.required ? ' *' : '')}</label>;
            let input;
            if (f.type === 'select') {
              input = (
                <select id={id} name={f.key} required={f.required} value={String(raw)} onChange={(e) => set(f, e.target.value)}>
                  {optionsOf(f, state).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              );
            } else if (f.type === 'multiselect') {
              input = <MultiSelect id={id} options={f.options || []} value={raw as string[]} placeholder={f.placeholder} onChange={(v) => set(f, v)} />;
            } else if (f.type === 'textarea') {
              input = <textarea id={id} name={f.key} rows={3} required={f.required} maxLength={f.maxLength} value={String(raw)} onChange={(e) => set(f, e.target.value)} />;
            } else if (f.type === 'checkbox') {
              input = <input id={id} name={f.key} type="checkbox" checked={raw === true} onChange={(e) => set(f, e.target.checked)} />;
            } else {
              const num = f.type === 'number';
              input = (
                <input id={id} name={f.key} type={f.type === 'tags' ? 'text' : (f.type || 'text')} required={f.required} maxLength={f.maxLength}
                  min={num ? f.min : undefined} max={num ? f.max : undefined} step={num ? (f.step ?? 'any') : undefined} inputMode={num ? 'decimal' : undefined}
                  value={String(raw)} onChange={(e) => set(f, e.target.value)} />
              );
            }
            return (
              <div key={f.key} className={`ed-f${wide ? ' wide' : ''}${f.type === 'checkbox' ? ' ed-chk' : ''}`}>
                {f.type === 'checkbox' ? <>{input}{label}</> : <>{label}{input}</>}
                {f.hint && <div className="hint">{f.hint}</div>}
              </div>
            );
          })}
        </div>
        <div className="ed-err" role="alert">{error}</div>
        <div className="ed-act">
          <button type="submit" className="ed-save" disabled={busy}>حفظ التعديل</button>
          <button type="button" onClick={() => done(null)}>إلغاء</button>
        </div>
      </form>
    </div>
  );
}

/** The "تعديل" dialog: sends only the fields that changed (all of them with sendAll); resolves with what save returned, or null. */
export function openEdit<V = Record<string, unknown>>(opts: EditOpts<V>): Promise<unknown> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let finished = false;
    const done = (result: unknown) => {
      if (finished) return;
      finished = true;
      setTimeout(() => { root.unmount(); host.remove(); });
      resolve(result);
    };
    root.render(<EditBox opts={opts} done={done} />);
  });
}

// src/runtime/treasury.ts still opens its cash count through HospitalEdit.
const g = window as unknown as Record<string, unknown>;
g.HospitalEdit = { open: openFormDialog, changed, patient: editPatient, ask, confirm, notice, reasonField, amountField };
g.Edit = { open: openEdit, patch: (path: string, payload: unknown) => (window.api as Api)(path, payload, { method: 'PATCH' }) };
