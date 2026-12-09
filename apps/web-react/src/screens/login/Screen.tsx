import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, langToggle, session, themeToggle } from '../../lib/legacy';

type Health = { tone: 'ok' | 'bad'; text: string } | null;
const RECEPTION = ['super_admin', 'reception', 'reception_supervisor'];

export function Screen() {
  const themeBtn = useRef<HTMLButtonElement>(null);
  const langBtn = useRef<HTMLButtonElement>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<Health>(null);

  useEffect(() => {
    langToggle(langBtn.current);
    themeToggle(themeBtn.current);
    fetch('/health').then((r) => r.json()).then((d: { database?: string }) => setHealth(d.database === 'mock'
      ? { tone: 'bad', text: 'تحذير: الخادم يعمل بدون قاعدة بيانات — لن تُحفظ الفواتير والمرضى. اضبط DATABASE_URL.' }
      : { tone: 'ok', text: 'الخادم متصل بقاعدة البيانات' }))
      .catch(() => setHealth({ tone: 'bad', text: 'تعذّر الاتصال بالخادم. تحقق من الشبكة أو تواصل مع قسم تقنية المعلومات.' }));
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      sessionStorage.clear();
      const result = await api<{ token: string; user: { roles: string[] } }>('/auth/login', Object.fromEntries(new FormData(e.currentTarget)));
      session().save(result);
      location.href = result.user.roles.some((r) => RECEPTION.includes(r)) ? '../reception/' : '../home/';
    } catch (err) {
      setMessage((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="panel" onSubmit={(e) => void submit(e)}>
      <div className="login-brand">
        <span className="login-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
        </span>
        <h1>المستشفى التخصصي</h1>
        <p>سجّل الدخول لمتابعة عمليات المستشفى</p>
      </div>
      <div className="field"><label htmlFor="username">اسم المستخدم</label><input id="username" name="username" autoComplete="username" required autoFocus /></div>
      <div className="field"><label htmlFor="password">كلمة المرور</label><input id="password" name="password" type="password" autoComplete="current-password" required /></div>
      <div className="actions">
        <button className="btn btn-primary" type="submit" disabled={busy}>دخول</button>
        <div className="login-alt">
          <button className="btn" type="button" ref={themeBtn} />
          <button className="btn" type="button" ref={langBtn} />
        </div>
      </div>
      <p className="message error" role="alert">{message}</p>
      {health && <p className={`list-meta server-status ${health.tone}`} role="status">{health.text}</p>}
    </form>
  );
}
