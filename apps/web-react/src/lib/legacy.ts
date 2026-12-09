/**
 * The React screens run inside the same page shell as the legacy screens: i18n.js, api.js,
 * offline.js, nav.js, live.js, toast.js, print.js and the edit dialogs are loaded as plain scripts
 * (see screens/<name>/index.html). This module gives them types, so a React screen and a legacy
 * screen share one session, one API client (with the offline bar), one translation pass and one
 * sidebar, and behave the same.
 */

export type ApiOptions = { method?: string; idempotencyKey?: string; ifMatch?: string | number; headers?: Record<string, string> };
export type ApiError = Error & { status?: number; details?: { fields?: string[]; [k: string]: unknown }; offline?: boolean };

export type SessionUser = { id: number; username: string; fullName?: string; roles: string[]; permissions?: string[]; branchId?: number; [k: string]: unknown };

type EditField = { name: string; label: string; type?: string; required?: boolean; value?: unknown; maxLength?: number; options?: Array<{ value: string; label: string }> | string[]; [k: string]: unknown };

declare global {
  interface Window {
    api: (path: string, body?: unknown, options?: ApiOptions) => Promise<unknown>;
    session: { token: string | null; user: SessionUser | null; logout(): void };
    i18n?: { lang: 'ar' | 'en'; t(key: string): string; tx(text: string): string; has(key: string): boolean; ready: Promise<unknown> };
    toast?: { success(m: string): void; error(m: string): void; info(m: string): void; warning(m: string): void };
    live?: { on(topics: string | string[], fn: (event?: unknown) => void): unknown; off(topics: string | string[], fn: (event?: unknown) => void): void };
    HospitalEdit?: { ask(opts: { title: string; saveLabel?: string; fields: EditField[] }): Promise<Record<string, string> | null>; [k: string]: unknown };
    HospitalPrint?: Record<string, (...args: never[]) => unknown>;
    offline?: { enqueue(item: { path: string; body: unknown; label: string }): void };
    ui?: { listNav(box: HTMLElement | null, opts?: { from?: HTMLElement | null }): void };
  }
}

// api.js, i18n.js and nav.js declare these with `const` at script top level, so they are global
// bindings but not window properties. Read them through an indirect eval-free lookup.
const g = globalThis as unknown as Record<string, unknown>;
function legacy<T>(name: string): T {
  const v = g[name] ?? (typeof document !== 'undefined' ? (Function(`return typeof ${name} === 'undefined' ? undefined : ${name}`)() as unknown) : undefined);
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
export const lang = (): 'ar' | 'en' => (g.i18n as Window['i18n'])?.lang || (document.documentElement.lang === 'en' ? 'en' : 'ar');
export const newKey = (): string => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

export const toast = {
  success: (m: string) => window.toast?.success(m),
  error: (m: string) => window.toast?.error(m),
  info: (m: string) => window.toast?.info(m),
  warning: (m: string) => window.toast?.warning(m)
};
export const ask = (opts: Parameters<NonNullable<Window['HospitalEdit']>['ask']>[0]) => {
  if (!window.HospitalEdit) throw new Error('edit-dialog.js not loaded');
  return window.HospitalEdit.ask(opts);
};
