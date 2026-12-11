import { OpsScreen } from '../../admin-ops/OpsScreen';
import { money } from '../../lib/format';

export function Screen() {
  return (
    <OpsScreen title="الخدمات الفندقية" subtitle="التغذية، والمغسلة والمفروشات، والنظافة، ومكافحة الحشرات، والنفايات."
      tabs={[
        { id: 'meals', label: 'التغذية', register: 'kitchen-meals', extra: [{ key: 'cost', label: 'الإجمالي', className: 'n', render: (r) => money(r.totalCost) }] },
        { id: 'laundry', label: 'المغسلة', register: 'laundry' },
        { id: 'linen', label: 'جرد المفروشات', register: 'linen-stock',
          extra: [{ key: 'par', label: '', render: (r) => (r.belowPar ? <span className="text-danger">أقل من المطلوب</span> : '') }] },
        { id: 'cleaning', label: 'النظافة', register: 'cleaning' },
        { id: 'pest', label: 'مكافحة الحشرات', register: 'pest-control' },
        { id: 'waste', label: 'النفايات', register: 'waste' },
        { id: 'rep', label: 'المؤشرات', report: 'hotel' }
      ]} />
  );
}
