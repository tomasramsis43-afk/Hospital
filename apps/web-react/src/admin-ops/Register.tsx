/**
 * One administrative register drawn from the server's declaration (GET /api/admin-ops/schema/:key):
 * filters, the table, the add / edit dialogs and the status actions. Labels come from the server in
 * Arabic and are translated in English mode like the rest of the screen.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { api, ask, confirmDialog, toast, type EditField } from '../lib/legacy';
import { useAction, useLoad } from '../lib/hooks';
import { date, dateTime, money, num } from '../lib/format';

export type Choice = { id: number; label: string };
export type Field = {
  key: string; label: string; type: string; required: boolean; values?: Array<[string, string]>; ref?: string;
  max?: number; min?: number; month?: boolean; create: boolean; edit: boolean; list: boolean; hint?: string;
};
export type Action = { name: string; label: string; from: string[] | null; tone: string | null; fields: Field[] };
export type Schema = {
  key: string; title: string; number: boolean; dateField: string | null;
  status: { values: Array<[string, string]>; open: string[] } | null;
  fields: Field[]; actions: Action[]; canCreate: boolean; canEdit: boolean; canDelete: boolean;
};
export type Lookups = {
  departments: Choice[]; employees: Choice[]; assets: Choice[];
  cashAccounts: Array<[string, string]>; acquisitionAccounts: Array<[string, string]>; disposalMethods: Array<[string, string]>;
  supplyItems?: Array<{ sku: string; label: string }>; expenseAccounts?: Array<{ code: string; name: string }>;
};
export type Row = Record<string, unknown> & { id: number; status?: string };

export const OPS = '/admin-ops';
const refCache = new Map<string, Promise<Choice[]>>();
/** Choices for a field that links to another register, fetched once per page. */
export function refOptions(ref: string): Promise<Choice[]> {
  if (!refCache.has(ref)) refCache.set(ref, api<Choice[]>(`${OPS}/${ref}/options`).catch(() => []));
  return refCache.get(ref)!;
}
export const clearRefCache = (ref?: string) => (ref ? refCache.delete(ref) : refCache.clear());

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
const NUMERIC = new Set(['int', 'number', 'department', 'employee', 'asset', 'ref']);

/** A value as a table cell shows it. */
export function cell(f: Field, row: Row): ReactNode {
  const v = row[f.key];
  if (v == null || v === '') return '—';
  switch (f.type) {
    case 'enum': return f.values?.find(([k]) => k === v)?.[1] || String(v);
    case 'department': case 'employee': case 'asset': case 'ref': return String(row[`${f.key}Name`] ?? v);
    case 'bool': return v ? 'نعم' : 'لا';
    case 'money': return money(v);
    case 'number': return num(v, 2);
    case 'int': return num(v);
    case 'datetime': return dateTime(v);
    case 'date': return f.month ? String(v).slice(0, 7) : date(v);
    default: return String(v);
  }
}

/** A stored value as its dialog input shows it. */
function toInput(f: Field, raw: unknown): string {
  if (raw == null || raw === '') return '';
  if (f.type === 'date') return f.month ? String(raw).slice(0, 7) : String(raw).slice(0, 10);
  if (f.type === 'datetime') {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(String(raw))).replace(' ', 'T');
  }
  return String(raw);
}

/** Dialog fields for a set of declared fields. */
async function dialogFields(fields: Field[], lookups: Lookups, values: Row | null): Promise<EditField[]> {
  const out: EditField[] = [];
  for (const f of fields) {
    const raw = values?.[f.key];
    const base: EditField = { name: f.key, label: f.label, required: f.required, hint: f.hint, maxLength: f.max };
    let opts: Array<[string, string]> | null = null;
    if (f.type === 'enum') opts = f.values || [];
    if (f.type === 'department') opts = lookups.departments.map((c) => [String(c.id), c.label]);
    if (f.type === 'employee') opts = lookups.employees.map((c) => [String(c.id), c.label]);
    if (f.type === 'asset') opts = lookups.assets.map((c) => [String(c.id), c.label]);
    if (f.type === 'ref') opts = (await refOptions(f.ref!)).map((c) => [String(c.id), c.label]);
    if (f.type === 'bool') opts = [['false', 'لا'], ['true', 'نعم']];
    if (opts) {
      const blank: Array<[string, string]> = f.required || f.type === 'bool' ? [] : [['', '—']];
      const value = raw == null ? (f.type === 'bool' ? 'false' : f.required && f.type === 'enum' ? undefined : '') : String(raw);
      out.push({ ...base, type: 'select', options: [...blank, ...opts], value });
      continue;
    }
    if (f.type === 'textarea') out.push({ ...base, type: 'textarea', value: raw ?? '' });
    else if (f.type === 'int') out.push({ ...base, type: 'number', step: 1, min: f.min ?? 0, value: raw ?? '' });
    else if (f.type === 'number' || f.type === 'money') out.push({ ...base, type: 'number', step: '0.01', min: 0, value: raw ?? '' });
    else if (f.type === 'date') out.push({ ...base, type: f.month ? 'month' : 'date', value: toInput(f, raw) });
    else if (f.type === 'datetime') out.push({ ...base, type: 'datetime-local', value: toInput(f, raw) });
    else out.push({ ...base, type: 'text', value: raw ?? '' });
  }
  return out;
}

/** Dialog strings back to what the API takes; '' is left out on create and sent as null on edit. */
function payload(fields: Field[], values: Record<string, string>, original: Row | null) {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (!(f.key in values)) continue;
    if (original && values[f.key] === toInput(f, original[f.key])) continue;
    let v: unknown = values[f.key];
    if (f.type === 'date' && f.month && v) v = `${String(v)}-01`;
    if (v === '') { if (original) out[f.key] = null; continue; }
    if (f.type === 'bool') v = v === 'true';
    else if (NUMERIC.has(f.type)) v = Number(v);
    out[f.key] = v;
  }
  return out;
}

export async function openCreate(schema: Schema, lookups: Lookups, preset: Record<string, unknown> = {}) {
  const fields = schema.fields.filter((f) => f.create);
  const values = await ask({ title: `إضافة — ${schema.title}`, saveLabel: 'حفظ', fields: await dialogFields(fields, lookups, preset as Row) });
  if (!values) return null;
  return api<Row>(`${OPS}/${schema.key}`, payload(fields, values, null));
}

export async function runAction(schema: Schema, a: Action, row: Row, lookups: Lookups) {
  let body: Record<string, unknown> = {};
  if (a.fields.length) {
    const values = await ask({ title: a.label, saveLabel: a.label, fields: await dialogFields(a.fields, lookups, row) });
    if (!values) return null;
    body = payload(a.fields, values, null);
  } else if (!(await confirmDialog(a.label, `${a.label}: ${String(row.number || row[schema.fields[0].key] || '')}؟`, a.label))) {
    return null;
  }
  return api<Row>(`${OPS}/${schema.key}/${row.id}/${a.name}`, body);
}

export type Column = { key: string; label: string; render(row: Row): ReactNode; className?: string };

type Props = {
  schema: Schema; lookups: Lookups;
  /** Field keys shown as columns, in order (default: every listed field). */
  columns?: string[];
  extra?: Column[];
  /** Extra buttons per row. */
  rowTools?(row: Row, reload: () => Promise<void>): ReactNode;
  /** Fixed filters (e.g. { vehicleId: 3 }). */
  where?: Record<string, string | number>;
  onChange?(): void;
  createLabel?: string;
};

export function Register({ schema, lookups, columns, extra = [], rowTools, where = {}, onChange, createLabel }: Props) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState(schema.status?.open.length ? 'open' : '');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const { busy, run } = useAction();
  const whereKey = JSON.stringify(where);
  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (q.trim()) p.set('q', q.trim());
    if (status === 'open' && schema.status) p.set('status', schema.status.open.join(','));
    else if (status) p.set('status', status);
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    for (const [k, v] of Object.entries(JSON.parse(whereKey) as Record<string, string>)) p.set(k, String(v));
    return p.toString();
  }, [q, status, from, to, whereKey, schema.status]);
  const { data: rows, error, loading, reload } = useLoad(() => api<Row[]>(`${OPS}/${schema.key}?${qs}`), qs);

  const shown = (columns || schema.fields.filter((f) => f.list).map((f) => f.key))
    .map((k) => schema.fields.find((f) => f.key === k)).filter(Boolean) as Field[];
  const statusLabel = (s?: string) => schema.status?.values.find(([v]) => v === s)?.[1] || s || '';
  const done = async (msg: string) => { toast.success(msg); await reload(); onChange?.(); };

  const add = () => run(async () => {
    const saved = await openCreate(schema, lookups, where);
    if (saved) await done(schema.number && saved.number ? `تم الحفظ: ${String(saved.number)}` : 'تم الحفظ');
  });
  const edit = (row: Row) => run(async () => {
    const fields = schema.fields.filter((f) => f.edit);
    const values = await ask({ title: `تعديل — ${schema.title}`, saveLabel: 'حفظ التعديلات', fields: await dialogFields(fields, lookups, row) });
    if (!values) return;
    const body = payload(fields, values, row);
    if (!Object.keys(body).length) return;
    await api(`${OPS}/${schema.key}/${row.id}`, body, { method: 'PATCH' });
    await done('تم التعديل');
  });
  const remove = (row: Row) => run(async () => {
    if (!(await confirmDialog('حذف', 'تأكيد حذف هذا السجل؟', 'حذف'))) return;
    await api(`${OPS}/${schema.key}/${row.id}`, null, { method: 'DELETE' });
    await done('تم الحذف');
  });
  const doAction = (a: Action, row: Row) => run(async () => {
    const r = await runAction(schema, a, row, lookups);
    if (r) await done(`تم: ${a.label}`);
  });
  const closed = (row: Row) => !!schema.status && !!row.status && !schema.status.open.includes(row.status) && !schema.actions.some((a) => a.from?.includes(row.status!));

  return (
    <div className="ops-register">
      <div className="ops-filters">
        <input type="search" placeholder="بحث" aria-label="بحث" value={q} onChange={(e) => setQ(e.target.value)} />
        {schema.status && (
          <select aria-label="الحالة" value={status} onChange={(e) => setStatus(e.target.value)}>
            {!!schema.status.open.length && <option value="open">المفتوحة</option>}
            <option value="">الكل</option>
            {schema.status.values.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        )}
        {schema.dateField && (
          <>
            <label className="ops-date"><span>من</span><input type="date" value={from} max={to || today()} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="ops-date"><span>إلى</span><input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></label>
          </>
        )}
        <span className="ops-spacer" />
        <button className="btn" type="button" onClick={() => void reload()} disabled={loading}>تحديث</button>
        {schema.canCreate && <button className="btn btn-primary" type="button" onClick={() => void add()} disabled={busy}>{createLabel || 'إضافة'}</button>}
      </div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <div className="table-wrap ops-table">
        <table className="plain-table">
          <thead><tr>
            {schema.number && <th>الرقم</th>}
            {shown.map((f) => <th key={f.key} className={NUMERIC.has(f.type) && f.type !== 'ref' && f.type !== 'department' && f.type !== 'employee' && f.type !== 'asset' || f.type === 'money' ? 'n' : ''}>{f.label}</th>)}
            {extra.map((c) => <th key={c.key} className={c.className}>{c.label}</th>)}
            {schema.status && <th>الحالة</th>}
            <th className="ops-actions-h">إجراءات</th>
          </tr></thead>
          <tbody>
            {rows?.length ? rows.map((row) => (
              <tr key={row.id}>
                {schema.number && <td className="num"><bdi>{String(row.number)}</bdi></td>}
                {shown.map((f) => <td key={f.key} className={f.type === 'money' || f.type === 'int' || f.type === 'number' ? 'n' : ''}>{cell(f, row)}</td>)}
                {extra.map((c) => <td key={c.key} className={c.className}>{c.render(row)}</td>)}
                {schema.status && <td><span className={`badge ${statusTone(schema, row.status)}`}>{statusLabel(row.status)}</span></td>}
                <td className="row-actions">
                  {schema.actions.filter((a) => !a.from || a.from.includes(row.status || '')).map((a) => (
                    <button key={a.name} type="button" className={`btn btn-sm${a.tone === 'primary' ? ' btn-primary' : ''}${a.tone === 'danger' ? ' btn-danger' : ''}`}
                      disabled={busy} onClick={() => void doAction(a, row)}>{a.label}</button>
                  ))}
                  {rowTools?.(row, reload)}
                  {schema.canEdit && !closed(row) && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void edit(row)}>تعديل</button>}
                  {schema.canDelete && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void remove(row)}>حذف</button>}
                </td>
              </tr>
            )) : (
              <tr><td className="empty" colSpan={shown.length + extra.length + (schema.number ? 1 : 0) + (schema.status ? 1 : 0) + 1}>
                {loading ? 'جاري التحميل…' : 'لا توجد سجلات'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const DONE = new Set(['completed', 'closed', 'resolved', 'returned', 'done', 'out', 'valid', 'in_service']);
const BAD = new Set(['cancelled', 'missed', 'terminated', 'disposed', 'expired']);
function statusTone(schema: Schema, s?: string) {
  if (!s) return '';
  if (BAD.has(s)) return 'off';
  if (DONE.has(s)) return 'success';
  if (schema.status?.open.includes(s)) return s === 'open' || s === 'new' ? 'warn' : 'info';
  return 'info';
}

/** Horizontal tabs that scroll on narrow screens. */
export function Tabs<T extends string>({ label, value, tabs, onChange }: { label: string; value: T; tabs: Array<[T, string]>; onChange(v: T): void }) {
  return (
    <div className="ops-tabs" role="tablist" aria-label={label}>
      {tabs.map(([v, l]) => (
        <button key={v} type="button" role="tab" aria-selected={v === value} tabIndex={v === value ? 0 : -1}
          onClick={() => onChange(v)}
          onKeyDown={(e) => {
            const i = tabs.findIndex(([x]) => x === v);
            const rtl = document.documentElement.dir === 'rtl';
            const step = e.key === 'ArrowRight' ? (rtl ? -1 : 1) : e.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
            if (!step) return;
            e.preventDefault();
            const next = tabs[(i + step + tabs.length) % tabs.length][0];
            onChange(next);
            const box = e.currentTarget.parentElement;
            requestAnimationFrame(() => (box?.querySelector('[aria-selected="true"]') as HTMLElement | null)?.focus());
          }}>{l}</button>
      ))}
    </div>
  );
}
