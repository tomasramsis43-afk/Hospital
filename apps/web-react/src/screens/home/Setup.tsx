import { api, hasRole } from '../../lib/legacy';
import { useLoad } from '../../lib/hooks';

type Step = { key: string; title: string; hint: string; href: string; action: string; done: boolean };
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const count = (x: unknown): number => (Array.isArray(x) ? x.length : Array.isArray((x as Any)?.items) ? (x as Any).items.length : 0);
const safe = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

async function loadSteps(): Promise<Step[]> {
  const [profile, specialties, doctors, schedules, services, users, beds, modules] = await Promise.all([
    safe(api<Any>('/settings/hospital-profile')),
    safe(api<unknown>('/specialties')),
    safe(api<unknown>('/hr/doctors')),
    safe(api<unknown>('/clinic-schedules')),
    safe(api<unknown>('/services?category=clinic')),
    safe(api<unknown>('/users')),
    safe(api<unknown>('/beds')),
    safe(api<{ disabledScreens: string[] }>('/modules'))
  ]);
  // Steps for departments the hospital has not contracted for are left out.
  const off = new Set(modules?.disabledScreens || []);
  const open = (href: string) => !off.has(href.replace(/^\.\.\/|\/$/g, ''));
  const name = profile?.nameAr || profile?.name_ar || profile?.name || '';
  const steps: Step[] = [
    { key: 'profile', title: 'بيانات المستشفى والشعار', hint: 'تظهر في رأس الفواتير والإيصالات والتقارير', href: '../settings/', action: 'الإعدادات', done: Boolean(String(name).trim()) },
    { key: 'specialties', title: 'التخصصات الطبية', hint: 'تقرأها الاستقبال والجداول والموارد البشرية', href: '../settings/', action: 'إضافة تخصص', done: count(specialties) > 0 },
    { key: 'prices', title: 'أسعار الكشف والخدمات', hint: 'سعر الكشف والاستشارة لكل تخصص', href: '../services/', action: 'الخدمات والأسعار', done: count(services) > 0 },
    { key: 'doctors', title: 'الأطباء', hint: 'كل طبيب بتخصصه، من شاشة الموارد البشرية', href: '../hr/', action: 'إضافة طبيب', done: count(doctors) > 0 },
    { key: 'schedules', title: 'جداول العيادات', hint: 'أيام ومواعيد كل طبيب، وعليها يعتمد الحجز', href: '../clinic-schedules/', action: 'الجدول الأسبوعي', done: count(schedules) > 0 },
    { key: 'users', title: 'حسابات الموظفين', hint: 'استقبال وخزنة وتمريض؛ كل شخص بحسابه', href: '../hr/', action: 'الموظفون', done: count(users) > 1 },
    { key: 'beds', title: 'الأسرّة والأقسام الداخلية', hint: 'غرف وأسرّة للتنويم والعناية', href: '../ward/', action: 'خريطة الأسرّة', done: count(beds) > 0 }
  ];
  return steps.filter((s) => open(s.href));
}

/** First-run checklist for administrators: what is still missing before the hospital can work. Hidden once complete. */
export function Setup() {
  const allowed = hasRole('super_admin', 'it_admin', 'general_manager');
  const { data } = useLoad(() => (allowed ? loadSteps() : Promise.resolve([] as Step[])));
  if (!allowed || !data) return null;
  const left = data.filter((s) => !s.done);
  if (!left.length) return null;
  const done = data.length - left.length;
  return (
    <section className="panel wide setup" aria-labelledby="setupTitle">
      <div className="section-head">
        <h2 id="setupTitle">تجهيز النظام للعمل</h2>
        <span className="setup-count">{`${done} من ${data.length}`}</span>
      </div>
      <div className="setup-track" role="progressbar" aria-valuemin={0} aria-valuemax={data.length} aria-valuenow={done} aria-label="خطوات الإعداد المكتملة">
        <div className="setup-fill" style={{ inlineSize: `${(done / data.length) * 100}%` }} />
      </div>
      <ol className="setup-steps">
        {data.map((s) => (
          <li key={s.key} className={s.done ? 'done' : ''}>
            <span className="setup-mark" aria-hidden="true">
              {s.done
                ? <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                : null}
            </span>
            <div className="setup-text">
              <div className="setup-title">{s.title}{s.done && <span className="sr-only"> (مكتمل)</span>}</div>
              <div className="setup-hint">{s.hint}</div>
            </div>
            {!s.done && <a className="btn" href={s.href}>{s.action}</a>}
          </li>
        ))}
      </ol>
    </section>
  );
}
