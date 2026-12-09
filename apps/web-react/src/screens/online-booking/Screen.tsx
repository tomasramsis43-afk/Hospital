import { langToggle } from '../../lib/legacy';
import { useEffect, useRef, useState, type FormEvent } from 'react';

const SPECIALTIES = ['عام', 'باطنة', 'أطفال', 'نساء وتوليد', 'عظام', 'قلب'];

export function Screen() {
  const langBtn = useRef<HTMLButtonElement>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    langToggle(langBtn.current);
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const val = (k: string) => String(f.get(k) || '').trim();
    setMsg(null);
    setBusy(true);
    try {
      const body: Record<string, string | undefined> = { fullName: val('fullName'), phone: val('phone'), specialty: val('specialty'), nationalId: val('nationalId') || undefined, notes: val('notes') || undefined };
      if (val('preferredAt')) body.preferredAt = new Date(val('preferredAt')).toISOString();
      const res = await fetch('/api/appointments/online', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error?.message || 'فشل الإرسال');
      setMsg({ ok: true, text: `تم إرسال الطلب رقم ${data.id} بنجاح. سيتم التواصل معك.` });
      form.reset();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel booking">
      <div className="booking-head">
        <h1>طلب حجز موعد</h1>
        <button className="btn btn-ghost" type="button" ref={langBtn} />
      </div>
      <p className="list-meta">سيتم مراجعة الطلب من الاستقبال وتأكيده</p>
      <p role="status" className={msg ? (msg.ok ? 'booking-ok' : 'booking-err') : undefined}>{msg?.text}</p>
      <form onSubmit={(e) => void submit(e)}>
        <div className="field"><label htmlFor="fullName">الاسم الكامل *</label><input id="fullName" name="fullName" required maxLength={200} autoComplete="name" /></div>
        <div className="field"><label htmlFor="phone">الهاتف *</label><input id="phone" name="phone" required maxLength={30} type="tel" autoComplete="tel" /></div>
        <div className="field"><label htmlFor="nationalId">الرقم القومي</label><input id="nationalId" name="nationalId" maxLength={30} inputMode="numeric" /></div>
        <div className="field"><label htmlFor="specialty">التخصص *</label>
          <select id="specialty" name="specialty" required>{SPECIALTIES.map((s) => <option key={s} value={s}>{s}</option>)}</select>
        </div>
        <div className="field"><label htmlFor="preferredAt">الوقت المفضل</label><input id="preferredAt" name="preferredAt" type="datetime-local" /></div>
        <div className="field"><label htmlFor="notes">ملاحظات</label><textarea id="notes" name="notes" rows={2} /></div>
        <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>إرسال الطلب</button></div>
      </form>
    </div>
  );
}
