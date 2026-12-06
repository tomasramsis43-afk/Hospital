import type { ReactNode } from 'react';
import { EmptyState } from './EmptyState';

export interface Column<T> {
  label: string;
  render: (row: T) => ReactNode;
}

/** React counterpart of ui.renderTable. React escapes values by itself, so no html``/raw() is needed. */
export function DataTable<T>({ columns, rows, onRowClick, emptyTitle, emptyHint, rowKey }: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  onRowClick?: (row: T) => void;
  emptyTitle?: string;
  emptyHint?: string;
}) {
  if (!rows.length) return <EmptyState title={emptyTitle} hint={emptyHint} />;
  return (
    <div className="table-wrap">
      <table className={`data-table${onRowClick ? ' is-clickable' : ''}`}>
        <thead>
          <tr>{columns.map((c) => <th key={c.label} scope="col">{c.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} onClick={onRowClick ? () => onRowClick(row) : undefined}>
              {columns.map((c) => <td key={c.label}>{c.render(row)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
