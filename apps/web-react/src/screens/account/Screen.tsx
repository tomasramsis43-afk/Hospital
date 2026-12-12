import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { api, confirmDialog, session, toast, type ApiError } from '../../lib/legacy';
import { useLoad } from '../../lib/hooks';
import { dateTime } from '../../lib/format';
import { deviceName, type SessionRow } from '../../lib/device';
import { NewPasswordFields, readNewPassword } from '../../components/PasswordFields';

type Me = { id: number; username: string; fullName: string; roles: string[]; twoFactorEnabled?: boolean; mustChangePassword?: boolean; mfaPending?: boolean };

type Setup = { secret: string; otpauthUrl: string };

function TwoFactorPanel({ enabled, onDone }: { enabled: boolean; onDone: () => void }) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!setup) return undefined;
    let live = true;
    QRCode.toDataURL(setup.otpauthUrl, { margin: 1, width: 220 }).then((url) => { if (live) setQr(url); }).catch(() => undefined);
    return () => { live = false; };
  }, [setup]);

  async function start() {
    setBusy(true); setError('');
    try { setSetup(await api<Setup>('/auth/2fa/setup', {})); } catch (err) { setError((err as ApiError).message); } finally { setBusy(false); }
  }

  async function confirm(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await api<{ backupCodes?: string[]; token?: string }>('/auth/2fa/enable', { code: code.trim() });
      if (r.token) session().save({ token: r.token, user: { ...session().user, twoFactorEnabled: true } });
      setCodes(r.backupCodes || []);
      setSetup(null); setCode('');
      toast.success('تم تفعيل التحقق بخطوتين');
    } catch (err) { setError((err as ApiError).message); } finally { setBusy(false); }
  }

  return (
    <section className="panel">
      <div className="panel-title"><span>التحقق بخطوتين</span>{enabled && !setup && !codes && <span className="badge">مفعّل</span>}</div>
      {codes ? (
        <>
          <p className="list-meta">احفظ أكواد الطوارئ دي في مكان آمن. كل كود يُستخدم مرة واحدة لو فقدت تليفونك، ولن تظهر مرة تانية.</p>
          <ul className="twofa-codes" dir="ltr">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
          <div className="form-actions"><button className="btn btn-primary" type="button" onClick={() => { setCodes(null); onDone(); }}>حفظتها</button></div>
        </>
      ) : enabled ? (
        <p className="list-meta">حسابك محمي بالتحقق بخطوتين عن طريق تطبيق المصادقة.</p>
      ) : !setup ? (
        <>
          <p className="list-meta">أضف طبقة حماية ثانية: كل دخول يطلب رمزاً من تطبيق مصادقة على تليفونك (Google Authenticator أو Microsoft Authenticator).</p>
          <p className="message error" role="alert">{error}</p>
          <div className="form-actions"><button className="btn btn-primary" type="button" disabled={busy} onClick={() => void start()}>{busy ? 'جارٍ التجهيز…' : 'تفعيل التحقق بخطوتين'}</button></div>
        </>
      ) : (
        <form className="account-form" onSubmit={(e) => void confirm(e)}>
          <p className="list-meta">1) امسح الرمز بتطبيق المصادقة. 2) اكتب الرمز المكوّن من 6 أرقام اللي بيظهر في التطبيق.</p>
          {qr && <img className="twofa-qr" src={qr} alt="رمز QR للتحقق بخطوتين" width={220} height={220} />}
          <p className="list-meta">لو مش قادر تمسح الرمز، اكتب المفتاح ده في التطبيق يدوياً:</p>
          <p className="twofa-secret" dir="ltr"><bdi>{setup.secret}</bdi></p>
          <div className="field"><label htmlFor="acc-2fa">الرمز المكوّن من 6 أرقام</label>
            <input id="acc-2fa" inputMode="numeric" autoComplete="one-time-code" maxLength={8} dir="ltr" required value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
          <p className="message error" role="alert">{error}</p>
          <div className="form-actions">
            <button className="btn btn-primary" type="submit" disabled={busy || !code.trim()}>{busy ? 'جارٍ التأكيد…' : 'تأكيد وتفعيل'}</button>
            <button className="btn" type="button" onClick={() => { setSetup(null); setError(''); }}>إلغاء</button>
          </div>
        </form>
      )}
    </section>
  );
}

export function Screen() {
  const me = useLoad(() => api<{ user: Me }>('/auth/me').then((r) => r.user));
  const sessions = useLoad(() => api<SessionRow[]>('/auth/sessions'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [formKey, setFormKey] = useState(0);
  const forced = !!me.data?.mustChangePassword;
  // The server requires two-factor for this account and it is not on yet: every other screen
  // sends the user here, so say so and put the 2FA panel first. A new password does not lift it.
  const needs2fa = !!me.data?.mfaPending;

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
      if (forced && !needs2fa) { location.href = '../home/'; return; }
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
  // Once 2FA was what held the user here, saving the backup codes takes them into the system.
  const twoFactor = <TwoFactorPanel enabled={!!me.data?.twoFactorEnabled}
    onDone={() => { if (needs2fa && !forced) location.href = '../home/'; else void me.reload(); }} />;

  return (
    <div className="account">
      <header className="page-header">
        <div>
          <h1>حسابي</h1>
          {me.data && <p className="list-meta"><bdi>{me.data.fullName}</bdi> · <bdi dir="ltr">{me.data.username}</bdi></p>}
        </div>
      </header>

      {forced && <p className="account-forced" role="alert">كلمة المرور الحالية مؤقتة من مدير النظام. اختر كلمة مرور جديدة لتتمكن من استخدام باقي الشاشات.</p>}

      {needs2fa && <p className="account-forced" role="alert">حسابك يحتاج تفعيل التحقق بخطوتين قبل استخدام النظام. فعّله من الخانة التالية بتطبيق مصادقة على تليفونك، وبعدها تدخل على باقي الشاشات مباشرة. تغيير كلمة المرور لا يغني عن هذه الخطوة.</p>}

      <div className="account-grid">
        {needs2fa && twoFactor}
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

        {!needs2fa && twoFactor}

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
