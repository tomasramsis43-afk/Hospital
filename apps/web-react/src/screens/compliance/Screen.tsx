import { OpsScreen } from '../../admin-ops/OpsScreen';
import { num } from '../../lib/format';
import type { Row } from '../../admin-ops/Register';

const left = (r: Row) => {
  if (r.daysLeft == null) return '—';
  const d = Number(r.daysLeft);
  const cls = r.state === 'expired' ? 'text-danger' : r.state === 'expiring' ? 'text-warning' : '';
  return <span className={cls}>{d < 0 ? `منتهي منذ ${num(-d)} يوم` : `${num(d)} يوم`}</span>;
};

export function Screen() {
  return (
    <OpsScreen title="التراخيص والعقود والتفتيش" subtitle="تراخيص المستشفى والموافقات الرسمية، وعقود شركات الخدمات ومستوى الخدمة، وملاحظات التفتيش ومتابعة تصحيحها."
      tabs={[
        { id: 'lic', label: 'التراخيص', register: 'licenses', columns: ['name', 'category', 'authority', 'licenseNo', 'expiryDate', 'owner', 'renewalStatus'],
          extra: [{ key: 'left', label: 'المتبقي', className: 'n', render: left }] },
        { id: 'con', label: 'عقود الخدمات', register: 'service-contracts',
          columns: ['vendor', 'service', 'contractNo', 'startDate', 'endDate', 'annualValue', 'slaResponseHours', 'autoRenew'],
          extra: [{ key: 'left', label: 'المتبقي', className: 'n', render: left },
            { key: 'score', label: 'متوسط التقييم', className: 'n', render: (r) => (r.avgScore == null ? '—' : num(r.avgScore)) }] },
        { id: 'eval', label: 'تقييم مستوى الخدمة', register: 'contract-evaluations' },
        { id: 'ins', label: 'زيارات التفتيش', register: 'inspections',
          extra: [{ key: 'open', label: 'ملاحظات مفتوحة', className: 'n', render: (r) => num(r.openFindings) }] },
        { id: 'find', label: 'ملاحظات التفتيش', register: 'inspection-findings',
          extra: [{ key: 'od', label: '', render: (r) => (r.overdue ? <span className="text-danger">متأخرة</span> : '') }] },
        { id: 'rep', label: 'المتابعة', report: 'compliance' }
      ]} />
  );
}
