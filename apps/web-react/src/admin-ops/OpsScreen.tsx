/**
 * The frame of every administrative operations screen: a title, tabs for the registers and the
 * report the user may open, and the active tab. Tabs the user may not open are not shown.
 */
import { useState, type ReactNode } from 'react';
import { api } from '../lib/legacy';
import { useLoad } from '../lib/hooks';
import { OPS, Register, Tabs, type Column, type Lookups, type Row, type Schema } from './Register';
import { AreaReport } from './reports';
import './ops.css';

export type Access = { registers: string[]; reports: string[]; ops: Record<string, boolean> };
export type Ctx = { lookups: Lookups; schemas: Record<string, Schema>; access: Access; reload(): Promise<void> };
export type Tab = {
  id: string; label: string;
  register?: string; report?: string;
  columns?: string[]; extra?: Column[]; note?: string; createLabel?: string;
  rowTools?(row: Row, reload: () => Promise<void>, ctx: Ctx): ReactNode;
  render?(ctx: Ctx): ReactNode;
  visible?(ctx: Ctx): boolean;
};

export function useOpsData(registers: string[]) {
  const joined = registers.join(',');
  return useLoad(async () => {
    const access = await api<Access>(`${OPS}/access`);
    const list = joined.split(',').filter((k) => access.registers.includes(k));
    const [lookups, ...schemas] = await Promise.all([api<Lookups>(`${OPS}/lookups`), ...list.map((k) => api<Schema>(`${OPS}/schema/${k}`))]);
    const byKey: Record<string, Schema> = {};
    list.forEach((k, i) => { byKey[k] = schemas[i]; });
    return { access, lookups, schemas: byKey };
  }, joined);
}

export function OpsScreen({ title, subtitle, tabs }: { title: string; subtitle?: string; tabs: Tab[] }) {
  const registers = [...new Set(tabs.map((t) => t.register).filter(Boolean) as string[])];
  const { data, error, reload } = useOpsData(registers);
  const ctx: Ctx | null = data ? { ...data, reload } : null;
  const shown = ctx ? tabs.filter((t) => (t.register ? !!ctx.schemas[t.register] : true) && (t.report ? ctx.access.reports.includes(t.report) : true) && (t.visible ? t.visible(ctx) : true)) : [];
  const [active, setActive] = useState('');
  const tab = shown.find((t) => t.id === active) || shown[0];

  return (
    <div className="ops-screen">
      <div className="page-header">
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {error && <p className="message error" role="alert">{error.status === 403 ? 'ليس لديك صلاحية لهذه الشاشة.' : error.message}</p>}
      {ctx && !shown.length && <p className="message">ليس لديك صلاحية على أي قسم في هذه الشاشة.</p>}
      {ctx && tab && (
        <>
          {shown.length > 1 && <Tabs label={title} value={tab.id} tabs={shown.map((t) => [t.id, t.label])} onChange={setActive} />}
          <section className="panel" role="tabpanel" aria-label={tab.label}>
            {tab.note && <p className="ops-note">{tab.note}</p>}
            {tab.render ? tab.render(ctx)
              : tab.register ? (
                <Register key={tab.id} schema={ctx.schemas[tab.register]} lookups={ctx.lookups} columns={tab.columns} extra={tab.extra}
                  createLabel={tab.createLabel} rowTools={tab.rowTools ? (row, r) => tab.rowTools!(row, r, ctx) : undefined} />
              ) : tab.report ? <AreaReport key={tab.id} area={tab.report} /> : null}
          </section>
        </>
      )}
    </div>
  );
}
