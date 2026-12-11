/**
 * The indicators of each administrative area (GET /api/admin-ops/reports/:area), as KPI tiles and
 * small tables, with a period picker. Used on each area's screen and on the indicators screen.
 */
import { useRef, useState, type ReactNode } from 'react';
import { api, exportFromContainer } from '../lib/legacy';
import { useLoad } from '../lib/hooks';
import { money, num } from '../lib/format';
import { ExportButtons } from '../components/ExportButtons';

/* eslint-disable @typescript-eslint/no-explicit-any -- report payloads are plain JSON read field by field */
type R = any;

const cairo = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + offset * 86400000));
const pct = (v: unknown) => (v == null ? '—' : `${num(v, 1)}%`);
const dash = (v: unknown, f: (x: unknown) => string = (x) => num(x)) => (v == null ? '—' : f(v));
const mins = (v: unknown) => {
  if (v == null) return '—';
  const m = Number(v);
  return m >= 120 ? `${num(m / 60, 1)} س` : `${num(m)} د`;
};

export const LABELS: Record<string, Record<string, string>> = {
  woCategory: { electrical: 'كهرباء', plumbing: 'سباكة', hvac: 'تكييف وتهوية', carpentry: 'نجارة', civil: 'أعمال مدنية', elevator: 'مصاعد',
    medical_equipment: 'أجهزة طبية', medical_gas: 'غازات طبية', it: 'حاسب وشبكات', other: 'أخرى' },
  priority: { urgent: 'عاجل', high: 'عالي', normal: 'عادي', low: 'منخفض' },
  woStatus: { open: 'مفتوح', assigned: 'مُسند لفني', in_progress: 'جاري التنفيذ', on_hold: 'معلق' },
  complaintCategory: { waiting: 'الانتظار', staff_behavior: 'تعامل الموظفين', medical: 'الرعاية الطبية', nursing: 'التمريض', cleanliness: 'النظافة',
    food: 'الطعام', billing: 'الحسابات والفواتير', facility: 'المبنى والمرافق', appointments: 'المواعيد', security: 'الأمن', other: 'أخرى' },
  purpose: { patient_visit: 'زيارة مريض', companion: 'مرافق', business: 'عمل', delivery: 'توريد أو توصيل', contractor: 'مقاول أو صيانة', interview: 'مقابلة', other: 'أخرى' },
  secType: { theft: 'سرقة', violence: 'اعتداء أو عنف', trespass: 'دخول غير مصرح', fire_alarm: 'إنذار حريق', lost_found: 'مفقودات', parking: 'مخالفة انتظار',
    vandalism: 'تخريب', suspicious: 'اشتباه', other: 'أخرى' },
  service: { cleaning: 'نظافة', security: 'أمن', catering: 'تغذية', laundry: 'مغسلة', maintenance: 'صيانة عامة', elevators: 'مصاعد', medical_gas: 'غازات طبية',
    pest_control: 'مكافحة حشرات', waste: 'نقل نفايات', it: 'حاسب وشبكات', transport: 'نقل', other: 'أخرى' },
  meal: { breakfast: 'إفطار', lunch: 'غداء', dinner: 'عشاء', snack: 'وجبة خفيفة' },
  diet: { regular: 'عادي', diabetic: 'سكري', low_salt: 'قليل الملح', soft: 'لين', liquid: 'سوائل', renal: 'مرضى الكلى', other: 'أخرى' },
  linen: { sheet: 'ملاية', pillow_case: 'كيس مخدة', blanket: 'بطانية', gown: 'جاون مريض', towel: 'فوطة', scrubs: 'ملابس عمليات', drape: 'مفرش عمليات', curtain: 'ستارة', other: 'أخرى' },
  waste: { general: 'عادية', infectious: 'معدية', sharps: 'أدوات حادة', pharmaceutical: 'دوائية', chemical: 'كيميائية', pathological: 'باثولوجية', radioactive: 'مشعة', recyclable: 'قابلة للتدوير' },
  tripPurpose: { patient_transfer: 'نقل مريض', emergency: 'طوارئ', staff: 'نقل موظفين', supplies: 'مشتريات وتوريد', official: 'مأمورية', other: 'أخرى' },
  vehicleType: { ambulance: 'إسعاف', car: 'سيارة ركوب', van: 'ميكروباص', bus: 'أتوبيس', truck: 'نقل' },
  vehicleStatus: { available: 'متاحة', on_trip: 'في رحلة', maintenance: 'في الصيانة', out_of_service: 'خارج الخدمة' },
  utility: { electricity: 'كهرباء', water: 'مياه', gas: 'غاز طبيعي', telecom: 'اتصالات وإنترنت', diesel: 'سولار المولدات', medical_gas: 'غازات طبية' },
  assetCategory: { building: 'مبانٍ وإنشاءات', medical_equipment: 'أجهزة طبية', furniture: 'أثاث ومفروشات', it: 'أجهزة حاسب', vehicle: 'سيارات',
    electromechanical: 'معدات كهروميكانيكية', other: 'أخرى' },
  itemCategory: { supply: 'مستلزمات', consumable: 'مستهلكات', drug: 'أدوية' },
  trType: { memo: 'مذكرة', request: 'طلب', approval: 'موافقة', hr: 'شؤون عاملين', finance: 'مالية', purchase: 'مشتريات', legal: 'قانونية', other: 'أخرى' },
  renewal: { none: 'لم يبدأ', in_progress: 'جاري التجديد' }
};
const L = (group: string, v: unknown) => LABELS[group]?.[String(v)] || String(v ?? '—');

export function Kpis({ items, label = 'المؤشرات' }: { items: Array<[string, ReactNode, string?]>; label?: string }) {
  return (
    <section className="ops-kpis" aria-label={label}>
      {items.map(([l, v, tone]) => <div key={l} className={`ops-kpi${tone ? ' ' + tone : ''}`}><span>{l}</span><b>{v}</b></div>)}
    </section>
  );
}

type Col = [string, (r: R) => ReactNode, string?];
export function Table({ title, rows, cols, empty = 'لا توجد بيانات' }: { title: string; rows: R[]; cols: Col[]; empty?: string }) {
  return (
    <section className="ops-report-block">
      <h3>{title}</h3>
      {rows?.length ? (
        <div className="table-wrap"><table className="plain-table">
          <thead><tr>{cols.map(([l, , c]) => <th key={l} className={c}>{l}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}>{cols.map(([l, f, c]) => <td key={l} className={c}>{f(r)}</td>)}</tr>)}</tbody>
        </table></div>
      ) : <p className="muted">{empty}</p>}
    </section>
  );
}

const N = 'n';
const days = (v: unknown) => (v == null ? '—' : Number(v) < 0 ? `منتهي منذ ${num(-Number(v))} يوم` : `${num(v)} يوم`);

const VIEWS: Record<string, { title: string; period: boolean; render(d: R): ReactNode }> = {
  maintenance: {
    title: 'مؤشرات الصيانة', period: true,
    render: (d) => (<>
      <Kpis items={[
        ['بلاغات الأعطال', num(d.workOrders.reported)], ['تم إصلاحها', num(d.workOrders.completed)],
        ['مفتوحة الآن', num(d.workOrders.open_now), d.workOrders.urgent_open ? 'warn' : ''], ['عاجلة مفتوحة', num(d.workOrders.urgent_open), d.workOrders.urgent_open ? 'bad' : ''],
        ['متوسط زمن الاستجابة', mins(d.workOrders.avg_response_min)], ['متوسط زمن الإصلاح', mins(d.workOrders.avg_repair_min)],
        ['تكلفة الإصلاحات', money(d.workOrders.cost)],
        ['الالتزام بالصيانة الوقائية', pct(d.pm.compliancePct), d.pm.compliancePct != null && d.pm.compliancePct < 90 ? 'warn' : ''],
        ['صيانة وقائية متأخرة', num(d.pm.overdueNow), d.pm.overdueNow ? 'bad' : ''], ['مستحقة خلال 7 أيام', num(d.pm.dueNext7)]
      ]} />
      <div className="ops-cols">
        <Table title="الأعطال حسب النوع" rows={d.byCategory} cols={[['النوع', (r) => L('woCategory', r.category)], ['العدد', (r) => num(r.count), N], ['متوسط الإصلاح', (r) => mins(r.avg_repair_min), N]]} />
        <Table title="الصيانة الوقائية في الفترة" rows={[d.pm]} cols={[['المستحق', (r) => num(r.due), N], ['نُفذ', (r) => num(r.done), N], ['في موعده', (r) => num(r.onTime), N], ['لم يُنفذ', (r) => num(r.missed), N]]} />
      </div>
      <Table title="أوامر الشغل المفتوحة" rows={d.open} empty="لا توجد أعطال مفتوحة"
        cols={[['الرقم', (r) => <bdi>{r.number}</bdi>], ['العطل', (r) => r.title], ['المكان', (r) => r.location || '—'], ['الأولوية', (r) => L('priority', r.priority)], ['الحالة', (r) => L('woStatus', r.status)]]} />
    </>)
  },
  complaints: {
    title: 'مؤشرات الشكاوى', period: true,
    render: (d) => (<>
      <Kpis items={[
        ['الشكاوى', num(d.complaints)], ['المقترحات', num(d.suggestions)], ['الشكر', num(d.praise)], ['تم حلها', num(d.resolved)],
        ['متوسط زمن الحل', d.avg_resolution_hours == null ? '—' : `${num(d.avg_resolution_hours, 1)} س`],
        ['حُلت خلال 72 ساعة', pct(d.slaPct), d.slaPct != null && d.slaPct < 80 ? 'warn' : ''],
        ['مفتوحة الآن', num(d.openNow)], ['متأخرة أكثر من 72 ساعة', num(d.overdueNow), d.overdueNow ? 'bad' : ''],
        ['متوسط الرضا (من 5)', dash(d.avg_satisfaction, (x) => num(x, 1))]
      ]} />
      <div className="ops-cols">
        <Table title="الشكاوى حسب التصنيف" rows={d.byCategory} cols={[['التصنيف', (r) => L('complaintCategory', r.category)], ['العدد', (r) => num(r.count), N]]} />
        <Table title="الشكاوى حسب القسم" rows={d.byDepartment} cols={[['القسم', (r) => r.department], ['العدد', (r) => num(r.count), N]]} />
      </div>
    </>)
  },
  security: {
    title: 'مؤشرات الأمن', period: true,
    render: (d) => (<>
      <Kpis items={[
        ['الزوار في الفترة', num(d.visitors.visitors)], ['داخل المستشفى الآن', num(d.visitors.inside_now)],
        ['داخل منذ أكثر من 12 ساعة', num(d.visitors.inside_over_12h), d.visitors.inside_over_12h ? 'warn' : ''],
        ['البلاغات الأمنية', num(d.incidents.incidents)], ['بلاغات كبيرة', num(d.incidents.major), d.incidents.major ? 'bad' : ''], ['مفتوحة الآن', num(d.incidents.open_now)]
      ]} />
      <div className="ops-cols">
        <Table title="الزوار حسب الغرض" rows={d.byPurpose} cols={[['الغرض', (r) => L('purpose', r.purpose)], ['العدد', (r) => num(r.count), N]]} />
        <Table title="البلاغات حسب النوع" rows={d.byType} cols={[['النوع', (r) => L('secType', r.type)], ['العدد', (r) => num(r.count), N]]} />
      </div>
    </>)
  },
  compliance: {
    title: 'التراخيص والعقود والتفتيش', period: false,
    render: (d) => (<>
      <Kpis items={[
        ['تراخيص منتهية', num(d.expiredLicenses), d.expiredLicenses ? 'bad' : ''], ['تراخيص تحتاج تجديد', num(d.licenses.length), d.licenses.length ? 'warn' : ''],
        ['عقود تقترب نهايتها', num(d.contracts.length), d.contracts.length ? 'warn' : ''],
        ['ملاحظات تفتيش مفتوحة', num(d.findings.open)], ['ملاحظات متأخرة', num(d.findings.overdue), d.findings.overdue ? 'bad' : ''], ['ملاحظات جسيمة مفتوحة', num(d.findings.major_open)]
      ]} />
      <Table title="تراخيص منتهية أو تقترب من الانتهاء" rows={d.licenses} empty="كل التراخيص سارية"
        cols={[['الترخيص', (r) => r.name], ['الجهة', (r) => r.authority], ['الانتهاء', (r) => r.expiry_date], ['المتبقي', (r) => days(r.days_left)], ['التجديد', (r) => L('renewal', r.renewal_status)]]} />
      <Table title="عقود تقترب نهايتها" rows={d.contracts} empty="لا توجد عقود تقترب نهايتها"
        cols={[['الشركة', (r) => r.vendor], ['الخدمة', (r) => L('service', r.service)], ['النهاية', (r) => r.end_date], ['المتبقي', (r) => days(r.days_left)], ['تجديد تلقائي', (r) => (r.auto_renew ? 'نعم' : 'لا')]]} />
      <Table title="تقييم شركات الخدمات (آخر 6 شهور)" rows={d.evaluations} empty="لا توجد تقييمات"
        cols={[['الشركة', (r) => r.vendor], ['الخدمة', (r) => L('service', r.service)], ['متوسط الدرجة', (r) => num(r.avg_score), N], ['المخالفات', (r) => num(r.breaches), N], ['الغرامات', (r) => money(r.penalties), N]]} />
    </>)
  },
  hotel: {
    title: 'مؤشرات الخدمات الفندقية', period: true,
    render: (d) => (<>
      <Kpis items={[
        ['الوجبات', num(d.meals.meals)], ['وجبات المرضى', num(d.meals.patient_meals)], ['تكلفة الوجبات', money(d.meals.cost)],
        ['نسبة الهدر', pct(d.meals.wastePct), d.meals.wastePct > 10 ? 'warn' : ''],
        ['قطع للمغسلة', num(d.laundry.sent)], ['تالف', num(d.laundry.damaged)], ['مفقود', num(d.laundry.lost), d.laundry.lost ? 'warn' : ''],
        ['نسبة الفقد', pct(d.laundry.lossPct)], ['دفعات لم تعد', num(d.laundry.pending_batches)],
        ['الالتزام بجدول النظافة', pct(d.cleaning.compliancePct), d.cleaning.compliancePct != null && d.cleaning.compliancePct < 90 ? 'warn' : ''],
        ['تقييم النظافة (من 5)', dash(d.cleaning.avg_score, (x) => num(x, 1))],
        ['آخر مكافحة حشرات', d.pest.last_visit || '—'], ['الزيارة القادمة', d.pest.next_visit || '—']
      ]} />
      <div className="ops-cols">
        <Table title="الوجبات حسب النوع" rows={d.meals.byMeal} cols={[['الوجبة', (r) => L('meal', r.meal)], ['العدد', (r) => num(r.count), N], ['التكلفة', (r) => money(r.cost), N]]} />
        <Table title="النفايات حسب النوع" rows={d.waste} cols={[['النوع', (r) => L('waste', r.waste_type)], ['الوزن (كجم)', (r) => num(r.kg, 1), N], ['التكلفة', (r) => money(r.cost), N]]} />
      </div>
      <Table title="مخزون المفروشات (آخر جرد)" rows={d.laundry.linen} empty="لا يوجد جرد"
        cols={[['الصنف', (r) => L('linen', r.item)], ['القسم', (r) => r.department || '—'], ['الكمية', (r) => num(r.quantity), N], ['الحد المطلوب', (r) => num(r.par_level), N],
          ['الحالة', (r) => (r.quantity < r.par_level ? <span className="text-danger">أقل من المطلوب</span> : 'كافٍ')], ['تاريخ الجرد', (r) => r.counted_on]]} />
    </>)
  },
  fleet: {
    title: 'مؤشرات الحركة والإسعاف', period: true,
    render: (d) => (<>
      <Kpis items={[
        ['الرحلات', num(d.trips.trips)], ['رحلات المرضى', num(d.trips.patient_trips)], ['الكيلومترات', num(d.trips.km)], ['في الطريق الآن', num(d.trips.on_road)],
        ['الوقود (لتر)', num(d.fuel.liters, 1)], ['تكلفة الوقود', money(d.fuel.amount)], ['تكلفة الصيانة', money(d.maintenance.cost)],
        ['مخالفات غير مسددة', num(d.violations.unpaid), d.violations.unpaid ? 'warn' : ''], ['قيمتها', money(d.violations.unpaid_amount)]
      ]} />
      <Table title="حسب المركبة" rows={d.byVehicle} empty="لا توجد مركبات"
        cols={[['المركبة', (r) => <bdi>{r.plate}</bdi>], ['النوع', (r) => L('vehicleType', r.type)], ['الحالة', (r) => L('vehicleStatus', r.status)], ['الرحلات', (r) => num(r.trips), N],
          ['كم', (r) => num(r.km), N], ['لتر', (r) => num(r.liters, 1), N], ['كم/لتر', (r) => dash(r.kmPerLiter, (x) => num(x, 1)), N], ['تكلفة التشغيل', (r) => money(r.running_cost), N]]} />
      <div className="ops-cols">
        <Table title="الرحلات حسب الغرض" rows={d.byPurpose} cols={[['الغرض', (r) => L('tripPurpose', r.purpose)], ['العدد', (r) => num(r.count), N]]} />
        <Table title="رخص وتأمين تنتهي خلال 30 يوماً" rows={d.documents} empty="لا يوجد"
          cols={[['المركبة', (r) => <bdi>{r.plate}</bdi>], ['الرخصة', (r) => r.license_expiry || '—'], ['التأمين', (r) => r.insurance_expiry || '—'], ['المتبقي', (r) => days(r.days_left)]]} />
      </div>
    </>)
  },
  utilities: {
    title: 'استهلاك المرافق', period: false,
    render: (d) => (<>
      <Table title="آخر شهر مقارنة بالشهر السابق ونفس الشهر من العام الماضي" rows={d.summary} empty="لا توجد قراءات"
        cols={[['المرفق', (r) => L('utility', r.utility)], ['الشهر', (r) => r.month], ['الاستهلاك', (r) => num(r.consumption, 1), N], ['القيمة', (r) => money(r.amount), N],
          ['عن الشهر السابق', (r) => <Change v={r.vsPrevPct} />, N], ['عن العام الماضي', (r) => <Change v={r.vsLastYearPct} />, N]]} />
      {d.summary.map((s: R) => (
        <Table key={s.utility} title={`${L('utility', s.utility)} — آخر 12 شهراً`} rows={s.series}
          cols={[['الشهر', (r) => r.month], ['الاستهلاك', (r) => num(r.consumption, 1), N], ['القيمة', (r) => money(r.amount), N]]} />
      ))}
      <Table title="فواتير غير مسددة" rows={d.unpaid} empty="كل الفواتير مسددة"
        cols={[['المرفق', (r) => L('utility', r.utility)], ['العداد', (r) => r.meter || '—'], ['الشهر', (r) => r.month], ['القيمة', (r) => money(r.amount), N], ['آخر موعد', (r) => r.due_date || '—'], ['المتبقي', (r) => days(r.days_left)]]} />
    </>)
  },
  assets: {
    title: 'الأصول الثابتة', period: false,
    render: (d) => (<>
      <Kpis items={[
        ['أصول في الخدمة', num(d.count)], ['التكلفة', money(d.cost)], ['مجمع الإهلاك', money(d.accumulated)], ['القيمة الدفترية', money(d.bookValue)],
        ['آخر شهر إهلاك', d.lastDepreciation || '—'], ['بدون قيد شراء', num(d.unposted.n), d.unposted.n ? 'warn' : ''],
        ['بدون صاحب عهدة', num(d.without_custodian), d.without_custodian ? 'warn' : ''], ['مستبعدة', num(d.disposed)]
      ]} />
      <div className="ops-cols">
        <Table title="حسب الفئة" rows={d.byCategory} cols={[['الفئة', (r) => L('assetCategory', r.category)], ['العدد', (r) => num(r.count), N], ['التكلفة', (r) => money(r.cost), N], ['القيمة الدفترية', (r) => money(r.bookValue), N]]} />
        <Table title="العهد حسب الموظف" rows={d.custody} empty="لا توجد عهد مسجلة" cols={[['الموظف', (r) => r.custodian], ['الأصول', (r) => num(r.assets), N], ['التكلفة', (r) => money(r.cost), N]]} />
      </div>
    </>)
  },
  purchasing: {
    title: 'المشتريات الإدارية والعهد', period: true,
    render: (d) => (<>
      <Kpis items={[
        ['طلبات الشراء', num(d.turnaround.requests)], ['تحولت لأمر شراء', num(d.turnaround.ordered)], ['تم استلامها', num(d.turnaround.received)],
        ['من الطلب لأمر الشراء', d.turnaround.avg_days_to_order == null ? '—' : `${num(d.turnaround.avg_days_to_order, 1)} يوم`],
        ['من أمر الشراء للاستلام', d.turnaround.avg_days_to_receive == null ? '—' : `${num(d.turnaround.avg_days_to_receive, 1)} يوم`],
        ['الدورة كاملة', d.turnaround.avg_days_total == null ? '—' : `${num(d.turnaround.avg_days_total, 1)} يوم`],
        ['طلبات معلقة أكثر من 14 يوماً', num(d.openAging.d15_plus), d.openAging.d15_plus ? 'bad' : '']
      ]} />
      <div className="ops-cols">
        <Table title="أعمار الطلبات المعلقة" rows={[d.openAging]} cols={[['حتى 3 أيام', (r) => num(r.d0_3), N], ['4–7', (r) => num(r.d4_7), N], ['8–14', (r) => num(r.d8_14), N], ['أكثر من 14', (r) => num(r.d15_plus), N]]} />
        <Table title="زمن الطلبات حسب القسم" rows={d.byDepartment} cols={[['القسم', (r) => r.department], ['الطلبات', (r) => num(r.requests), N], ['أيام حتى أمر الشراء', (r) => dash(r.avg_days_to_order, (x) => num(x, 1)), N]]} />
      </div>
      <div className="ops-cols">
        <Table title="استهلاك الأقسام من المخازن" rows={d.consumption} empty="لا يوجد صرف للأقسام في الفترة" cols={[['القسم', (r) => r.department], ['مرات الصرف', (r) => num(r.issues), N], ['القيمة', (r) => money(r.value), N]]} />
        <Table title="الاستهلاك حسب نوع الصنف" rows={d.consumptionByCategory} cols={[['النوع', (r) => L('itemCategory', r.category)], ['القيمة', (r) => money(r.value), N]]} />
      </div>
      <Table title="العهد النثرية المفتوحة" rows={d.pettyCash} empty="لا توجد عهد مفتوحة"
        cols={[['العهدة', (r) => r.name], ['الأمين', (r) => r.custodian], ['السقف', (r) => money(r.limit_amount), N], ['الرصيد النقدي', (r) => money(r.cash_on_hand), N],
          ['مصروفات تنتظر التسوية', (r) => money(r.pending), N], ['أقدم مصروف معلق', (r) => r.oldest_pending || '—']]} />
    </>)
  },
  transactions: {
    title: 'مؤشرات المعاملات بين الأقسام', period: true,
    render: (d) => (<>
      <Kpis items={[
        ['معاملات جديدة', num(d.opened)], ['منجزة', num(d.completed)], ['متوسط زمن الإنجاز', d.avg_hours == null ? '—' : `${num(d.avg_hours, 1)} س`],
        ['جارية الآن', num(d.open_now)], ['متأخرة عن موعدها', num(d.overdue_now), d.overdue_now ? 'bad' : '']
      ]} />
      <div className="ops-cols">
        <Table title="أين تنتظر المعاملات الآن" rows={d.holding} empty="لا توجد معاملات جارية"
          cols={[['القسم', (r) => r.department], ['معاملات', (r) => num(r.open), N], ['متوسط الانتظار', (r) => dash(r.avg_wait_hours, (x) => `${num(x, 1)} س`), N]]} />
        <Table title="حسب النوع" rows={d.byType} cols={[['النوع', (r) => L('trType', r.type)], ['العدد', (r) => num(r.count), N], ['متوسط الإنجاز', (r) => dash(r.avg_hours, (x) => `${num(x, 1)} س`), N]]} />
      </div>
    </>)
  },
  admissions: {
    title: 'سرعة الدخول والخروج', period: true,
    render: (d) => (<>
      <Kpis items={[
        ['حالات الدخول', num(d.admissions.admissions)], ['من الطوارئ', num(d.admissions.from_er)], ['من الطوارئ إلى السرير', mins(d.admissions.avg_er_to_bed_min)],
        ['حالات الخروج', num(d.discharges.discharges)], ['متوسط مدة الإقامة', d.discharges.avg_stay_days == null ? '—' : `${num(d.discharges.avg_stay_days, 1)} يوم`],
        ['من طلب الفاتورة للخروج', mins(d.discharges.avg_bill_to_exit_min)], ['خروج قبل الظهر', pct(d.discharges.beforeNoonPct)]
      ]} />
      <Table title="الخروج حسب الجناح" rows={d.byWard} cols={[['الجناح', (r) => r.ward || '—'], ['الخروج', (r) => num(r.discharges), N], ['متوسط الإقامة (يوم)', (r) => dash(r.avg_stay_days, (x) => num(x, 1)), N]]} />
    </>)
  }
};

function Change({ v }: { v: number | null }) {
  if (v == null) return <>—</>;
  return <span className={v > 10 ? 'text-danger' : v < 0 ? 'text-success' : ''}><bdi>{`${v > 0 ? '+' : ''}${num(v, 1)}%`}</bdi></span>;
}

/** One area's indicators with its own period picker and PDF / Excel export. */
/** A report with no activity: every count is zero or empty and every list is empty (metadata such as dates is ignored). */
function quiet(v: unknown): boolean {
  if (v == null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return v === 0;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).every(quiet);
  return true;
}

export function AreaReport({ area, compact = false }: { area: keyof typeof VIEWS | string; compact?: boolean }) {
  const view = VIEWS[area];
  const [from, setFrom] = useState(cairo(-29));
  const [to, setTo] = useState(cairo());
  const ref = useRef<HTMLDivElement>(null);
  const [showAll, setShowAll] = useState(false);
  const key = view?.period ? `${area}|${from}|${to}` : String(area);
  const { data, error, loading, reload } = useLoad(() => api<R>(`/admin-ops/reports/${area}${view?.period ? `?from=${from}&to=${to}` : ''}`), key);
  if (!view) return null;
  const empty = !!data && !showAll && quiet(data);
  return (
    <section className={`ops-report${compact ? ' compact' : ''}`} aria-label={view.title}>
      <div className="ops-filters">
        {compact && <h2 className="ops-report-title">{view.title}</h2>}
        {view.period && (
          <>
            <label className="ops-date"><span>من</span><input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
            <label className="ops-date"><span>إلى</span><input type="date" value={to} min={from} max={cairo()} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
          </>
        )}
        <span className="ops-spacer" />
        <button className="btn" type="button" onClick={() => void reload()} disabled={loading}>تحديث</button>
        {data && !empty && <ExportButtons title={view.title} subtitle={view.period ? `${from} — ${to}` : ''} source={() => exportFromContainer(ref.current)} />}
      </div>
      {error && <p className="message error" role="alert">{error.status === 403 ? 'ليس لديك صلاحية لهذا التقرير.' : error.message}</p>}
      {empty ? (
        <div className="ops-empty">
          <span className="ops-empty-mark" aria-hidden="true" />
          <div>
            <strong>{view.period ? 'لا نشاط مسجّل في هذه الفترة' : 'لا بيانات مسجّلة بعد'}</strong>
            <p className="muted">{view.period ? 'تظهر المؤشرات هنا بمجرد تسجيل حركة في هذا القسم. جرّب فترة أطول أو اعرض المؤشرات كاملة.' : 'تظهر المؤشرات هنا بمجرد تسجيل بيانات في هذا القسم.'}</p>
          </div>
          <button className="btn btn-sm btn-ghost" type="button" onClick={() => setShowAll(true)}>عرض المؤشرات</button>
        </div>
      ) : <div ref={ref}>{data ? view.render(data) : loading && <p className="muted">جاري التحميل…</p>}</div>}
    </section>
  );
}

export const AREA_TITLES = Object.fromEntries(Object.entries(VIEWS).map(([k, v]) => [k, v.title]));
