import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, formatErrorMessage } from '../src/lib/api';
import { session } from '../src/lib/session';
import { resetI18n, createI18n } from '../src/lib/i18n';

function mockStorage() {
  const map = new Map<string, string>();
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
  vi.stubGlobal('sessionStorage', mockStorage());
  vi.stubGlobal('localStorage', mockStorage());
  resetI18n();
  createI18n({
    lang: 'ar',
    messages: {
      'error.generic': 'تعذر تنفيذ الطلب',
      'error.network': 'تعذر الاتصال بالخادم',
      'error.VALIDATION_ERROR': 'بيانات غير صحيحة'
    }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('formatErrorMessage', () => {
  it('returns Arabic server message when lang is ar', () => {
    expect(
      formatErrorMessage({ error: { message: 'الاسم مطلوب', code: 'VALIDATION_ERROR' } }, { lang: 'ar' })
    ).toBe('الاسم مطلوب');
  });

  it('falls back to generic Arabic when no message', () => {
    expect(formatErrorMessage({}, { lang: 'ar' })).toBe('تعذر تنفيذ الطلب');
  });

  it('uses error code key in English and appends fields', () => {
    const msg = formatErrorMessage(
      { error: { message: 'Arabic only', code: 'VALIDATION_ERROR', details: { fields: ['fullName', 'phone'] } } },
      { lang: 'en', t: (key, fallback) => (key === 'error.VALIDATION_ERROR' ? 'Invalid data' : (fallback ?? key)) }
    );
    expect(msg).toBe('Invalid data: fullName, phone');
  });
});

describe('api', () => {
  it('sends GET without body and returns JSON', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    const data = await api('/health', undefined, { fetch: fetchMock });
    expect(data).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/health', expect.objectContaining({ method: 'GET' }));
  });

  it('sends POST with JSON body and Authorization when session has a token', async () => {
    session.save({ token: 'tok-1', user: { roles: ['reception'] } });
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe('POST');
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-1');
      expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
      expect(init?.body).toBe(JSON.stringify({ fullName: 'أحمد' }));
      return new Response(JSON.stringify({ id: 1 }), { status: 200 });
    });
    const data = await api('/patients', { fullName: 'أحمد' }, { fetch: fetchMock });
    expect(data).toEqual({ id: 1 });
  });

  it('forwards Idempotency-Key and If-Match', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const h = init?.headers as Record<string, string>;
      expect(h['Idempotency-Key']).toBe('abc');
      expect(h['If-Match']).toBe('3');
      return new Response('{}', { status: 200 });
    });
    await api('/invoices/1/pay', { amount: 10 }, {
      fetch: fetchMock,
      idempotencyKey: 'abc',
      ifMatch: 3
    });
  });

  it('throws on network failure with network message', async () => {
    const fetchMock = vi.fn(async () => { throw new TypeError('failed'); });
    await expect(api('/x', undefined, { fetch: fetchMock })).rejects.toThrow('تعذر الاتصال بالخادم');
  });

  it('throws ApiError with status and details.fields on 400', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ error: { message: 'قيمة غير صحيحة', code: 'VALIDATION_ERROR', details: { fields: ['phone'] } } }),
        { status: 400 }
      )
    );
    try {
      await api('/patients', {}, { fetch: fetchMock, skipLogout: true });
      expect.fail('should throw');
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      const err = e as ApiError;
      expect(err.status).toBe(400);
      expect(err.details?.fields).toEqual(['phone']);
      expect(err.message).toBe('قيمة غير صحيحة');
    }
  });

  it('logs out on 401 when a token is present', async () => {
    session.save({ token: 'old', user: { roles: [] } });
    const href = { value: '' };
    vi.stubGlobal('location', {
      get href() { return href.value; },
      set href(v: string) { href.value = v; },
      reload: vi.fn()
    });
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'انتهت الجلسة' } }), { status: 401 })
    );
    await expect(api('/me', undefined, { fetch: fetchMock })).rejects.toBeInstanceOf(ApiError);
    expect(session.token).toBeNull();
    expect(href.value).toBe('../login/');
  });
});
