import { useEffect, useRef, type ReactNode } from 'react';

/** Modal built on the native <dialog>: focus trap, Esc and backdrop come from the browser. */
export function Dialog({ open, title, onClose, children, footer }: {
  open: boolean; title: string; onClose: () => void; children?: ReactNode; footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog ref={ref} className="panel" onClose={onClose} aria-label={title}
      style={{ padding: 20, minWidth: 320, maxWidth: '90vw' }}>
      <h2 style={{ marginTop: 0 }}>{title}</h2>
      {children}
      {footer && <div className="actions" style={{ marginTop: 16 }}>{footer}</div>}
    </dialog>
  );
}
