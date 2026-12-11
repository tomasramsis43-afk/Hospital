import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, langToggle, session, themeToggle, type ApiError } from '../../lib/legacy';
import { KeyHints, NewPasswordFields, RevealButton, readNewPassword, useKeyHints } from '../../components/PasswordFields';

type Health = { tone: 'ok' | 'bad'; text: string } | null;
type SignedUser = { id: number; username: string; fullName: string; roles: string[]; mustChangePassword?: boolean };
type LoginResult = { token?: string; user: SignedUser; requires2fa?: boolean; challengeToken?: string; previousLoginAt?: string | null; backupCodesRemaining?: number };
type Step = 'password' | 'code' | 'change' | 'done';

const RECEPTION = ['super_admin', 'reception', 'reception_supervisor'];
const home = (u: SignedUser) => (u.roles.some((r) => RECEPTION.includes(r)) ? '../reception/' : '../home/');

function when(v?: string | null) {
  if (!v) return '';
  const d = new Date(v);
  const lang = document.documentElement.lang === 'en' ? 'en-GB' : 'ar-EG';
  return d.toLocaleString(lang, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
}

const Mark = () => (
  <span className="login-mark" aria-hidden="true">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
  </span>
);

export function Screen() {
  const themeBtn = useRef<HTMLButtonElement>(null);
  const langBtn = useRef<HTMLButtonElement>(null);
  const [step, setStep] = useState<Step>('password');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<Health>(null);
  const [shown, setShown] = useState(false);
  const [challenge, setChallenge] = useState<{ token: string; user: Pick<SignedUser, 'username' | 'fullName'> } | null>(null);
  const [signed, setSigned] = useState<LoginResult | null>(null);
  const hints = useKeyHints();

  useEffect(() => {
    langToggle(langBtn.current);
    themeToggle(themeBtn.current);
    fetch('/health').then((r) => r.json()).then((d: { database?: string }) => setHealth(d.database === 'mock'
      ? { tone: 'bad', text: 'تحذير: الخادم يعمل بدون قاعدة بيانات — لن تُحفظ الفواتير والمرضى. اضبط DATABASE_URL.' }
      : { tone: 'ok', text: 'الخادم متصل بقاعدة البيانات' }))
      .catch(() => setHealth({ tone: 'bad', text: 'تعذّر الاتصال بالخادم. تحقق من الشبكة أو تواصل مع قسم تقنية المعلومات.' }));
  }, []);

  useEffect(() => {
    // Stay when there is something to read first (few backup codes left).
    if (step !== 'done' || !signed || (signed.backupCodesRemaining != null && signed.backupCodesRemaining <= 3)) return;
    const t = setTimeout(() => { location.href = home(signed.user); }, 1400);
    return () => clearTimeout(t);
  }, [step, signed]);

  function signedIn(result: LoginResult) {
    session().save(result);
    setSigned(result);
    setMessage('');
    setBusy(false);
    setStep(result.user.mustChangePassword ? 'change' : 'done');
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try {
      await fn();
    } catch (err) {
      setMessage((err as ApiError).message);
      setBusy(false);
    }
  }

  const submitPassword = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    void run(async () => {
      sessionStorage.clear();
      const result = await api<LoginResult>('/auth/login', Object.fromEntries(new FormData(form)));
      if (result.requires2fa && result.challengeToken) {
        setChallenge({ token: result.challengeToken, user: result.user });
        setBusy(false);
        setStep('code');
        return;
      }
      signedIn(result);
    });
  };

  const submitCode = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code') || '').replace(/\s+/g, '');
    void run(async () => {
      try {
        signedIn(await api<LoginResult>('/auth/2fa/verify', { challengeToken: challenge?.token, code }));
      } catch (err) {
        // The challenge expires after a few minutes: start again from the password.
        if ((err as ApiError).status === 401 && /انتهت/.test((err as ApiError).message)) { setChallenge(null); setStep('password'); }
        throw err;
      }
    });
  };

  const submitChange = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    void run(async () => {
      const newPassword = readNewPassword(form, signed?.user.username);
      const currentPassword = String(new FormData(form).get('currentPassword') || '');
      const result = await api<{ token: string; user: SignedUser }>('/auth/password', { currentPassword, newPassword });
      signedIn({ ...result, previousLoginAt: signed?.previousLoginAt ?? null });
    });
  };

  const back = () => { setChallenge(null); setMessage(''); setStep('password'); };

  return (
    <div className="login-card">
      <aside className="login-side">
        <div className="login-brand">
          <Mark />
          <h1>المستشفى التخصصي</h1>
          <p>نظام إدارة المستشفى</p>
        </div>
        <ol className="login-steps" aria-label="خطوات الدخول">
          <li className={step === 'password' ? 'current' : 'done'}>اسم المستخدم وكلمة المرور</li>
          {(challenge || step === 'code') && <li className={step === 'code' ? 'current' : step === 'password' ? '' : 'done'}>رمز التحقق</li>}
          {(step === 'change' || signed?.user.mustChangePassword) && <li className={step === 'change' ? 'current' : step === 'done' ? 'done' : ''}>كلمة مرور جديدة</li>}
        </ol>
        <div className="login-side-foot">
          {health && <p className={`server-status ${health.tone}`} role="status"><span className="dot" aria-hidden="true" />{health.text}</p>}
          <div className="login-alt">
            <button className="btn" type="button" ref={langBtn} />
            <button className="btn" type="button" ref={themeBtn} />
          </div>
        </div>
      </aside>

      <section className="login-main" aria-live="polite">
        {step === 'password' && (
          <form onSubmit={submitPassword} noValidate={false}>
            <h2>تسجيل الدخول</h2>
            <p className="login-lead">ادخل بحسابك في النظام.</p>
            <div className="field"><label htmlFor="username">اسم المستخدم</label>
              <input id="username" name="username" autoComplete="username" required autoFocus dir="ltr" spellCheck={false} autoCapitalize="none" />
            </div>
            <div className="field"><label htmlFor="password">كلمة المرور</label>
              <div className="pw-wrap">
                <input id="password" name="password" type={shown ? 'text' : 'password'} autoComplete="current-password" required dir="ltr"
                  onKeyDown={hints.onKey} onKeyUp={hints.onKey} onChange={(e) => hints.onValue(e.target.value)} />
                <RevealButton shown={shown} onToggle={() => setShown((s) => !s)} controls="password" />
              </div>
              <KeyHints caps={hints.caps} arabic={hints.arabic} />
            </div>
            <button className="btn btn-primary login-submit" type="submit" disabled={busy}>{busy ? 'جارٍ الدخول…' : 'دخول'}</button>
            <p className="message error" role="alert">{message}</p>
            <p className="login-note">بعد 5 محاولات خاطئة يُقفل الحساب 15 دقيقة. نسيت كلمة المرور؟ اطلب من مدير النظام إعادة تعيينها.</p>
          </form>
        )}

        {step === 'code' && challenge && (
          <form onSubmit={submitCode}>
            <h2>رمز التحقق</h2>
            <p className="login-lead">افتح تطبيق المصادقة على هاتفك واكتب الرمز المكوّن من 6 أرقام لحساب <bdi dir="ltr">{challenge.user.username}</bdi></p>
            <div className="field"><label htmlFor="code">الرمز</label>
              <input id="code" name="code" className="code-input" inputMode="numeric" autoComplete="one-time-code" required autoFocus dir="ltr" maxLength={20} spellCheck={false} />
            </div>
            <button className="btn btn-primary login-submit" type="submit" disabled={busy}>{busy ? 'جارٍ التحقق…' : 'تحقق ودخول'}</button>
            <p className="message error" role="alert">{message}</p>
            <p className="login-note">لا يعمل الهاتف؟ اكتب أحد الرموز الاحتياطية التي حفظتها عند تفعيل التحقق بخطوتين.</p>
            <button className="btn btn-ghost login-back" type="button" onClick={back}>رجوع لكلمة المرور</button>
          </form>
        )}

        {step === 'change' && signed && (
          <form onSubmit={submitChange}>
            <h2>اختر كلمة مرور جديدة</h2>
            <p className="login-lead">كلمة المرور الحالية مؤقتة من مدير النظام. اختر كلمة مرور خاصة بك قبل المتابعة.</p>
            <div className="field"><label htmlFor="currentPassword">كلمة المرور المؤقتة</label>
              <input id="currentPassword" name="currentPassword" type="password" autoComplete="current-password" required dir="ltr" />
            </div>
            <NewPasswordFields username={signed.user.username} />
            <button className="btn btn-primary login-submit" type="submit" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ ومتابعة'}</button>
            <p className="message error" role="alert">{message}</p>
            <button className="btn btn-ghost login-back" type="button" onClick={() => session().logout()}>خروج</button>
          </form>
        )}

        {step === 'done' && signed && (
          <div className="login-done" role="status">
            <span className="login-done-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            </span>
            <h2>{signed.user.fullName}</h2>
            <p className="login-lead">
              {signed.previousLoginAt ? <>آخر دخول لك: <bdi>{when(signed.previousLoginAt)}</bdi></> : 'هذا أول دخول لك على النظام.'}
            </p>
            {signed.backupCodesRemaining != null && signed.backupCodesRemaining <= 3 && (
              <p className="login-warn">بقي لك {signed.backupCodesRemaining} من الرموز الاحتياطية. أنشئ رموزاً جديدة من صفحة حسابي.</p>
            )}
            <a className="btn btn-primary login-submit" href={home(signed.user)}>متابعة</a>
          </div>
        )}
      </section>
    </div>
  );
}
