import type { ReactNode } from 'react';

export function EmptyState({ title = 'لا توجد بيانات', hint, icon = '📋', action }: {
  title?: string; hint?: string; icon?: string; action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon" aria-hidden="true">{icon}</div>
      <h3 className="empty-title">{title}</h3>
      {hint && <p className="empty-hint">{hint}</p>}
      {action}
    </div>
  );
}
