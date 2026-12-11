import { OpsScreen } from '../../admin-ops/OpsScreen';
import { money, num } from '../../lib/format';
import type { Row } from '../../admin-ops/Register';

const left = (v: unknown) => (v == null ? '—' : <span className={Number(v) < 0 ? 'text-danger' : Number(v) <= 30 ? 'text-warning' : ''}>{Number(v) < 0 ? 'منتهية' : `${num(v)} يوم`}</span>);

export function Screen() {
  return (
    <OpsScreen title="الحركة والإسعاف" subtitle="المركبات والرحلات، والوقود، والصيانة، والمخالفات المرورية."
      tabs={[
        { id: 'vehicles', label: 'المركبات', register: 'vehicles',
          extra: [
            { key: 'lic', label: 'الرخصة', className: 'n', render: (r: Row) => left(r.licenseDaysLeft) },
            { key: 'ins', label: 'التأمين', className: 'n', render: (r: Row) => left(r.insuranceDaysLeft) },
            { key: 'vio', label: 'مخالفات غير مسددة', className: 'n', render: (r: Row) => (Number(r.unpaidViolations) ? money(r.unpaidViolations) : '—') }
          ] },
        { id: 'trips', label: 'الرحلات', register: 'trips', createLabel: 'تسجيل خروج مركبة',
          extra: [{ key: 'km', label: 'المسافة (كم)', className: 'n', render: (r: Row) => (r.distanceKm == null ? '—' : num(r.distanceKm)) }] },
        { id: 'fuel', label: 'الوقود', register: 'fuel' },
        { id: 'maint', label: 'الصيانة', register: 'vehicle-maintenance' },
        { id: 'vio', label: 'المخالفات', register: 'violations' },
        { id: 'rep', label: 'المؤشرات', report: 'fleet' }
      ]} />
  );
}
