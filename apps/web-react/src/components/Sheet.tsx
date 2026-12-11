import { useEffect, useId, useRef, type ReactNode } from 'react';

/**
 * A modal sheet for a data-entry form that used to sit beside its list.
 * Children are mounted only while open, so the form starts empty every time.
 * Close it from the form's success path with onClose (Escape and the close button also close it).
 */
export function Sheet({ title, open, onClose, children, wide }: { title: string; open: boolean; onClose(): void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      d.querySelector<HTMLElement>('.sheet-body input:not([type=hidden]), .sheet-body select, .sheet-body textarea')?.focus();
    } else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={`edit-dialog sheet${wide ? ' wide' : ''}`} aria-labelledby={titleId} onClose={onClose}>
      <div className="sheet-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="btn btn-ghost btn-sm sheet-close" onClick={onClose} aria-label="إغلاق">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </div>
      <div className="sheet-body">{open && children}</div>
    </dialog>
  );
}

/** The "+ Add" button that opens a sheet, for a panel title. */
export function AddButton({ label, onClick, disabled }: { label: string; onClick(): void; disabled?: boolean }) {
  return (
    <button type="button" className="btn btn-primary btn-sm add-btn" onClick={onClick} disabled={disabled}>
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      <span>{label}</span>
    </button>
  );
}
