/**
 * The React screens run inside the same page shell as the legacy screens: i18n.js, api.js,
 * offline.js, nav.js, live.js, toast.js, print.js and the edit dialogs are loaded as plain scripts
 * (see screens/<name>/index.html). This module gives them types, so a React screen and a legacy
 * screen share one session, one API client (with the offline bar), one translation pass and one
 * sidebar, and behave the same.
 */

export type ApiOptions = { method?: string; idempotencyKey?: string; ifMatch?: string | number; headers?: Record<string, string> };
/** toast.js options: how long the message stays, in ms (receipt numbers deserve longer). */
export type ToastOptions = { duration?: number; silent?: boolean };
/** sound.js: short interface tones; settings are per device. */
export type SoundKind = 'success' | 'error' | 'warning' | 'info' | 'alert' | 'confirm' | 'click';
export type ApiError = Error & { status?: number; details?: { fields?: string[]; [k: string]: unknown }; offline?: boolean };

export type SessionUser = { id: number; username: string; fullName?: string; roles: string[]; permissions?: string[]; branchId?: number; [k: string]: unknown };

/** A report for export.js: Excel (HospitalExport.excel) or the print-to-PDF window (HospitalExport.pdf). */
export type ExportColumn = { label: string; type?: 'text' | 'number' | 'money'; total?: boolean };
export type ExportSpec = {
  title: string; subtitle?: string; filename?: string;
  meta?: Array<[string, unknown]>;
  columns: Array<string | ExportColumn>;
  /** A row is a list of cells; { section } and { head } mark headings inside a report made of several tables. */
  rows: Array<unknown[] | { section: string } | { head: string[] }>;
  foot?: unknown[][];
};

/** Reads a rendered report (headings and tables) for export. */
export function exportFromContainer(el: Element | null): Pick<ExportSpec, 'columns' | 'rows'> {
  const x = window.HospitalExport;
  if (!x) throw new Error('export.js not loaded');
  if (!el || !el.querySelector('table')) throw new Error(lang() === 'en' ? 'Show the report first' : 'اعرض التقرير أولاً');
  return x.fromContainer(el);
}

/** Field for Edit.open (edit.js): options are [value, label] pairs. */
export type EditFormField = {
  key: string; label: string; type?: string; required?: boolean; maxLength?: number; wide?: boolean; options?: Array<[string, string]>; min?: number; max?: number; step?: number | string; hint?: string; placeholder?: string;
  /** A select whose options follow another field of the same dialog. */
  dependsOn?: string; optionsFor?(value: string): Array<[string, string]>;
};

export type EditField = { name: string; label: string; type?: string; required?: boolean; value?: unknown; maxLength?: number; options?: Array<[string, string]>; [k: string]: unknown };

declare global {
  interface Window {
    api: (path: string, body?: unknown, options?: ApiOptions) => Promise<unknown>;
    session: { token: string | null; user: SessionUser | null; logout(): void; save(result: unknown): void };
    i18n?: { lang: 'ar' | 'en'; t(key: string): string; tx(text: string): string; has(key: string): boolean; ready: Promise<unknown>; initToggle?(button: HTMLElement): void };
    toast?: { success(m: string, o?: ToastOptions): void; error(m: string, o?: ToastOptions): void; info(m: string, o?: ToastOptions): void; warning(m: string, o?: ToastOptions): void };
    sound?: { play(kind: SoundKind, opts?: { force?: boolean }): boolean; alert(): boolean; noteWrite(): void; unlock(): void; onChange(fn: () => void): void; enabled: boolean; volume: number; clicks: boolean };
    live?: { on(topics: string | string[], fn: (event?: unknown) => void): unknown; off(topics: string | string[], fn: (event?: unknown) => void): void };
    HospitalEdit?: {
      ask(opts: { title: string; saveLabel?: string; message?: string; fields: EditField[] }): Promise<Record<string, string> | null>;
      open(opts: { title: string; fields: EditField[]; saveLabel?: string; message?: string; onSave(values: Record<string, string>): Promise<unknown> | unknown }): Promise<unknown>;
      confirm(opts: { title: string; message: string; confirmLabel?: string }): Promise<boolean>;
      notice(opts: { title: string; message: string }): Promise<void>;
      reasonField(label?: string): EditField;
      amountField(label: string, value?: string): EditField;
      patient(id: number, onSaved: () => unknown): Promise<unknown>;
    };
    Edit?: {
      open<V = Record<string, unknown>>(opts: { title: string; values?: V; fields: EditFormField[]; sendAll?: boolean; save(payload: Record<string, unknown>): Promise<unknown> }): Promise<unknown>;
      patch(path: string, payload: unknown): Promise<unknown>;
    };
    HospitalPrint?: Record<string, (...args: any[]) => unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
    HospitalExport?: {
      excel(spec: ExportSpec): void; pdf(spec: ExportSpec): unknown;
      fromTable(table: HTMLTableElement): Pick<ExportSpec, 'columns' | 'rows'> & { foot: unknown[][] };
      fromContainer(el: Element): Pick<ExportSpec, 'columns' | 'rows'>;
    };
    offline?: { enqueue(item: { path: string; body: unknown; label: string }): void };
    fmt?: {
      money(n: unknown, o?: { currency?: boolean; always?: boolean }): string; num(n: unknown, digits?: number): string;
      date(v: unknown, opts?: Intl.DateTimeFormatOptions): string; dateTime(v: unknown): string; time(v: unknown): string;
      relative(v: unknown): string; ago(v: unknown): string; monthYear(y: number, m: number): string; initials(name: unknown): string;
    };
    ui?: { listNav(box: HTMLElement | null, opts?: { from?: HTMLElement | null }): void; clearFormErrors(form: HTMLFormElement | null): void; applyApiErrors(form: HTMLFormElement | null, err: unknown): boolean };
  }
}

// The legacy page shell puts these on window (the server's CSP forbids eval, so no other lookup works).
const g = globalThis as unknown as Record<string, unknown>;
function legacy<T>(name: string): T {
  const v = g[name];
  if (v === undefined) throw new Error(`legacy script not loaded: ${name}`);
  return v as T;
}

export function api<T = unknown>(path: string, body?: unknown, options?: ApiOptions): Promise<T> {
  return legacy<Window['api']>('api')(path, body, options) as Promise<T>;
}
export const session = (): Window['session'] => legacy<Window['session']>('session');
export const user = (): SessionUser | null => session().user;
export const hasRole = (...roles: string[]): boolean => {
  const mine = user()?.roles || [];
  return mine.includes('super_admin') || roles.some((r) => mine.includes(r));
};
const i18nObj = (): Window['i18n'] => { try { return legacy<Window['i18n']>('i18n'); } catch { return undefined; } };
export const lang = (): 'ar' | 'en' => i18nObj()?.lang || (document.documentElement.lang === 'en' ? 'en' : 'ar');
export const tx = (text: string): string => i18nObj()?.tx(text) ?? text;
export const newKey = (): string => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

/** Wires a public page's language button (once per element). */
export function langToggle(button: HTMLElement | null) {
  if (!button || button.dataset.ready) return;
  button.dataset.ready = '1';
  i18nObj()?.initToggle?.(button);
}
/** Wires a public page's theme button once translations are loaded. */
export function themeToggle(button: HTMLElement | null) {
  if (!button || button.dataset.ready) return;
  button.dataset.ready = '1';
  const init = (window as unknown as { initTheme?: (b: HTMLElement) => void }).initTheme;
  void (i18nObj()?.ready ?? Promise.resolve()).then(() => init?.(button));
}

/** format.js (add it to the page with new-screen ... format.js). */
export function fmt(): NonNullable<Window['fmt']> {
  if (!window.fmt) throw new Error('format.js not loaded');
  return window.fmt;
}

export const toast = {
  success: (m: string, o?: ToastOptions) => window.toast?.success(m, o),
  error: (m: string, o?: ToastOptions) => window.toast?.error(m, o),
  info: (m: string, o?: ToastOptions) => window.toast?.info(m, o),
  warning: (m: string, o?: ToastOptions) => window.toast?.warning(m, o)
};
const dialogs = () => {
  if (!window.HospitalEdit) throw new Error('edit-dialog.js not loaded');
  return window.HospitalEdit;
};
/** A form dialog that stays open until onSave succeeds (HospitalEdit.open). */
export const formDialog = (opts: Parameters<NonNullable<Window['HospitalEdit']>['open']>[0] & { message?: string }) => dialogs().open(opts);
export const confirmDialog = (title: string, message: string, confirmLabel?: string) => dialogs().confirm({ title, message, confirmLabel });
export const notice = (title: string, message: string) => dialogs().notice({ title, message });
export const editRecord = (opts: Parameters<NonNullable<Window['Edit']>['open']>[0]) => {
  if (!window.Edit) throw new Error('edit.js not loaded');
  return window.Edit.open(opts);
};
/** The shared patient edit dialog (HospitalEdit.patient). */
export const editPatient = (id: number, onSaved: () => unknown) => {
  if (!window.HospitalEdit) throw new Error('edit-dialog.js not loaded');
  return window.HospitalEdit.patient(id, onSaved);
};
export const patch = (path: string, payload: unknown) => api(path, payload, { method: 'PATCH' });
export const ask = (opts: Parameters<NonNullable<Window['HospitalEdit']>['ask']>[0]) => {
  if (!window.HospitalEdit) throw new Error('edit-dialog.js not loaded');
  return window.HospitalEdit.ask(opts);
};

/** Print helpers from print.js (HospitalPrint.printWaitingReceipt, printInvoice, ...). */
export function print(name: string, ...args: unknown[]): unknown {
  const fn = window.HospitalPrint?.[name];
  if (!fn) throw new Error(`print.js has no ${name}`);
  return fn(...args);
}

/** The shared "reason" field for edit dialogs (same as HospitalEdit.reasonField). */
/** The shared money field for edit dialogs (same as HospitalEdit.amountField); its value comes back as `amount`. */
export const amountField = (label: string, value?: string): EditField => ({ name: 'amount', label, type: 'number', step: '0.01', min: 0, required: true, value });
export const reasonField = (label = 'السبب'): EditField => ({ name: 'reason', label, type: 'textarea', required: true, maxLength: 500 });

/** Downloads rows as a UTF-8 CSV that Excel opens with Arabic intact. */
export function downloadCsv(filename: string, rows: unknown[][]) {
  const cell = (v: unknown) => {
    const text = String(v ?? '');
    // A leading = + - @ would run as a formula in Excel; numbers are left alone.
    const safe = typeof v === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
