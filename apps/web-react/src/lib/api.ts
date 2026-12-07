/**
 * API client — mirrors apps/web/assets/js/api.js `api()` behaviour:
 * - Bearer token from session
 * - Content-Type JSON when body is present
 * - Idempotency-Key / If-Match optional headers
 * - POST when body is provided, otherwise GET (unless method is set)
 * - Network failure → translated generic network error
 * - 401 with a token → session.logout()
 * - Non-OK → Error with .status and .details (including details.fields)
 * - Arabic server messages kept as-is when lang is ar; otherwise error.{code}
 */

import { session } from './session';
import { getI18n } from './i18n';

export type ApiErrorDetails = {
  fields?: string[];
  [key: string]: unknown;
};

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: ApiErrorDetails;

  constructor(message: string, status: number, opts?: { code?: string; details?: ApiErrorDetails }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = opts?.code;
    this.details = opts?.details;
  }
}

export type ApiOptions = {
  method?: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  ifMatch?: string | number;
  /** Override the shared i18n used for error messages (tests). */
  t?: (key: string, fallback?: string) => string;
  lang?: 'ar' | 'en';
  /** Injected fetch for tests. */
  fetch?: typeof fetch;
  /** Skip auto-logout on 401 (tests). */
  skipLogout?: boolean;
};

type ServerErrorBody = {
  error?: {
    message?: string;
    code?: string;
    details?: ApiErrorDetails;
  };
};

function translate(key: string, fallback: string, t?: (key: string, fallback?: string) => string): string {
  if (t) {
    const value = t(key, fallback);
    return value === key ? fallback : value;
  }
  try {
    const i18n = getI18n();
    const value = i18n.t(key);
    return value === key ? fallback : value;
  } catch {
    return fallback;
  }
}

function currentLang(explicit?: 'ar' | 'en'): 'ar' | 'en' {
  if (explicit) return explicit;
  try {
    return getI18n().lang;
  } catch {
    return 'ar';
  }
}

/**
 * Build the human-readable message the same way legacy `errorMessage` does.
 * Server messages are Arabic; other languages resolve from the error code.
 */
export function formatErrorMessage(
  data: ServerErrorBody | undefined,
  opts?: { lang?: 'ar' | 'en'; t?: (key: string, fallback?: string) => string }
): string {
  const lang = currentLang(opts?.lang);
  const err = data?.error;
  if (lang === 'ar') {
    return err?.message || translate('error.generic', 'تعذر تنفيذ الطلب', opts?.t);
  }
  const codeKey = err?.code ? `error.${err.code}` : 'error.generic';
  let text = translate(codeKey, translate('error.generic', 'تعذر تنفيذ الطلب', opts?.t), opts?.t);
  // If the code key was missing, translate returned the key itself — fall back.
  if (text === codeKey) text = translate('error.generic', 'تعذر تنفيذ الطلب', opts?.t);
  const fields = err?.details?.fields;
  return fields?.length ? `${text}: ${fields.join(', ')}` : text;
}

export async function api<T = unknown>(
  path: string,
  body?: unknown,
  options: ApiOptions = {}
): Promise<T> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  if (options.ifMatch != null) headers['If-Match'] = String(options.ifMatch);

  const method = options.method || (body !== undefined && body !== null ? 'POST' : 'GET');
  const doFetch = options.fetch ?? fetch;

  let res: Response;
  try {
    res = await doFetch(`/api${path}`, {
      method,
      headers,
      body: body !== undefined && body !== null ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new Error(translate('error.network', 'تعذر الاتصال بالخادم', options.t));
  }

  const data = (await res.json().catch(() => ({}))) as ServerErrorBody & T;

  if (res.status === 401 && session.token && !options.skipLogout) {
    session.logout();
  }

  if (!res.ok) {
    const message = formatErrorMessage(data, { lang: options.lang, t: options.t });
    throw new ApiError(message, res.status, {
      code: data.error?.code,
      details: data.error?.details
    });
  }

  return data as T;
}
