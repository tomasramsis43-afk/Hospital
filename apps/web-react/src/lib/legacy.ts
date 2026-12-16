/**
 * The React screens run inside the same page shell as the legacy screens: i18n.js, api.js,
 * offline.js and live.js are loaded as plain scripts
 * (see screens/<name>/index.html). This module gives them types, so a React screen and a legacy
 * screen share one session, one API client (with the offline bar), one translation pass and one
 * sidebar, and behave the same.
 */

export type ApiOptions = { method?: string; idempotencyKey?: string; ifMatch?: string | number; headers?: Record<string, string> };
import { toast, type ToastOptions } from '../components/Toaster';
import * as dialogs from '../components/dialogs';
// Print and export (src/print) also put HospitalPrint and HospitalExport on window for the plain scripts.
import { HospitalPrint } from '../print/print';
import '../print/export';
export type { ToastOptions };
/** sound.js: short interface tones; settings are per device. */
export type SoundKind = 'success' | 'error' | 'warning' | 'info' | 'alert' | 'confirm' | 'click';
export type ApiError = Error & { status?: number; code?: string; details?: { fields?: string[]; [k: string]: unknown }; offline?: boolean };

export type SessionUser = { id: number; username: string; fullName?: string; roles: string[]; permissions?: string[]; branchId?: number; [k: string]: unknown };

/** A report for src/print/export.ts: Excel (HospitalExport.excel) or the print-to-PDF window (HospitalExport.pdf). */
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
  if (!x) throw new Error('export module not loaded');
  if (!el || !el.querySelector('table')) throw new Error(lang() === 'en' ? 'Show the report first' : 'اعرض التقرير أولاً');
  return x.fromContainer(el);
}

export type { EditField, EditFormField } from '../components/dialogs';

declare global {
  interface Window {
    api: (path: string, body?: unknown, options?: ApiOptions) => Promise<unknown>;
    session: { token: string | null; user: SessionUser | null; logout(opts?: { local?: boolean }): void; save(result: unknown): void };
    i18n?: { lang: 'ar' | 'en'; t(key: string): string; tx(text: string): string; has(key: string): boolean; ready: Promise<unknown>; initToggle?(button: HTMLElement): void };
    toast?: { success(m: string, o?: ToastOptions): void; error(m: string, o?: ToastOptions): void; info(m: string, o?: ToastOptions): void; warning(m: string, o?: ToastOptions): void };
    sound?: { play(kind: SoundKind, opts?: { force?: boolean }): boolean; alert(): boolean; noteWrite(): void; unlock(): void; onChange(fn: () => void): void; enabled: boolean; volume: number; clicks: boolean };
    live?: { on(topics: string | string[], fn: (event?: unknown) => void): unknown; off(topics: string | string[], fn: (event?: unknown) => void): void };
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
/** Sessions saved before permissions were sent show every control; the server still enforces each call. */
export const can = (...perms: string[]): boolean => {
  const mine = user()?.permissions;
  return !mine || perms.some((p) => mine.includes(p));
};
const i18nObj = (): Window['i18n'] => { try { return legacy<Window['i18n']>('i18n'); } catch { return undefined; } };
export const lang = (): 'ar' | 'en' => i18nObj()?.lang || (document.documentElement.lang === 'en' ? 'en' : 'ar');
export const tx = (text: string): string => i18nObj()?.tx(text) ?? text;
export const newKey = (): string => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

// One Idempotency-Key per money action until it succeeds: pressing again after a timeout sends the same key,
// so the server replays the first outcome instead of collecting or posting twice. A changed amount or field is
// a different action and gets its own key; the server releases a key whose request failed.
const pendingKeys = new Map<string, string>();
export const keyFor = (action: string): string => {
  let key = pendingKeys.get(action);
  if (!key) { key = newKey(); pendingKeys.set(action, key); }
  return key;
};
export const keyDone = (action: string): void => { pendingKeys.delete(action); };
/** POST a money action with a key that stays the same for the same path and payload until it succeeds. */
export async function apiOnce<T = unknown>(path: string, body: unknown = {}): Promise<T> {
  const action = `${path}\n${JSON.stringify(body)}`;
  const out = await api<T>(path, body, { idempotencyKey: keyFor(action) });
  keyDone(action);
  return out;
}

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

/** src/runtime/format.ts (add it to the page with new-screen ... format). */
export function fmt(): NonNullable<Window['fmt']> {
  if (!window.fmt) throw new Error('format module not loaded');
  return window.fmt;
}

/** Toast notifications (src/components/Toaster.tsx, also on window.toast for the plain scripts). */
export { toast };
/** A form dialog that stays open until onSave succeeds (src/components/dialogs.tsx). */
export const formDialog = (opts: Parameters<typeof dialogs.openFormDialog>[0]): Promise<unknown> => Promise.resolve(dialogs.openFormDialog(opts));
export const confirmDialog = (title: string, message: string, confirmLabel?: string) => dialogs.confirm({ title, message, confirmLabel });
export const notice = (title: string, message: string) => dialogs.notice({ title, message });
/** The "تعديل" dialog: sends only what changed. */
export const editRecord = dialogs.openEdit;
/** The shared patient edit dialog. */
export const editPatient = dialogs.editPatient;
export const patch = (path: string, payload: unknown) => api(path, payload, { method: 'PATCH' });
export const ask = dialogs.ask;

/** Print helpers from src/print/print.ts (HospitalPrint.printWaitingReceipt, printInvoice, ...). */
export function print(name: string, ...args: unknown[]): unknown {
  const fn = (HospitalPrint as unknown as Record<string, ((...a: unknown[]) => unknown) | undefined>)[name];
  if (!fn) throw new Error(`HospitalPrint has no ${name}`);
  return fn(...args);
}

export const { amountField, reasonField } = dialogs;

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
