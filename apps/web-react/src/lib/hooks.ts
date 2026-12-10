import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { ApiError } from './legacy';

/**
 * Runs `load` on mount and again whenever `key` changes (pass the filters it depends on, e.g.
 * `${status}|${q}`); `reload()` runs it on demand. Only the latest call's result is kept.
 */
export function useLoad<T>(load: () => Promise<T>, key: string = '') {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  const seq = useRef(0);
  useEffect(() => { loadRef.current = load; });

  const reload = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    try {
      const out = await loadRef.current();
      if (id === seq.current) { setData(out); setError(null); }
    } catch (e) {
      if (id === seq.current) setError(e as ApiError);
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, []);

  // Started from a microtask so the effect itself sets no state (react-hooks/set-state-in-effect).
  useEffect(() => { void Promise.resolve().then(reload); }, [reload, key]);
  return { data, error, loading, reload, setData };
}

/** Re-run `fn` when another desk changes something under these live topics (live.js, SSE). */
export function useLive(topics: string | string[], fn: () => void) {
  const ref = useRef(fn);
  useEffect(() => { ref.current = fn; });
  const key = Array.isArray(topics) ? topics.join(',') : topics;
  useEffect(() => {
    const live = window.live;
    if (!live) return undefined;
    const list = key.split(',');
    const handler = () => ref.current();
    live.on(list, handler);
    return () => live.off(list, handler);
  }, [key]);
}

/** Wraps an async action: busy flag for the button, error toast, no double submit. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try { await fn(); } catch (e) { window.toast?.error((e as Error).message); } finally { busyRef.current = false; setBusy(false); }
  }, []);
  return { busy, run };
}

/** Keyboard navigation (arrows, Home/End, Enter) for a list-detail list whose rows carry `.ld-row`. */
export function useListNav<E extends HTMLElement>(ref: RefObject<E | null>, key: unknown) {
  useEffect(() => { window.ui?.listNav(ref.current); }, [ref, key]);
}

/**
 * Key-based translation (ar.json / en.json via i18n.t) for screens whose copy lives under keys
 * such as `or.schedule`. Re-renders once the dictionary has loaded.
 */
export function useT() {
  const [, setReady] = useState(false);
  useEffect(() => { void window.i18n?.ready.then(() => setReady(true)); }, []);
  return useCallback((key: string, vars?: Record<string, string | number>) => {
    const i18n = window.i18n as (Window['i18n'] & { t(k: string, v?: Record<string, string | number>): string }) | undefined;
    return i18n ? i18n.t(key, vars) : key;
  }, []);
}
