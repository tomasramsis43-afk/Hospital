import { useEffect, useRef, useState, type FormEvent } from 'react';
import { lang, langToggle, tx } from '../../lib/legacy';

type Module = { code: string; nameAr: string; nameEn: string; screens: string[]; enabled: boolean; updatedAt: string | null };

const KEY = 'ownerToken';

/** The owner page talks to /api/owner/* with its own token; it never uses the hospital session. */
async function ownerApi<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = sessionStorage.getItem(KEY);
  const res = await fetch(`/api${path}`, {
    method: init.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body)
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/owner/login') sessionStorage.removeItem(KEY);
  if (!res.ok) throw Object.assign(new Error(tx(data.error?.message || 'تعذر الاتصال بالخادم')), { status: res.status });
  return data as T;
}

function Login({ onIn }: { onIn(): void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setError('');
    try {
      const r = await ownerApi<{ token: string }>('/owner/login', { method: 'POST', body: { username: String(f.get('username')), password: String(f.get('password')) } });
      sessionStorage.setItem(KEY, r.token);
      onIn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} aria-labelledby="ow-title">
      <p className="list-meta">دخول مالك النظام فقط. حسابات المستشفى، ومنها مدير النظام، لا تفتح هذه الصفحة.</p>
      {error && <p className="message error" role="alert">{error}</p>}
      <div className="field"><label htmlFor="ow-user">اسم المستخدم</label><input id="ow-user" name="username" required autoComplete="username" autoFocus dir="ltr" /></div>
      <div className="field"><label htmlFor="ow-pass">كلمة المرور</label><input id="ow-pass" name="password" type="password" required autoComplete="current-password" /></div>
      <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>دخول</button></div>
    </form>
  );
}

function Modules({ onOut }: { onOut(): void }) {
  const [list, setList] = useState<Module[] | null>(null);
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const r = await ownerApi<Module[]>('/owner/modules');
      setList(r);
      setDraft(Object.fromEntries(r.map((m) => [m.code, m.enabled])));
    } catch (err) {
      if ((err as { status?: number }).status === 401) onOut();
      else setStatus({ ok: false, text: (err as Error).message });
    }
  };
  // Started from a microtask so the effect itself sets no state, as in useLoad (lib/hooks.ts).
  useEffect(() => { void Promise.resolve().then(load); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const changed = !!list && list.some((m) => draft[m.code] !== m.enabled);
  const save = async () => {
    setBusy(true); setStatus(null);
    try {
      const r = await ownerApi<Module[]>('/owner/modules', { method: 'PUT', body: { enabled: draft } });
      setList(r);
      setDraft(Object.fromEntries(r.map((m) => [m.code, m.enabled])));
      setStatus({ ok: true, text: tx('تم الحفظ. يظهر التغيير للمستشفى خلال 15 ثانية، وعند فتح أي شاشة.') });
    } catch (err) {
      if ((err as { status?: number }).status === 401) onOut();
      else setStatus({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const on = list ? Object.values(draft).filter(Boolean).length : 0;

  if (!list) return status ? <p className="message error" role="alert">{status.text}</p> : <p className="muted">جارٍ التحميل…</p>;
  return (
    <>
      <p className="list-meta">الأقسام المفعّلة تظهر للمستشفى وتعمل. القسم الموقوف يختفي من قوائم كل المستخدمين، ويرفض الخادم طلباته. الاستقبال وملف المريض والخزنة والإعدادات متاحة دائماً.</p>
      <ul className="owner-modules">
        {list.map((m) => (
          <li key={m.code}>
            <label htmlFor={`om-${m.code}`}>
              <span className="owner-name">{lang() === 'en' ? <strong>{m.nameEn}</strong> : <><strong>{m.nameAr}</strong><bdi className="list-meta">{m.nameEn}</bdi></>}</span>
              <input id={`om-${m.code}`} type="checkbox" role="switch" className="owner-switch" checked={!!draft[m.code]}
                onChange={(e) => setDraft((d) => ({ ...d, [m.code]: e.target.checked }))} />
            </label>
          </li>
        ))}
      </ul>
      <div className="owner-foot">
        <span className="list-meta num">{`${on} من ${list.length} قسم مفعّل`}</span>
        <div className="actions">
          <button className="btn" type="button" disabled={busy || !changed} onClick={() => setDraft(Object.fromEntries(list.map((m) => [m.code, m.enabled])))}>تراجع</button>
          <button className="btn btn-primary" type="button" disabled={busy || !changed} onClick={() => void save()}>حفظ</button>
        </div>
      </div>
      <p role="status" className={status ? (status.ok ? 'owner-ok' : 'owner-err') : undefined}>{status?.text}</p>
    </>
  );
}

/** System owner (vendor): which departments this hospital has contracted for. */
export function Screen() {
  const langBtn = useRef<HTMLButtonElement>(null);
  const [signedIn, setSignedIn] = useState(() => !!sessionStorage.getItem(KEY));
  useEffect(() => { langToggle(langBtn.current); }, []);
  const out = () => { sessionStorage.removeItem(KEY); setSignedIn(false); };
  return (
    <div className="panel owner">
      <div className="owner-head">
        <h1 id="ow-title">أقسام المستشفى المتعاقد عليها</h1>
        <div className="actions">
          {signedIn && <button className="btn btn-ghost" type="button" onClick={out}>خروج</button>}
          <button className="btn btn-ghost" type="button" ref={langBtn} />
        </div>
      </div>
      {signedIn ? <Modules onOut={out} /> : <Login onIn={() => setSignedIn(true)} />}
    </div>
  );
}
