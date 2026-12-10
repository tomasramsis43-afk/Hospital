import { OpsScreen } from '../../admin-ops/OpsScreen';
import { num } from '../../lib/format';
import type { Row } from '../../admin-ops/Register';

const mins = (v: unknown) => (v == null ? '—' : Number(v) >= 120 ? `${num(Number(v) / 60, 1)} س` : `${num(v)} د`);
const due = (r: Row) => {
  const d = Number(r.daysLeft);
  if (r.daysLeft == null) return '—';
  return <span className={d < 0 ? 'text-danger' : d <= 7 ? 'text-warning' : ''}>{d < 0 ? `متأخرة ${num(-d)} يوم` : d === 0 ? 'اليوم' : `بعد ${num(d)} يوم`}</span>;
};

export function Screen() {
  return (
    <OpsScreen title="الصيانة والمرافق" subtitle="بلاغات الأعطال وأوامر الشغل، والصيانة الوقائية، واستهلاك الكهرباء والمياه والغاز."
      tabs={[
        { id: 'wo', label: 'أوامر الشغل', register: 'work-orders', createLabel: 'إبلاغ عن عطل',
          columns: ['title', 'category', 'priority', 'location', 'departmentId', 'assignee', 'reportedAt'],
          extra: [
            { key: 'resp', label: 'الاستجابة', className: 'n', render: (r) => mins(r.responseMinutes) },
            { key: 'rep', label: 'الإصلاح', className: 'n', render: (r) => mins(r.repairMinutes) }
          ] },
        { id: 'pm', label: 'الصيانة الوقائية', register: 'pm-plans',
          columns: ['title', 'category', 'assetId', 'location', 'frequencyDays', 'nextDue', 'assignee', 'isActive'],
          extra: [{ key: 'due', label: 'الاستحقاق', render: due }, { key: 'last', label: 'آخر تنفيذ', render: (r) => String(r.lastDone || '—') }] },
        { id: 'pmx', label: 'سجل التنفيذ', register: 'pm-executions' },
        { id: 'util', label: 'المرافق', register: 'utilities',
          extra: [{ key: 'prev', label: 'الشهر السابق', className: 'n', render: (r) => (r.prevConsumption == null ? '—' : num(r.prevConsumption, 1)) }] },
        { id: 'rep', label: 'مؤشرات الصيانة', report: 'maintenance' },
        { id: 'urep', label: 'تقرير المرافق', report: 'utilities' }
      ]} />
  );
}
