import { session } from './session';

export class ApiError extends Error {
  status?: number;
  details?: unknown;
}

export interface ApiOptions {
  method?: string;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  ifMatch?: string | number;
}

// Port of api() from apps/web/assets/js/api.js (same endpoints, headers and 401 handling).
// Server messages are already Arabic, so error.message is shown as-is.
export async function api<T = any>(path: string, body?: unknown, options: ApiOptions = {}): Promise<T> {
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
    throw new ApiError('تعذر الاتصال بالخادم');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session.token) session.logout();
  if (!res.ok) {
    const err = new ApiError(data?.error?.message || 'تعذر تنفيذ الطلب');
    err.status = res.status;
    err.details = data?.error?.details;
    throw err;
  }
  return data as T;
}
