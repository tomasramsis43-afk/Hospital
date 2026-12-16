import { useState } from 'react';
import { OpsScreen, type Ctx } from '../../admin-ops/OpsScreen';
import { OPS, type Row } from '../../admin-ops/Register';
import { api, apiOnce, ask, notice, toast } from '../../lib/legacy';
import { useAction } from '../../lib/hooks';
import { money } from '../../lib/format';

const cairoMonth = (back: number) => {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date()).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 - back, 1)).toISOString().slice(0, 7);
};

function Depreciation({ ctx }: { ctx: Ctx }) {
  const [month, setMonth] = useState(cairoMonth(1));
  const { busy, run } = useAction();
  const go = () => run(async () => {
    const r = await apiOnce<{ assets: number; total: string; journal: { entryNumber: string } | null }>(`${OPS}/fixed-assets/depreciation`, { month: `${month}-01` });
    if (!r.assets) toast.info('لا يوجد إهلاك جديد لهذا الشهر');
    else toast.success(`تم ترحيل إهلاك ${r.assets} أصل بقيمة ${money(r.total)} — قيد ${r.journal?.entryNumber}`);
    await ctx.reload();
  });
  return (
    <div className="stack">
      <p className="ops-note">القسط الثابت: (التكلفة − قيمة الخردة) ÷ العمر بالشهور، بداية من الشهر التالي للشراء حتى تصل القيمة الدفترية لقيمة الخردة.
        يُرحَّل قيد واحد للشهر (مدين 5400 إهلاك، دائن 1690 مجمع الإهلاك)، ولا يُحسب الشهر مرتين لنفس الأصل.</p>
      <div className="ops-filters">
        <label className="ops-date"><span>الشهر</span><input type="month" value={month} max={cairoMonth(0)} onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
        <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void go()}>حساب وترحيل الإهلاك</button>
      </div>
    </div>
  );
}

function tools(row: Row, reload: () => Promise<void>, ctx: Ctx) {
  const inService = row.status === 'in_service';
  const acquire = async () => {
    const v = await ask({ title: `قيد شراء ${String(row.number)}`, saveLabel: 'ترحيل القيد', message: `مدين 1600 الأصول الثابتة ${money(row.cost)}`,
      fields: [
        { name: 'creditAccount', label: 'الحساب الدائن', type: 'select', required: true, options: ctx.lookups.acquisitionAccounts },
        { name: 'entryDate', label: 'تاريخ القيد', type: 'date', value: String(row.acquiredOn || '') }
      ] });
    if (!v) return;
    try {
      const r = await apiOnce<{ journal: { entryNumber: string } }>(`${OPS}/fixed-assets/${row.id}/acquisition`, { creditAccount: v.creditAccount, entryDate: v.entryDate || undefined });
      toast.success(`تم ترحيل قيد الشراء ${r.journal.entryNumber}`); await reload();
    } catch (e) { toast.error((e as Error).message); }
  };
  const dispose = async () => {
    const v = await ask({ title: `استبعاد ${String(row.number)}`, saveLabel: 'استبعاد', message: `القيمة الدفترية ${money(row.bookValue)}`,
      fields: [
        { name: 'disposedOn', label: 'تاريخ الاستبعاد', type: 'date', required: true },
        { name: 'method', label: 'الطريقة', type: 'select', required: true, options: ctx.lookups.disposalMethods },
        { name: 'value', label: 'المتحصل', type: 'number', step: '0.01', min: 0, value: '0' },
        { name: 'cashAccount', label: 'حساب التحصيل', type: 'select', options: [['', '—'], ...ctx.lookups.cashAccounts] }
      ] });
    if (!v) return;
    try {
      await apiOnce(`${OPS}/fixed-assets/${row.id}/dispose`, { disposedOn: v.disposedOn, method: v.method, value: v.value || '0', cashAccount: v.cashAccount || undefined });
      toast.success('تم الاستبعاد'); await reload();
    } catch (e) { toast.error((e as Error).message); }
  };
  const history = async () => {
    const h = await api<{ custody: Array<{ at: string; to: string | null; department: string | null; note: string | null }>; depreciation: Array<{ month: string; amount: string; journal: string }> }>(`${OPS}/fixed-assets/${row.id}/history`);
    const lines = [
      ...h.custody.map((c) => `${String(c.at).slice(0, 10)} — نقل العهدة إلى ${c.to || c.department || '—'}${c.note ? ` (${c.note})` : ''}`),
      ...h.depreciation.map((d) => `${d.month} — إهلاك ${money(d.amount)} (${d.journal})`)
    ];
    await notice(`سجل ${String(row.number)}`, lines.length ? lines.join('\n') : 'لا توجد حركات');
  };
  return (
    <>
      {inService && ctx.access.ops.depreciation && !row.acquisitionJournalId && <button className="btn btn-sm" type="button" onClick={() => void acquire()}>قيد الشراء</button>}
      {inService && ctx.access.ops.dispose && <button className="btn btn-sm btn-danger" type="button" onClick={() => void dispose()}>استبعاد</button>}
      <button className="btn btn-sm" type="button" onClick={() => void history()}>السجل</button>
    </>
  );
}

export function Screen() {
  return (
    <OpsScreen title="الأصول الثابتة" subtitle="سجل الأصول وقيمتها، وعهدة كل موظف، والإهلاك الشهري، والاستبعاد والتكهين."
      tabs={[
        { id: 'assets', label: 'سجل الأصول', register: 'fixed-assets',
          columns: ['name', 'category', 'departmentId', 'custodianId', 'acquiredOn', 'cost', 'usefulLifeMonths'],
          extra: [
            { key: 'acc', label: 'مجمع الإهلاك', className: 'n', render: (r) => money(r.accumulated) },
            { key: 'book', label: 'القيمة الدفترية', className: 'n', render: (r) => money(r.bookValue) },
            { key: 'posted', label: 'قيد الشراء', render: (r) => (r.acquisitionJournalId ? 'مرحل' : <span className="text-warning">غير مرحل</span>) }
          ],
          rowTools: tools },
        { id: 'dep', label: 'الإهلاك الشهري', render: (ctx) => <Depreciation ctx={ctx} />, visible: (ctx) => !!ctx.access.ops.depreciation },
        { id: 'rep', label: 'المؤشرات', report: 'assets' }
      ]} />
  );
}
