import { langToggle } from '../../lib/legacy';
import { useEffect, useRef, useState } from 'react';

const FLAG_WORD: Record<string, string> = { low: 'منخفض', high: 'مرتفع', abnormal: 'غير طبيعي', critical: 'حرج' };
type Test = { name: string; value: string; unit?: string; referenceRange?: string; flag?: string };
type Result = { status: string; message?: string; patient: { name: string; mrn?: string }; verifiedAt: string; verifiedBy?: string; version: number; expiresAt: string; tests: Test[] };
type State = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'ok'; d: Result };

const fmt = (v: string, dateOnly = false) => (dateOnly ? new Date(v).toLocaleDateString('ar-EG-u-nu-latn') : new Date(v).toLocaleString('ar-EG-u-nu-latn'));

export function Screen() {
  const langBtn = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    langToggle(langBtn.current);
    const token = new URLSearchParams(location.search).get('t');
    const fail = (text: string) => setState({ kind: 'error', text });
    if (!token) { Promise.resolve().then(() => fail('رابط غير صالح')); return; }
    fetch('/api/lab/verify/' + encodeURIComponent(token), { headers: { Accept: 'application/json' }, referrerPolicy: 'no-referrer' })
      .then(async (res) => {
        const d = (await res.json()) as Result;
        if (!res.ok) return fail('الرابط غير صالح أو منتهي. اطلب رابطاً جديداً من المعمل.');
        if (d.status !== 'verified') return fail(d.message || 'النتيجة غير متاحة الآن');
        setState({ kind: 'ok', d });
      })
      .catch(() => fail('تعذر الاتصال بالخادم'));
  }, []);

  return (
    <div className="panel verify">
      <div className="verify-top"><button className="btn btn-ghost" type="button" ref={langBtn} /></div>
      <div role="status">
        {state.kind === 'loading' && <div className="muted">جارٍ التحقق…</div>}
        {state.kind === 'error' && <div className="err">{state.text}</div>}
        {state.kind === 'ok' && (() => {
          const d = state.d;
          return (
            <>
              <h1>نتيجة معمل معتمدة</h1>
              <span className="ok">معتمدة</span>
              <p>{`المريض: ${d.patient.name}${d.patient.mrn ? ' · ' + d.patient.mrn : ''}`}</p>
              <p className="muted">{`اعتمدها: ${d.verifiedBy || '—'} · ${fmt(d.verifiedAt)}${d.version > 1 ? ' · نسخة معدّلة ' + d.version : ''}`}</p>
              <div className="wide">
                <table>
                  <thead><tr><th>الفحص</th><th>النتيجة</th><th>الوحدة</th><th>المعدل</th></tr></thead>
                  <tbody>{d.tests.map((t, i) => (
                    <tr key={i}>
                      <td>{t.name}</td>
                      <td className={t.flag === 'critical' ? 'critical' : undefined}>{t.value + (FLAG_WORD[t.flag || ''] ? ` ${t.flag === 'high' ? '↑ ' : t.flag === 'low' ? '↓ ' : ''}${FLAG_WORD[t.flag || '']}` : '')}</td>
                      <td>{t.unit || '—'}</td>
                      <td>{t.referenceRange || '—'}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <p className="muted">{`الرابط صالح حتى ${fmt(d.expiresAt, true)}. هذه النتيجة لا تغني عن استشارة الطبيب.`}</p>
            </>
          );
        })()}
      </div>
    </div>
  );
}
