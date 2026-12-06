import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

type ToastType = 'success' | 'error' | 'info' | 'warning';
interface ToastItem { id: number; type: ToastType; message: string }
interface ToastApi {
  success: (m: string, ms?: number) => void;
  error: (m: string, ms?: number) => void;
  info: (m: string, ms?: number) => void;
  warning: (m: string, ms?: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

// Same class names as apps/web/assets/css/components.css (.toast-root / .toast / .toast-in).
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);

  const show = useCallback((type: ToastType, message: string, ms?: number) => {
    const id = nextId.current++;
    setItems((list) => [...list, { id, type, message }]);
    const duration = ms ?? (type === 'error' ? 5500 : 3200);
    if (duration > 0) setTimeout(() => dismiss(id), duration);
  }, [dismiss]);

  const api = useMemo<ToastApi>(() => ({
    success: (m, ms) => show('success', m, ms),
    error: (m, ms) => show('error', m, ms),
    info: (m, ms) => show('info', m, ms),
    warning: (m, ms) => show('warning', m, ms)
  }), [show]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toast-root" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast toast-${t.type} toast-in`} role={t.type === 'error' ? 'alert' : 'status'}>
            <span className="toast-msg">{t.message}</span>
            <button type="button" className="toast-close" aria-label="إغلاق" onClick={() => dismiss(t.id)}>×</button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>');
  return ctx;
}
