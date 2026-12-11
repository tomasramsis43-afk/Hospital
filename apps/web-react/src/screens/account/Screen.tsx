import { useState, type FormEvent } from 'react';
import { api, confirmDialog, session, toast, type ApiError } from '../../lib/legacy';
import { useLoad } from '../../lib/hooks';
import { dateTime } from '../../lib/format';
import { deviceName, type SessionRow } from '../../lib/device';
import { NewPasswordFields, readNewPassword } from '../../components/PasswordFields';

type Me = { id: number; username: string; fullName: string; roles: string[]; twoFactorEnabled?: boolean; mustChangePassword?: boolean };

export function Screen() {
  const me = useLoad(() => api<{ user: Me }>('/auth/me').then((r) => r.user));
  const sessions = useLoad(() => api<SessionRow[]>('/auth/sessions'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [formKey, setFormKey] = useState(0);
  const forced = !!me.data?.mustChangePassword;

  async function change(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    setError('');
    try {
      const newPassword = readNewPassword(form, me.data?.username);
      const currentPassword = String(new FormData(form).get('currentPassword') || '');
      const result = await api<{ token: string; user: Me }>('/auth/password', { currentPassword, newPassword });
      session().save({ token: result.token, user: { ...session().user, ...result.user } });
      toast.success('تم تغيير كلمة المرور، وخرجت أجهزتك الأخرى من النظام');
      setFormKey((k) => k + 1);
      if (forced) { location.href = '../home/'; return; }
      await Promise.all([me.reload(), sessions.reload()]);
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  async function endOthers() {
    if (!await confirmDialog('الخروج من الأجهزة الأخرى', 'ستُغلق كل جلساتك ما عدا هذا الجهاز. استخدمها لو نسيت حسابك مفتوحاً على جهاز آخر.', 'خروج من الأجهزة الأخرى')) return;
    try {
      const r = await api<{ ended: number }>('/auth/sessions/end-others', {});
      toast.success(r.ended ? `تم إغلاق ${r.ended} جلسة` : 'لا توجد جلسات أخرى');
      await sessions.reload();
    } catch (err) {
      toast.error((err as ApiError).message);
    }
  }

  const others = (sessions.data || []).filter((s) => !s.current).length;

  return (
    <div className="account">
      <header className="page-header">
        <div>
          <h1>حسابي</h1>
          {me.data && <p className="list-meta"><bdi>{me.data.fullName}</bdi> · <bdi dir="ltr">{me.data.username}</bdi></p>}
        </div>
      </header>

      {forced && <p className="account-forced" role="alert">كلمة المرور الحالية مؤقتة من مدير النظام. اختر كلمة مرور جديدة لتتمكن من استخدام باقي الشاشات.</p>}

      <div className="account-grid">
        <section className="panel">
          <div className="panel-title"><span>تغيير كلمة المرور</span></div>
          <p className="list-meta">بعد التغيير تخرج من كل الأجهزة الأخرى، ويبقى هذا الجهاز متصلاً.</p>
          <form key={formKey} className="account-form" onSubmit={(e) => void change(e)}>
            <div className="field"><label htmlFor="acc-current">{forced ? 'كلمة المرور المؤقتة' : 'كلمة المرور الحالية'}</label>
              <input id="acc-current" name="currentPassword" type="password" autoComplete="current-password" required dir="ltr" autoFocus={forced} />
            </div>
            <NewPasswordFields username={me.data?.username} />
            <p className="message error" role="alert">{error}</p>
            <div className="form-actions"><button className="btn btn-primary" type="submit" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ كلمة المرور'}</button></div>
          </form>
        </section>

        {!forced && (
          <section className="panel">
            <div className="panel-title">
              <span>أجهزتك المتصلة</span>
              <button className="btn" type="button" disabled={!others} onClick={() => void endOthers()}>خروج من الأجهزة الأخرى</button>
            </div>
            <p className="list-meta">كل جهاز أو متصفح دخلت منه ولم تخرج. لو رأيت جهازاً لا تعرفه، اخرج منه وغيّر كلمة المرور.</p>
            {sessions.error ? <p className="message error">{sessions.error.message}</p>
              : !sessions.data ? <p className="muted">جارٍ التحميل…</p>
                : !sessions.data.length ? <p className="muted">لا جلسات مفتوحة</p> : (
                  <ul className="device-list">
                    {sessions.data.map((s) => (
                      <li key={s.id} className={s.current ? 'current' : ''}>
                        <span className="device-icon" aria-hidden="true">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>
                        </span>
                        <div className="device-meta">
                          <strong><bdi dir="ltr">{deviceName(s.userAgent)}</bdi>{s.current && <span className="badge">هذا الجهاز</span>}</strong>
                          <span className="list-meta">بدأت <bdi>{dateTime(s.createdAt)}</bdi> · آخر نشاط <bdi>{dateTime(s.lastSeenAt)}</bdi>{s.ip ? <> · <bdi dir="ltr">{s.ip}</bdi></> : null}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
          </section>
        )}
      </div>
    </div>
  );
}
