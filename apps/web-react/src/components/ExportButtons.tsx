import { lang, toast, tx, type ExportColumn, type ExportSpec } from '../lib/legacy';

/** One column of a list export: a header and how to read the value from a row. */
/** tr: the values are fixed Arabic labels (status, method, …) that follow the interface language. */
export type ExportCol<T> = ExportColumn & { value(row: T): unknown; tr?: boolean };

type Common = {
  title: string;
  subtitle?: string;
  meta?: Array<[string, unknown]>;
  filename?: string;
  /** Extra rows after the list (already formatted), on top of the automatic totals. */
  foot?: unknown[][];
};
type ListProps<T> = Common & { rows: readonly T[] | null | undefined; columns: Array<ExportCol<T>> };
/** Or the rows are read when the button is pressed (e.g. HospitalExport.fromContainer on a rendered report). */
type SourceProps = Common & { source(): Pick<ExportSpec, 'columns' | 'rows'> & { foot?: unknown[][] } };
type Props<T> = ListProps<T> | SourceProps;

const LABEL = { ar: { pdf: 'طباعة PDF', excel: 'تصدير Excel', failed: 'تعذر التصدير' }, en: { pdf: 'Print PDF', excel: 'Export Excel', failed: 'Export failed' } };

/** Builds the export spec for a list (also used by screens that export from their own buttons). */
export function exportSpec<T>(props: Props<T>): ExportSpec {
  const { title, subtitle, meta, filename, foot } = props;
  if ('source' in props) {
    const got = props.source();
    return { title, subtitle, meta, filename, ...got, foot: [...(got.foot || []), ...(foot || [])] };
  }
  const { rows, columns } = props;
  return {
    title, subtitle, meta, filename, foot,
    columns: columns.map((c): ExportColumn => ({ label: c.label, type: c.type, total: c.total })),
    rows: (rows || []).map((r) => columns.map((c) => {
      const v = c.value(r) ?? '';
      return c.tr && typeof v === 'string' && lang() === 'en' ? tx(v) : v;
    }))
  };
}

/** Runs HospitalExport.pdf / .excel for a spec and reports a failure as a toast. */
export function runExport(kind: 'pdf' | 'excel', spec: ExportSpec) {
  const x = window.HospitalExport;
  try {
    if (!x) throw new Error('export module not loaded');
    x[kind](spec);
  } catch (e) {
    toast.error(`${LABEL[lang()].failed}: ${(e as Error).message}`);
  }
}

const PRINT = <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9V3h12v6" /><rect x="3" y="9" width="18" height="8" rx="2" /><path d="M7 14h10v7H7z" /></svg>;
const SHEET = <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13l4 5M12 13l-4 5" /></svg>;

/** "Print PDF" and "Export Excel" for a list that is not a table (cards, rows of divs). Put it in the panel title. */
export function ExportButtons<T>(props: Props<T>) {
  const l = LABEL[lang()];
  const go = (kind: 'pdf' | 'excel') => () => {
    try { runExport(kind, exportSpec(props)); } catch (e) { toast.error(`${l.failed}: ${(e as Error).message}`); }
  };
  return (
    <span className="tt-export export-buttons noprint">
      <button type="button" className="btn btn-sm" onClick={go('pdf')} translate="no">{PRINT}<span>{l.pdf}</span></button>
      <button type="button" className="btn btn-sm" onClick={go('excel')} translate="no">{SHEET}<span>{l.excel}</span></button>
    </span>
  );
}
