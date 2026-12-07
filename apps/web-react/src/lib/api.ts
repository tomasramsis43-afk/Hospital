import { getI18n, translate } from './i18n';
import { session } from './session';

export interface ApiErrorBody {
  code?: string;
  message?: string;
  details?: { fields?: string[]; [key: string]: unknown };
}

export class ApiError extends Error {
  status?: number;
  details?: ApiErrorBody['details'];
  code?: string;
}

export interface ApiOptions {
  method?: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  ifMatch?: string | number;
}

// Server messages are Arabic; other languages are resolved from the error code (same rules as errorMessage() in api.js).
function errorMessage(error?: ApiErrorBody): string {
  const i18n = getI18n();
  if (!i18n || i18n.lang === 'ar') return error?.message || translate('error.generic', 'تعذر تنفيذ الطلب');
  const key = `error.${error?.code}`;
  const text = i18n.t(i18n.has(key) ? key : 'error.generic');
  const fields = error?.details?.fields;
  return fields ? `${text}: ${fields.join(', ')}` : text;
}

/**
 * Port of api() in apps/web/assets/js/api.js: same headers, method inference, error messages,
 * `status` + `details` on errors, and automatic logout on 401 for a logged-in session.
 * (tests/api.parity.test.ts runs the legacy file side by side to keep it that way.)
 */
export async function api<T = unknown>(path: string, body?: unknown, options: ApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  const hasBody = body !== undefined && body !== null;
  if (hasBody) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  if (options.ifMatch != null) headers['If-Match'] = String(options.ifMatch);
  const method = options.method || (hasBody ? 'POST' : 'GET');

  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: hasBody ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(translate('error.network', 'تعذر الاتصال بالخادم'));
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session.token) session.logout();
  if (!res.ok) {
    const err = new ApiError(errorMessage(data.error));
    err.status = res.status;
    err.details = data.error?.details;
    err.code = data.error?.code;
    throw err;
  }
  return data as T;
}
