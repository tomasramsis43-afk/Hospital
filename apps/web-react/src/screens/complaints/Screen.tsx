import { OpsScreen } from '../../admin-ops/OpsScreen';
import { num } from '../../lib/format';

export function Screen() {
  return (
    <OpsScreen title="الشكاوى والمقترحات" subtitle="شكاوى ومقترحات المرضى والزوار: التسجيل، والتحويل للمسؤول، والحل، وزمن الحل."
      tabs={[
        { id: 'list', label: 'الشكاوى والمقترحات', register: 'complaints', createLabel: 'تسجيل شكوى أو مقترح',
          columns: ['kind', 'category', 'party', 'partyName', 'departmentId', 'priority', 'assignedTo', 'receivedAt'],
          extra: [
            { key: 'desc', label: 'التفاصيل', render: (r) => String(r.description || '').slice(0, 80) },
            { key: 'hrs', label: 'زمن الحل', className: 'n', render: (r) => (r.resolutionHours == null ? (r.overdue ? <span className="text-danger">متأخرة</span> : '—') : `${num(r.resolutionHours, 1)} س`) }
          ] },
        { id: 'rep', label: 'المؤشرات', report: 'complaints' }
      ]} />
  );
}
