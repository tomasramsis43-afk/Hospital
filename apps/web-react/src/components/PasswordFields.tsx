import { useId, useState } from 'react';
import './password.css';

/** The same rules the server checks (sessions.service.js passwordProblems). */
export function passwordRules(p: string, username?: string | null) {
  return [
    { ok: p.length >= 12, text: '12 حرفاً على الأقل' },
    { ok: /[A-Za-z؀-ۿ]/.test(p) && /\d/.test(p), text: 'حروف وأرقام معاً' },
    { ok: !!p && !(username && p.toLowerCase().includes(username.toLowerCase())), text: 'لا تحتوي على اسم المستخدم' }
  ];
}

/** 0 to 4: length and variety of characters. */
export function passwordScore(p: string): number {
  if (!p) return 0;
  let score = 0;
  if (p.length >= 12) score++;
  if (p.length >= 16) score++;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(p)).length;
  if (kinds >= 2) score++;
  if (kinds >= 3) score++;
  if (/^(.)\1+$/.test(p) || p.length < 8) score = Math.min(score, 1);
  return Math.min(score, 4);
}

const LEVELS = ['', 'ضعيفة', 'مقبولة', 'جيدة', 'قوية'];

const Check = ({ ok }: { ok: boolean }) => (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ok ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <circle cx="12" cy="12" r="4" />}
  </svg>
);

/** Eye button that shows or hides the password in the input it controls. */
export function RevealButton({ shown, onToggle, controls }: { shown: boolean; onToggle(): void; controls: string }) {
  return (
    <button type="button" className="pw-reveal" aria-controls={controls} aria-pressed={shown}
      aria-label={shown ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'} title={shown ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'} onClick={onToggle}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
        {shown && <path d="M4 4l16 16" />}
      </svg>
    </button>
  );
}

/** Caps Lock on, or Arabic letters typed where a password is usually Latin. */
export function useKeyHints() {
  const [caps, setCaps] = useState(false);
  const [arabic, setArabic] = useState(false);
  return {
    caps, arabic,
    onKey: (e: React.KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.('CapsLock') ?? false),
    onValue: (v: string) => setArabic(/[؀-ۿ]/.test(v))
  };
}

export function KeyHints({ caps, arabic }: { caps: boolean; arabic: boolean }) {
  if (!caps && !arabic) return null;
  return (
    <p className="pw-hint" role="status">
      {caps && <span>زر Caps Lock مفعّل</span>}
      {arabic && <span>لوحة المفاتيح على العربية</span>}
    </p>
  );
}

/** New password plus confirmation, with strength and the rules. Field names: newPassword, confirmPassword. */
export function NewPasswordFields({ username, autoFocus }: { username?: string | null; autoFocus?: boolean }) {
  const id = useId();
  const [value, setValue] = useState('');
  const [confirm, setConfirm] = useState('');
  const [shown, setShown] = useState(false);
  const hints = useKeyHints();
  const score = passwordScore(value);
  const rules = passwordRules(value, username);
  const mismatch = confirm.length > 0 && confirm !== value;
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}-new`}>كلمة المرور الجديدة</label>
        <div className="pw-wrap">
          <input id={`${id}-new`} name="newPassword" type={shown ? 'text' : 'password'} autoComplete="new-password" required
            autoFocus={autoFocus} value={value} dir="ltr" aria-describedby={`${id}-rules`}
            onChange={(e) => { setValue(e.target.value); hints.onValue(e.target.value); }} onKeyUp={hints.onKey} onKeyDown={hints.onKey} />
          <RevealButton shown={shown} onToggle={() => setShown((s) => !s)} controls={`${id}-new`} />
        </div>
        <KeyHints caps={hints.caps} arabic={hints.arabic} />
        <div className="pw-meter" data-score={score} aria-hidden="true"><span /><span /><span /><span /></div>
        <p className="pw-level" aria-live="polite">{value ? `القوة: ${LEVELS[score] || LEVELS[1]}` : ' '}</p>
        <ul className="pw-rules" id={`${id}-rules`}>
          {rules.map((r) => <li key={r.text} className={r.ok ? 'ok' : ''}><Check ok={r.ok} /><span>{r.text}</span></li>)}
        </ul>
      </div>
      <div className="field">
        <label htmlFor={`${id}-confirm`}>تأكيد كلمة المرور</label>
        <input id={`${id}-confirm`} name="confirmPassword" type={shown ? 'text' : 'password'} autoComplete="new-password" required dir="ltr"
          value={confirm} aria-invalid={mismatch} onChange={(e) => setConfirm(e.target.value)} />
        {mismatch && <p className="field-error" role="alert">غير مطابقة لكلمة المرور الجديدة</p>}
      </div>
    </>
  );
}

/** Reads the two fields from a form and checks them before sending. Throws a readable message. */
export function readNewPassword(form: HTMLFormElement, username?: string | null): string {
  const f = new FormData(form);
  const next = String(f.get('newPassword') || '');
  if (next !== String(f.get('confirmPassword') || '')) throw new Error('غير مطابقة لكلمة المرور الجديدة');
  const broken = passwordRules(next, username).find((r) => !r.ok);
  if (broken) throw new Error(`كلمة المرور: ${broken.text}`);
  return next;
}
