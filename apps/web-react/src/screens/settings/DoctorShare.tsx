import { useEffect, useState, type FormEvent } from 'react';
import { api, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';

type Share = { allPercent: number | null; departments: Record<string, number>; excluded: string[] };

// Departments a doctor's percentage can apply to, in the order reception meets them
const DEPARTMENTS: Array<[string, string]> = [
  ['clinic', 'العيادات الخارجية (كشف واستشارة)'], ['emergency', 'الطوارئ'], ['procedure', 'الإجراءات الطبية'], ['dental', 'الأسنان'],
  ['inpatient', 'الإقامة الداخلية'], ['intermediate', 'العناية المتوسطة'], ['icu', 'العناية المركزة'], ['nursery', 'الحضانة'],
  ['dialysis', 'غسيل الكلى'], ['room', 'غرفة وسرير'], ['nursing', 'تمريض'], ['other', 'أخرى']
];

/**
 * The doctor's percentage on every service he provides, except lab, radiology and pharmacy:
 * one general percentage, and a different one for a department when it differs.
 */
export function DoctorShare() {
  const data = useLoad(() => api<Share>('/settings/doctor-share'));
  const { busy, run } = useAction();
  const [all, setAll] = useState('');
  const [deps, setDeps] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!data.data) return;
    void Promise.resolve().then(() => {
      setAll(data.data!.allPercent != null ? String(data.data!.allPercent) : '');
      setDeps(Object.fromEntries(Object.entries(data.data!.departments || {}).map(([k, v]) => [k, String(v)])));
    });
  }, [data.data]);

  const pct = (v: string) => (v.trim() === '' ? null : Number(v));
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void run(async () => {
      const values = [all, ...Object.values(deps)].map(pct).filter((n): n is number => n !== null);
      if (values.some((n) => !Number.isFinite(n) || n < 0 || n > 100)) throw new Error('النسبة رقم بين 0 و100');
      await api('/settings/doctor-share', { allPercent: pct(all), departments: Object.fromEntries(Object.entries(deps).map(([k, v]) => [k, pct(v)])) }, { method: 'PUT' });
      toast.success('تم حفظ نسبة الطبيب. تسري على الفواتير الجديدة.');
      await data.reload();
    });
  };
  const effective = (k: string) => (deps[k]?.trim() ? deps[k] : all.trim() ? all : '');

  return (
    <section className="panel doctor-share" aria-labelledby="dsh-title">
      <h2 id="dsh-title">نسبة الطبيب على الخدمات</h2>
      <p className="list-meta">
        نسبة الطبيب من كل خدمة يقدمها للمريض: الكشف والطوارئ والإجراءات وأي خدمة أخرى. تُحسب من قيمة الخدمة بعد الخصم وتكلفة المورد، وتظهر في كشف حساب الطبيب.
      </p>
      {data.error && <p className="message error" role="alert">{data.error.message}</p>}
      {!data.data && !data.error && <p className="muted">جارٍ التحميل…</p>}
      {data.data && (
        <form onSubmit={save}>
          <div className="field dsh-all">
            <label htmlFor="dsh-all">النسبة العامة لكل الخدمات %</label>
            <input id="dsh-all" type="number" min={0} max={100} step="0.5" inputMode="decimal" placeholder="بدون نسبة" value={all} onChange={(e) => setAll(e.target.value)} />
          </div>
          <h3>نسبة مختلفة لقسم معين (اختياري)</h3>
          <p className="list-meta">اترك القسم فارغًا ليأخذ النسبة العامة.</p>
          <div className="dsh-grid">
            {DEPARTMENTS.map(([k, label]) => (
              <div className="field" key={k}>
                <label htmlFor={`dsh-${k}`}>{label}</label>
                <input id={`dsh-${k}`} type="number" min={0} max={100} step="0.5" inputMode="decimal"
                  placeholder={all.trim() ? `${all}% (العامة)` : 'بدون'} value={deps[k] || ''} onChange={(e) => setDeps({ ...deps, [k]: e.target.value })} />
                <small className="list-meta">{effective(k) ? `يأخذ ${effective(k)}%` : 'بدون نسبة'}</small>
              </div>
            ))}
          </div>
          <p className="dsh-excluded">المعمل والأشعة والصيدلية: بدون نسبة للطبيب.</p>
          <p className="list-meta">
            الترتيب: النسبة اللي على سطر الفاتورة ← إعداد الطبيب للخدمة من «كشف حساب الطبيب» ← نسبته الافتراضية ← نصيب الطبيب المسجل على الخدمة ← نسبة القسم هنا ← النسبة العامة.
          </p>
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ النسبة</button></div>
        </form>
      )}
    </section>
  );
}
