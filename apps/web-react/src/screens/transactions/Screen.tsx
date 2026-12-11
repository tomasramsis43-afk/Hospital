import { OpsScreen } from '../../admin-ops/OpsScreen';
import { num } from '../../lib/format';

export function Screen() {
  return (
    <OpsScreen title="المعاملات بين الأقسام" subtitle="مذكرات وطلبات تنتقل من قسم لقسم حتى تنجز، مع زمن الإنجاز ومكان انتظار كل معاملة."
      tabs={[
        { id: 'list', label: 'المعاملات', register: 'transactions', createLabel: 'معاملة جديدة',
          columns: ['subject', 'type', 'priority', 'fromDepartmentId', 'currentDepartmentId', 'dueDate', 'openedAt'],
          extra: [
            { key: 'age', label: 'العمر', className: 'n', render: (r) => (r.ageHours == null ? '—' : `${num(r.ageHours, 1)} س`) },
            { key: 'od', label: '', render: (r) => (r.overdue ? <span className="text-danger">متأخرة</span> : '') }
          ] },
        { id: 'rep', label: 'المؤشرات', report: 'transactions' }
      ]} />
  );
}
