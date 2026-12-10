/**
 * Toast notifications, in React. Replaces apps/web/assets/js/toast.js: the same look (the .toast classes in
 * components.css), the same window.toast API for the runtime modules that call it (src/runtime/offline.ts, table-tools.ts),
 * and one shared list rendered into #toast-root.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';

export type ToastType = 'success' | 'error' | 'info' | 'warning';
/** duration in ms (receipt numbers deserve longer); silent skips the sound (sound.js). */
export type ToastOptions = { duration?: number; silent?: boolean };
type Item = { id: number; type: ToastType; message: string; duration: number };

let items: Item[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const remove = (id: number) => { items = items.filter((i) => i.id !== id); emit(); };

const ICONS: Record<ToastType, React.ReactNode> = {
  success: <path d="M20 6L9 17l-5-5" />,
  error: <><circle cx="12" cy="12" r="10" /><path d="M15 9l-6 6M9 9l6 6" /></>,
  info: <><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></>,
  warning: <><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" /><path d="M12 9v4M12 17h.01" /></>
};

const closeLabel = () => (document.documentElement.lang === 'en' ? 'Close' : 'إغلاق');

function Toast({ item }: { item: Item }) {
  const [phase, setPhase] = useState<'new' | 'in' | 'out'>('new');
  useEffect(() => {
    const frame = requestAnimationFrame(() => setPhase((p) => (p === 'new' ? 'in' : p)));
    const timer = item.duration > 0 ? setTimeout(() => setPhase('out'), item.duration) : undefined;
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [item.duration]);
  useEffect(() => {
    if (phase !== 'out') return;
    const t = setTimeout(() => remove(item.id), 220);
    return () => clearTimeout(t);
  }, [phase, item.id]);
  const cls = `toast toast-${item.type}${phase === 'in' ? ' toast-in' : phase === 'out' ? ' toast-out' : ''}`;
  return (
    <div className={cls} role={item.type === 'error' ? 'alert' : 'status'}>
      <span className="toast-icon" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">{ICONS[item.type]}</svg>
      </span>
      <span className="toast-msg">{item.message}</span>
      <button type="button" className="toast-close" aria-label={closeLabel()} onClick={() => setPhase('out')}>×</button>
    </div>
  );
}

function Toaster() {
  const list = useSyncExternalStore(subscribe, () => items);
  return <>{list.map((item) => <Toast key={item.id} item={item} />)}</>;
}

let mounted = false;
function mount() {
  if (mounted) return;
  mounted = true;
  let el = document.getElementById('toast-root');
  if (!el) {
    el = Object.assign(document.createElement('div'), { id: 'toast-root', className: 'toast-root' });
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  createRoot(el).render(<Toaster />);
}

export function showToast(type: ToastType, message: unknown, opts: ToastOptions = {}) {
  mount();
  const item: Item = { id: nextId++, type, message: String(message ?? ''), duration: opts.duration ?? (type === 'error' ? 5500 : 3200) };
  items = [...items, item];
  emit();
  if (!opts.silent) window.sound?.play(type);
  return { close: () => remove(item.id) };
}

export const toast = {
  success: (m: unknown, o?: ToastOptions) => showToast('success', m, o),
  error: (m: unknown, o?: ToastOptions) => showToast('error', m, o),
  info: (m: unknown, o?: ToastOptions) => showToast('info', m, o),
  warning: (m: unknown, o?: ToastOptions) => showToast('warning', m, o)
};

// The plain scripts of the page shell still call window.toast.
(window as unknown as { toast: typeof toast }).toast = toast;
