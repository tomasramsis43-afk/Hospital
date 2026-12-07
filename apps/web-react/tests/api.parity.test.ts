// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api as modernApi } from '../src/lib/api';
import { initI18n } from '../src/lib/i18n';
import { session } from '../src/lib/session';

// The legacy apps/web/assets/js/api.js is loaded as-is and every scenario runs against BOTH implementations.
const legacySource = readFileSync(join(import.meta.dirname, '../../web/assets/js/api.js'), 'utf8');
type Api = (path: string, body?: unknown, options?: Record<string, unknown>) => Promise<unknown>;
const legacy = (0, eval)(`(() => {\n${legacySource}\nreturn { api };\n})()`) as { api: Api };

// Real message files, as the browser would load them for each language.
const MESSAGES: Record<'ar' | 'en', Record<string, string>> = {
  ar: JSON.parse(readFileSync(join(import.meta.dirname, '../../web/i18n/ar.json'), 'utf8')),
  en: JSON.parse(readFileSync(join(import.meta.dirname, '../../web/i18n/en.json'), 'utf8'))
};

interface Reply { status?: number; body?: unknown; raw?: string; networkError?: boolean }
interface Scenario {
  name: string;
  call: [string, unknown?, Record<string, unknown>?];
  reply?: Reply;
  token?: string;
  lang?: 'ar' | 'en';
}

const scenarios: Scenario[] = [
  { name: 'GET without body or token', call: ['/patients'], reply: { body: { items: [1] } } },
  { name: 'POST with body and token', call: ['/patients', { name: 'منى' }], token: 'tok', reply: { status: 201, body: { id: 7 } } },
  { name: 'null body is a GET', call: ['/patients', null], reply: { body: {} } },
  { name: 'falsy but defined bodies are sent as POST', call: ['/x', 0], reply: { body: {} } },
  { name: 'empty-string body is sent as POST', call: ['/x', ''], reply: { body: {} } },
  { name: 'method override with body', call: ['/patients/3', { name: 'x' }, { method: 'PUT' }], reply: { body: { ok: true } } },
  { name: 'DELETE without body', call: ['/patients/3', undefined, { method: 'DELETE' }], reply: { body: { ok: true } } },
  { name: 'idempotency key and If-Match', call: ['/invoices', { a: 1 }, { idempotencyKey: 'k-1', ifMatch: 3 }], token: 't', reply: { body: {} } },
  { name: 'If-Match 0 is still sent', call: ['/invoices/1', { a: 1 }, { method: 'PATCH', ifMatch: 0 }], reply: { body: {} } },
  { name: 'custom headers are merged and the token wins', call: ['/x', undefined, { headers: { 'X-A': '1', Authorization: 'Bearer other' } }], token: 'mine', reply: { body: {} } },
  { name: 'network failure', call: ['/x'], reply: { networkError: true } },
  { name: 'network failure (English)', call: ['/x'], lang: 'en', reply: { networkError: true } },
  { name: 'server error with Arabic message', call: ['/x', { a: 1 }], reply: { status: 400, body: { error: { code: 'VALIDATION_ERROR', message: 'بيانات غير صحيحة', details: { fields: ['name', 'mrn'] } } } } },
  { name: 'server error without a message', call: ['/x'], reply: { status: 500, body: { error: { code: 'BOOM' } } } },
  { name: 'error body that is not JSON', call: ['/x'], reply: { status: 502, raw: '<html>bad gateway</html>' } },
  { name: 'English error from the code, with fields', call: ['/x', { a: 1 }], lang: 'en', reply: { status: 422, body: { error: { code: 'VALIDATION_ERROR', message: 'ignored', details: { fields: ['name', 'mrn'] } } } } },
  { name: 'English error with an unknown code', call: ['/x'], lang: 'en', reply: { status: 500, body: { error: { code: 'NOPE' } } } },
  { name: '401 while logged in logs out', call: ['/me'], token: 'expired', reply: { status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'انتهت الجلسة' } } } },
  { name: '401 while logged out does not log out', call: ['/auth/login', { u: 1 }], reply: { status: 401, body: { error: { code: 'INVALID_CREDENTIALS', message: 'بيانات الدخول غير صحيحة' } } } },
  { name: 'success with an empty / non-JSON body', call: ['/x'], reply: { status: 200, raw: '' } }
];

const makeResponse = (r: Reply = {}) => {
  const status = r.status ?? 200;
  const text = r.raw ?? JSON.stringify(r.body ?? {});
  return new Response(text, { status, headers: { 'Content-Type': 'application/json' } });
};

async function run(impl: Api, s: Scenario) {
  sessionStorage.clear();
  if (s.token) session.save({ token: s.token, user: { roles: ['cashier'] } });
  const location = { href: '/screens/x/' };
  vi.stubGlobal('location', location);
  const calls: Array<{ url: string; init: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: unknown) => {
    calls.push({ url, init });
    if (s.reply?.networkError) throw new TypeError('Failed to fetch');
    return makeResponse(s.reply);
  }));
  let outcome: unknown;
  try {
    outcome = { value: await impl(...s.call) };
  } catch (e) {
    const err = e as Error & { status?: number; details?: unknown };
    outcome = { error: { message: err.message, status: err.status, details: err.details } };
  }
  return { calls, outcome, loggedOut: sessionStorage.length === 0 && Boolean(s.token), redirected: location.href !== '/screens/x/' };
}

async function setLang(lang: 'ar' | 'en') {
  const messages = MESSAGES[lang];
  const storage = { getItem: () => lang, setItem: () => {} };
  const fetchFn = (async () => new Response(JSON.stringify(messages))) as unknown as typeof fetch;
  const i18n = initI18n({ storage, root: document.createElement('html'), fetchFn });
  await i18n.ready;
  // legacy pages load i18n.js before api.js, so a global `i18n` always exists there
  (globalThis as Record<string, unknown>).i18n = {
    lang, has: (k: string) => k in messages, t: (k: string) => messages[k] ?? k
  };
}

beforeEach(() => sessionStorage.clear());
afterEach(() => { vi.unstubAllGlobals(); delete (globalThis as Record<string, unknown>).i18n; });

describe('api() matches the legacy api.js', () => {
  for (const s of scenarios) {
    it(s.name, async () => {
      await setLang(s.lang ?? 'ar');
      const before = await run(legacy.api, s);
      await setLang(s.lang ?? 'ar');
      const after = await run(modernApi as Api, s);
      expect(after.calls).toEqual(before.calls);
      expect(after.outcome).toEqual(before.outcome);
      expect(after.loggedOut).toBe(before.loggedOut);
      expect(after.redirected).toBe(before.redirected);
    });
  }

  it('logs out to the absolute login URL (legacy used a relative ../login/)', async () => {
    const location = { href: '/screens/cashier/' };
    vi.stubGlobal('location', location);
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ status: 401, body: { error: { message: 'x' } } })));
    session.save({ token: 'old', user: {} });
    await expect(modernApi('/me')).rejects.toThrow();
    expect(location.href).toBe('/screens/login/');
  });

  it('adds the error code on top of the legacy error shape', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => makeResponse({ status: 409, body: { error: { code: 'CONFLICT', message: 'م' } } })));
    await expect(modernApi('/x')).rejects.toMatchObject({ status: 409, code: 'CONFLICT', message: 'م' });
  });
});
