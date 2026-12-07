// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createI18n, getI18n, initI18n, translate } from '../src/lib/i18n';

const memoryStorage = (initial: Record<string, string> = {}) => {
  const data = { ...initial };
  return { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v; }, data };
};
const files = (map: Record<string, Record<string, string>>) =>
  vi.fn(async (url: RequestInfo | URL) => {
    const lang = String(url).match(/\/i18n\/(\w+)\.json$/)?.[1] ?? '';
    return new Response(JSON.stringify(map[lang] ?? {}));
  }) as unknown as typeof fetch;

describe('i18n', () => {
  it('defaults to Arabic / RTL and loads /i18n/ar.json', async () => {
    const root = document.createElement('html');
    const fetchFn = files({ ar: { hello: 'مرحبا {name}' } });
    const i18n = createI18n({ storage: memoryStorage(), root, fetchFn });
    await i18n.ready;
    expect(i18n.lang).toBe('ar');
    expect(root.lang).toBe('ar');
    expect(root.dir).toBe('rtl');
    expect(fetchFn).toHaveBeenCalledWith('/i18n/ar.json');
    expect(i18n.t('hello', { name: 'منى' })).toBe('مرحبا منى');
  });

  it('uses English / LTR when lang=en is stored', async () => {
    const root = document.createElement('html');
    const i18n = createI18n({ storage: memoryStorage({ lang: 'en' }), root, fetchFn: files({ en: { ok: 'Saved' } }) });
    await i18n.ready;
    expect(i18n.lang).toBe('en');
    expect(root.dir).toBe('ltr');
    expect(i18n.t('ok')).toBe('Saved');
  });

  it('ignores unknown stored languages', () => {
    const i18n = createI18n({ storage: memoryStorage({ lang: 'fr' }), root: document.createElement('html'), fetchFn: files({}) });
    expect(i18n.lang).toBe('ar');
  });

  it('returns the key for unknown messages, blanks for missing variables, and exposes has()', async () => {
    const i18n = createI18n({ storage: memoryStorage(), root: document.createElement('html'), fetchFn: files({ ar: { a: 'x {n} y' } }) });
    await i18n.ready;
    expect(i18n.t('missing.key')).toBe('missing.key');
    expect(i18n.t('a')).toBe('x  y');
    expect(i18n.has('a')).toBe(true);
    expect(i18n.has('missing.key')).toBe(false);
  });

  it('keeps working (keys shown) when the message file cannot be loaded', async () => {
    const failing = vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    const i18n = createI18n({ storage: memoryStorage(), root: document.createElement('html'), fetchFn: failing });
    await expect(i18n.ready).resolves.toBeUndefined();
    expect(i18n.t('some.key')).toBe('some.key');
  });

  it('toggle stores the other language and reloads', () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    createI18n({ storage, root: document.createElement('html'), fetchFn: files({}), reload }).toggle();
    expect(storage.data.lang).toBe('en');
    expect(reload).toHaveBeenCalledOnce();
  });

  it('translate() falls back until initI18n() has run, then uses the messages', async () => {
    expect(getI18n()).toBeNull();
    expect(translate('error.network', 'تعذر الاتصال بالخادم')).toBe('تعذر الاتصال بالخادم');
    const i18n = initI18n({ storage: memoryStorage(), root: document.createElement('html'), fetchFn: files({ ar: { 'error.network': 'لا يوجد اتصال' } }) });
    await i18n.ready;
    expect(translate('error.network', 'x')).toBe('لا يوجد اتصال');
  });
});
