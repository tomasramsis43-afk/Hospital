import { useEffect, useState } from 'react';
import { can, api } from '../../lib/legacy';
import { useLoad } from '../../lib/hooks';
import { Segmented } from '../../components/Segmented';
import { Employees } from './Employees';
import { EmployeeFile } from './EmployeeFile';
import { Leaves } from './Leaves';
import { Roster } from './Roster';
import { Payroll } from './Payroll';
import { Loans } from './Loans';
import type { Ctx, Employee } from './shared';

type Tab = 'employees' | 'leaves' | 'shifts' | 'payroll' | 'loans';
const TABS: Array<[Tab, string]> = [['employees', 'الموظفون'], ['leaves', 'الإجازات'], ['shifts', 'الورديات'], ['payroll', 'الرواتب'], ['loans', 'السلف والقروض']];
const fromHash = (): Tab => (TABS.some(([k]) => k === location.hash.slice(1)) ? (location.hash.slice(1) as Tab) : 'employees');

export function Screen() {
  const [tab, setTab] = useState<Tab>(fromHash);
  const [file, setFile] = useState<Employee | null>(null);
  const employees = useLoad(() => api<Employee[]>('/hr/employees?all=1'));
  const specialties = useLoad(() => api<string[]>('/specialties').then((l) => (Array.isArray(l) ? l : [])).catch(() => []));
  const org = useLoad(() => (can('user:manage', 'hr:manage', 'department:manage') ? api<Array<{ nameAr?: string }>>('/organization/departments').then((l) => [...new Set((Array.isArray(l) ? l : []).map((d) => d.nameAr).filter((n): n is string => !!n))]).catch(() => []) : Promise.resolve([])));
  const counts = useLoad(() => Promise.all([api<unknown[]>('/hr/leaves?status=pending').catch(() => []), api<unknown[]>('/hr/loans?status=pending').catch(() => [])]).then(([lv, ln]) => ({ leaves: lv.length, loans: ln.length })));
  useEffect(() => { const on = () => setTab(fromHash()); window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on); }, []);
  const pick = (t: Tab) => { setTab(t); history.replaceState(null, '', `#${t}`); };
  const ctx: Ctx = { employees: employees.data || [], specialties: specialties.data || [], orgDepartments: org.data || [], reloadEmployees: employees.reload, countsChanged: () => void counts.reload() };
  const badge: Partial<Record<Tab, number>> = { leaves: counts.data?.leaves, loans: counts.data?.loans };
  const current = file && (employees.data?.find((e) => e.id === file.id) || file);
  return (
    <div className="hr">
      <div className="hr-tabs"><Segmented label="أقسام الموارد البشرية" value={tab} options={TABS.map(([k, l]) => [k, badge[k] ? `${l} (${badge[k]})` : l])} onChange={pick} /></div>
      {tab === 'employees' && <>
        <Employees ctx={ctx} loaded={!!employees.data} onOpen={setFile} />
        {current && <EmployeeFile key={current.id} emp={current} ctx={ctx} onClose={() => setFile(null)} />}
      </>}
      {tab === 'leaves' && <Leaves ctx={ctx} />}
      {tab === 'shifts' && <Roster ctx={ctx} />}
      {tab === 'payroll' && <Payroll ctx={ctx} />}
      {tab === 'loans' && <Loans ctx={ctx} />}
    </div>
  );
}
