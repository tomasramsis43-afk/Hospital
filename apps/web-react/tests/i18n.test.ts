import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, detectLang, resetI18n } from '../src/lib/i18n';

function mockStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
    get length() { return map.size; },
    key: () => null
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', mockStorage());
  resetI18n();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('i18n', () => {
  it('defaults to Arabic and sets dir=rtl', () => {
    const doc = { documentElement: { lang: '', dir: '' } };
    vi.stubGlobal('document', doc);
    const i18n = createI18n({ messages: {} });
    expect(i18n.lang).toBe('ar');
    expect(doc.documentElement.lang).toBe('ar');
    expect(doc.documentElement.dir).toBe('rtl');
  });

  it('respects localStorage lang=en', () => {
    vi.stubGlobal('localStorage', mockStorage({ lang: 'en' }));
    const doc = { documentElement: { lang: '', dir: '' } };
    vi.stubGlobal('document', doc);
    const i18n = createI18n({ messages: {} });
    expect(i18n.lang).toBe('en');
    expect(doc.documentElement.dir).toBe('ltr');
  });

  it('interpolates {vars} and has()', () => {
    const i18n = createI18n({
      messages: { 'patient.registered': 'تم تسجيل المريض {mrn}' }
    });
    expect(i18n.t('patient.registered', { mrn: 'MRN-1' })).toBe('تم تسجيل المريض MRN-1');
    expect(i18n.has('patient.registered')).toBe(true);
    expect(i18n.has('missing')).toBe(false);
    expect(i18n.t('missing')).toBe('missing');
  });

  it('toggleLabel matches legacy', () => {
    expect(createI18n({ lang: 'ar', messages: {} }).toggleLabel()).toBe('English');
    expect(createI18n({ lang: 'en', messages: {} }).toggleLabel()).toBe('العربية');
  });

  it('detectLang reads storage', () => {
    expect(detectLang()).toBe('ar');
    vi.stubGlobal('localStorage', mockStorage({ lang: 'en' }));
    expect(detectLang()).toBe('en');
  });
});
