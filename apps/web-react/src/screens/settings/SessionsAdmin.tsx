import { useEffect, useMemo, useState } from 'react';
import { api, confirmDialog, toast, type ApiError } from '../../lib/legacy';
import { useLoad } from '../../lib/hooks';
import { dateTime } from '../../lib/format';
import { deviceName, type SessionRow } from '../../lib/device';

/** Who is signed in now, from which device, and a button to end any session at once. */
export function SessionsAdmin() {
  const list = useLoad(() => api<SessionRow[]>('/sessions'));
  const [busy, setBusy] = useState('');

  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') void list.reload(); }, 60000);
    return () => clearInterval(t);
  }, [list]);

  const perUser = useMemo(() => {
    const m = new Map<number, number>();
    (list.data || []).forEach((s) => m.set(s.userId, (m.get(s.userId) || 0) + 1));
    return m;
  }, [list.data]);

  const rows = list.data || [];

  async function run(key: string, title: string, message: string, label: string, path: string, done: string) {
    if (!await confirmDialog(title, message, label)) return;
    setBusy(key);
    try {
      await api(path, {});
      toast.success(done);
      await list.reload();
    } catch (err) {
      toast.error((err as ApiError).message);
    } finally {
      setBusy('');
    }
  }

  const endOne = (s: SessionRow) => run(s.id, 'إنهاء الجلسة',
    `سيخرج ${s.fullName} من ${deviceName(s.userAgent)} فوراً، ويحتاج لتسجيل الدخول مرة أخرى.`, 'إنهاء الجلسة',
    `/sessions/${s.id}/end`, 'تم إنهاء الجلسة');
  const endAll = (s: SessionRow) => run(`u${s.userId}`, 'إنهاء كل جلسات المستخدم',
    `سيخرج ${s.fullName} من كل الأجهزة (${perUser.get(s.userId)} جلسة).`, 'إنهاء الكل',
    `/users/${s.userId}/sessions/end`, 'تم إنهاء جلسات المستخدم');

  return (
    <section className="panel">
      <div className="panel-title">
        <span>الجلسات المفتوحة{list.data ? <span className="badge">{list.data.length}</span> : null}</span>
        <button className="btn" type="button" onClick={() => void list.reload()}>تحديث</button>
      </div>
      <p className="list-meta">كل من سجّل الدخول ولم يخرج. إنهاء الجلسة يخرجه من ذلك الجهاز فوراً؛ استخدمه لجهاز مشترك تُرك مفتوحاً أو لدخول غير معروف.</p>
      {list.error ? <p className="message error" role="alert">{list.error.message}</p>
        : !list.data ? <p className="muted">جارٍ التحميل…</p> : (
          <div className="users-scroll">
            <table>
              <thead><tr><th>المستخدم</th><th>الجهاز</th><th>الدخول</th><th>آخر نشاط</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
              <tbody>
                {!rows.length && <tr><td colSpan={5} className="center">لا جلسات مفتوحة</td></tr>}
                {rows.map((s) => (
                  <tr key={s.id}>
                    <td>{s.fullName}<div className="list-meta"><bdi dir="ltr">{s.username}</bdi></div></td>
                    <td><bdi dir="ltr">{deviceName(s.userAgent)}</bdi>{s.mfa && <span className="badge">تحقق بخطوتين</span>}
                      {s.ip && <div className="list-meta"><bdi dir="ltr">{s.ip}</bdi></div>}</td>
                    <td className="n"><bdi>{dateTime(s.createdAt)}</bdi></td>
                    <td className="n"><bdi>{dateTime(s.lastSeenAt)}</bdi></td>
                    <td className="row-actions">
                      {s.current ? <span className="badge">جلستك</span> : (
                        <button className="btn btn-sm" type="button" disabled={!!busy} onClick={() => void endOne(s)}>إنهاء</button>
                      )}
                      {(perUser.get(s.userId) || 0) > 1 && !s.current && (
                        <button className="btn btn-sm" type="button" disabled={!!busy} onClick={() => void endAll(s)}>إنهاء كل جلساته</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </section>
  );
}
