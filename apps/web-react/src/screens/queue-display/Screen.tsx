import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, lang, session, tx } from '../../lib/legacy';
import { useLive } from '../../lib/hooks';

type Visit = { id: number; specialty?: string; queueNumber?: number | null; calledAt?: string | null; queueStatus?: string; patientName?: string };

const STORE = 'queueDisplay.clinics';
const SOUND = 'queueDisplay.sound';
// Patient privacy on a public screen: first name and the first letter of the second.
const shortName = (full?: string) => {
  const parts = String(full || '').trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[1][0]}.` : parts[0] || '';
};
const clinicLabel = (s?: string) => (lang() === 'en' ? `${tx(s || '')} clinic` : `عيادة ${s || ''}`);
const clock = (v: Date | string) => new Intl.DateTimeFormat(lang() === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn', { hour: 'numeric', minute: '2-digit' }).format(new Date(v));

function chime() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    for (const [f, at] of [[880, 0], [660, 0.28]]) {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.0001, ctx.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.5);
      o.start(ctx.currentTime + at); o.stop(ctx.currentTime + at + 0.55);
    }
    setTimeout(() => void ctx.close(), 1500);
  } catch { /* no audio */ }
}
function speak(v: Visit) {
  if (!('speechSynthesis' in window)) return;
  const en = lang() === 'en';
  const text = en ? `Number ${v.queueNumber}, ${clinicLabel(v.specialty)}` : `رقم ${v.queueNumber}، ${clinicLabel(v.specialty)}`;
  const make = () => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = en ? 'en-GB' : 'ar-EG';
    const voice = speechSynthesis.getVoices().find((x) => x.lang.toLowerCase().startsWith(en ? 'en' : 'ar'));
    if (voice) u.voice = voice;
    u.rate = 0.9;
    return u;
  };
  setTimeout(() => { speechSynthesis.speak(make()); speechSynthesis.speak(make()); }, 900);
}

const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;

export function Screen() {
  const [clinics, setClinics] = useState<string[]>(() => (new URLSearchParams(location.search).get('clinics') || localStorage.getItem(STORE) || '').split(',').map((s) => s.trim()).filter(Boolean));
  const [visits, setVisits] = useState<Visit[] | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => new Date());
  const [gate, setGate] = useState(() => localStorage.getItem(SOUND) !== 'off');
  const [picker, setPicker] = useState(false);
  const [flash, setFlash] = useState(0);
  const soundOn = useRef(localStorage.getItem(SOUND) === 'on');
  const lastCall = useRef<string | null>(null);

  useEffect(() => { if (!session().token) location.href = '../login/?next=' + encodeURIComponent(location.pathname + location.search); }, []);

  const load = useCallback(async () => {
    try { setVisits(await api<Visit[]>('/visits/open?limit=200')); setError(''); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => {
    void Promise.resolve(window.i18n?.ready).catch(() => {}).then(load);
    const a = setInterval(() => void load(), 20000);
    const b = setInterval(() => setNow(new Date()), 15000);
    return () => { clearInterval(a); clearInterval(b); };
  }, [load]);
  useLive('queue', () => void load());

  const all = visits || [];
  const known = [...new Set(all.map((v) => v.specialty).filter((s): s is string => !!s))].sort();
  const mine = clinics.length ? all.filter((v) => v.specialty && clinics.includes(v.specialty)) : all;
  const called = mine.filter((v) => v.calledAt && v.queueNumber != null).sort((a, b) => +new Date(b.calledAt!) - +new Date(a.calledAt!));
  const current = called[0];
  const callKey = current ? `${current.id}:${current.calledAt}` : '';

  useEffect(() => {
    if (visits === null) return;
    if (callKey && lastCall.current !== null && callKey !== lastCall.current) {
      setFlash((n) => n + 1);
      if (soundOn.current && current) { chime(); speak(current); }
    }
    lastCall.current = callKey;
  }, [callKey, visits, current]);

  const waiting = new Map<string, number>();
  for (const v of mine) if (v.queueStatus === 'waiting' && v.specialty) waiting.set(v.specialty, (waiting.get(v.specialty) || 0) + 1);

  const chooseSound = (on: boolean) => {
    soundOn.current = on;
    localStorage.setItem(SOUND, on ? 'on' : 'off');
    setGate(false);
    if (on && 'speechSynthesis' in window) speechSynthesis.getVoices();
  };
  const savePicker = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const list = [...e.currentTarget.querySelectorAll<HTMLInputElement>('input:checked')].map((i) => i.value);
    if (list.length) localStorage.setItem(STORE, list.join(',')); else localStorage.removeItem(STORE);
    setClinics(list);
    setPicker(false);
  };

  return (
    <>
      <div className="board">
        <header className="top">
          <h1>{clinics.length === 1 ? clinicLabel(clinics[0]) : 'مواعيد الدخول للعيادات'}</h1>
          <div className="top-tools">
            <span className="status" title="اتصال مباشر" />
            <button className="btn btn-ghost" type="button" aria-label="اختيار العيادات" onClick={() => setPicker(true)}><Icon d="M4 6h16M7 12h10M10 18h4" /></button>
            <button className="btn btn-ghost" type="button" aria-label="ملء الشاشة" onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {})}><Icon d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></button>
            <span className="clock">{clock(now)}</span>
          </div>
        </header>
        <main className="main">
          <section className={`glass now${flash ? ' flash' : ''}`} key={flash} aria-live="assertive">
            <p className="label">الرقم الحالي</p>
            <div className="now-number">{current?.queueNumber ?? '—'}</div>
            <div>
              <div className="now-clinic">{error || (current ? clinicLabel(current.specialty) : '')}</div>
              <div className="now-name" translate="no"><bdi>{current ? shortName(current.patientName) : ''}</bdi></div>
            </div>
          </section>
          <div className="side">
            <section className="glass">
              <p className="label">تم النداء مؤخراً</p>
              <ul className="recent">{called.length > 1 ? called.slice(1, 6).map((v) => (
                <li key={v.id}><span className="n">{v.queueNumber}</span><span className="c">{clinicLabel(v.specialty)}</span><span className="t">{clock(v.calledAt!)}</span></li>
              )) : <li className="empty">لا يوجد</li>}</ul>
            </section>
            <section className="glass">
              <p className="label">في الانتظار</p>
              <ul className="clinics">{waiting.size ? [...waiting].sort((a, b) => b[1] - a[1]).map(([s, n]) => (
                <li key={s}><span className="c">{clinicLabel(s)}</span><span className="w">{n}</span></li>
              )) : <li className="empty">لا يوجد</li>}</ul>
            </section>
          </div>
        </main>
      </div>

      {gate && (
        <div className="sound-gate">
          <div className="glass">
            <p>اضغط لتفعيل النداء الصوتي على هذه الشاشة</p>
            <button className="btn btn-primary" type="button" onClick={() => chooseSound(true)}>تفعيل الصوت</button>
            <button className="btn" type="button" onClick={() => chooseSound(false)}>بدون صوت</button>
          </div>
        </div>
      )}

      {picker && (
        <form className="glass picker" onSubmit={savePicker}>
          <p className="label">العيادات المعروضة على هذه الشاشة</p>
          {known.length ? known.map((s) => (
            <label key={s}><input type="checkbox" value={s} defaultChecked={clinics.includes(s)} /> <span>{clinicLabel(s)}</span></label>
          )) : <p className="muted">لا توجد عيادات بها زيارات مفتوحة الآن</p>}
          <div className="actions">
            <button className="btn btn-primary" type="submit">حفظ</button>
            <button className="btn" type="button" onClick={() => { localStorage.removeItem(STORE); setClinics([]); setPicker(false); }}>كل العيادات</button>
            <button className="btn" type="button" onClick={() => setPicker(false)}>إغلاق</button>
          </div>
        </form>
      )}
    </>
  );
}
