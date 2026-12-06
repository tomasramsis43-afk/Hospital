import { session } from '../lib/session';

// Migration order: simplest first, reception last because it is the largest screen.
const SCREENS = [
  { name: 'تسجيل الدخول', legacy: '/screens/login/', state: 'قيد الانتظار' },
  { name: 'إيصال الانتظار', legacy: '/screens/waiting-receipt/', state: 'قيد الانتظار' },
  { name: 'الخزنة', legacy: '/screens/cashier/', state: 'قيد الانتظار' },
  { name: 'الاستقبال', legacy: '/screens/reception/', state: 'قيد الانتظار' }
];

export function Home() {
  const user = session.user;
  return (
    <main className="shell">
      <h1>الواجهة الجديدة</h1>
      <p className="muted">
        {user?.fullName ? `${user.fullName}، ` : ''}الشاشات تنتقل واحدة واحدة. الشاشة القديمة تبقى شغالة حتى تتطابق الجديدة معها.
      </p>
      <section className="panel stack">
        {SCREENS.map((s) => (
          <div className="row" key={s.legacy} style={{ justifyContent: 'space-between' }}>
            <a href={s.legacy}>{s.name}</a>
            <span className="muted">{s.state}</span>
          </div>
        ))}
      </section>
      <a href="#/components">معرض المكونات</a>
    </main>
  );
}
