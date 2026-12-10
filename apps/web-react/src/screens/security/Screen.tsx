import { OpsScreen } from '../../admin-ops/OpsScreen';
import { num } from '../../lib/format';

export function Screen() {
  return (
    <OpsScreen title="الأمن والزوار" subtitle="سجل دخول وخروج الزوار، والبلاغات الأمنية ومتابعتها."
      tabs={[
        { id: 'visitors', label: 'سجل الزوار', register: 'visitors', createLabel: 'تسجيل دخول زائر',
          extra: [{ key: 'in', label: 'مدة البقاء', className: 'n', render: (r) => {
            const m = Number(r.minutesInside);
            return r.minutesInside == null ? '—' : <span className={r.status === 'in' && m > 720 ? 'text-danger' : ''}>{m >= 60 ? `${num(m / 60, 1)} س` : `${num(m)} د`}</span>;
          } }] },
        { id: 'incidents', label: 'البلاغات الأمنية', register: 'security-incidents', createLabel: 'تسجيل بلاغ',
          columns: ['type', 'severity', 'location', 'occurredAt', 'policeNotified'],
          extra: [{ key: 'd', label: 'الوصف', render: (r) => String(r.description || '').slice(0, 80) }] },
        { id: 'rep', label: 'المؤشرات', report: 'security' }
      ]} />
  );
}
