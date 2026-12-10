import { useLoad } from '../../lib/hooks';
import { api } from '../../lib/legacy';
import { AreaReport } from '../../admin-ops/reports';
import type { Access } from '../../admin-ops/OpsScreen';
import '../../admin-ops/ops.css';

const ORDER = ['admissions', 'maintenance', 'complaints', 'security', 'compliance', 'hotel', 'fleet', 'utilities', 'assets', 'purchasing', 'transactions'];

/** Every administrative area's indicators on one page, for the administrative director. */
export function Screen() {
  const { data, error } = useLoad(() => api<Access>('/admin-ops/access'));
  const areas = ORDER.filter((a) => data?.reports.includes(a));
  return (
    <div className="ops-screen">
      <div className="page-header">
        <h1 className="page-title">مؤشرات الإدارة</h1>
        <p className="page-subtitle">مؤشرات كل الأقسام الإدارية في صفحة واحدة؛ لكل قسم فترته وتصديره.</p>
      </div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      {data && !areas.length && <p className="message">ليس لديك صلاحية على مؤشرات الإدارة.</p>}
      <div className="panel">{areas.map((a) => <AreaReport key={a} area={a} compact />)}</div>
    </div>
  );
}
