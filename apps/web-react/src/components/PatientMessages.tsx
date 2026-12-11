import { useState } from 'react';
import { api, ask, fmt, toast } from '../lib/legacy';
import { useAction, useLoad } from '../lib/hooks';
import { Segmented } from './Segmented';

export type Message = {
  id: number; patientId: number; patientName?: string; mrn?: string; channel: string; to: string; kind: string; body: string; status: string;
  sendAfter: string; attempts: number; provider?: string; lastError?: string; sentAt?: string; createdAt: string; createdByName?: string;
};
type Status = { channel: string | null; provider: string; live: boolean; queued: number; failed: number; sentToday: number; reminderHoursBefore: number };

export const KIND: Record<string, string> = {
  appointment_booked: 'تأكيد حجز', appointment_rescheduled: 'تغيير موعد', appointment_cancelled: 'إلغاء موعد',
  appointment_reminder: 'تذكير بموعد', lab_ready: 'نتيجة تحاليل جاهزة', manual: 'رسالة من الموظف'
};
export const MSG_STATUS: Record<string, [string, string]> = {
  queued: ['منتظرة', 'info'], sent: ['أُرسلت', 'success'], failed: ['فشلت', 'danger'], cancelled: ['أُلغيت', '']
};
const CHANNEL: Record<string, string> = { sms: 'SMS', whatsapp: 'واتساب' };

/** When a queued message goes out: "now" for due ones, the time for reminders. */
function when(m: Message) {
  const f = fmt();
  if (m.status === 'sent' && m.sentAt) return f.dateTime(m.sentAt);
  if (m.status === 'queued' && new Date(m.sendAfter).getTime() > Date.now()) return `يُرسل ${f.dateTime(m.sendAfter)}`;
  return f.dateTime(m.createdAt);
}

async function compose(patientId: number) {
  const vals = await ask({ title: 'رسالة للمريض', saveLabel: 'إرسال', message: 'تصل الرسالة باسم المستشفى على الموبايل المسجّل في الملف.',
    fields: [{ name: 'body', label: 'نص الرسالة', type: 'textarea', required: true, maxLength: 600 }] });
  if (!vals) return false;
  await api('/messages', { patientId, body: vals.body });
  toast.success('تم إرسال الرسالة إلى قائمة الإرسال');
  return true;
}

/** The patient's messages in the patient file, with a button to write one. Hidden for staff who cannot see them. */
export function PatientMessagesCard({ patientId }: { patientId: number }) {
  const list = useLoad(() => api<Message[]>(`/messages?patientId=${patientId}&limit=20`).catch(() => null), String(patientId));
  const { busy, run } = useAction();
  if (!list.data) return null;
  return (
    <section className="panel msg-card">
      <div className="section-head"><h2>الرسائل</h2>
        <button className="btn btn-sm" type="button" disabled={busy} onClick={() => run(async () => { if (await compose(patientId)) await list.reload(); })}>إرسال رسالة</button>
      </div>
      {!list.data.length ? <span className="muted">لم تُرسل رسائل لهذا المريض</span> : (
        <ul className="msg-list">
          {list.data.slice(0, 6).map((m) => (
            <li key={m.id}>
              <div className="msg-head"><strong>{KIND[m.kind] || m.kind}</strong><span className={`flag ${MSG_STATUS[m.status]?.[1] || ''}`}>{MSG_STATUS[m.status]?.[0] || m.status}</span></div>
              <p className="msg-body" dir="auto">{m.body}</p>
              <div className="muted">{`${CHANNEL[m.channel] || m.channel} · ${when(m)}`}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Settings: the gateway state and every message, with resend and cancel. */
export function MessagesAdmin() {
  const [filter, setFilter] = useState<'' | 'queued' | 'sent' | 'failed'>('');
  const status = useLoad(() => api<Status>('/messages/status').catch(() => null));
  const list = useLoad(() => api<Message[]>(`/messages?limit=200${filter ? `&status=${filter}` : ''}`).catch(() => null), filter);
  const { busy, run } = useAction();
  const s = status.data;
  if (s === null || list.data === null) return null;
  const act = (m: Message, action: 'retry' | 'cancel') => run(async () => {
    await api(`/messages/${m.id}/${action}`, {});
    toast.success(action === 'retry' ? 'أُعيدت الرسالة إلى قائمة الإرسال' : 'تم إلغاء الرسالة');
    await Promise.all([list.reload(), status.reload()]);
  });
  return (
    <section className="panel msg-admin">
      <div className="panel-title"><span>رسائل المرضى</span>
        <button className="btn" type="button" onClick={() => void Promise.all([list.reload(), status.reload()])}>تحديث</button></div>
      {s && (
        <div className="msg-state">
          {!s.channel ? <span className="flag warning">الرسائل متوقفة: فعّل «الرسائل النصية SMS» أو «واتساب» من مفاتيح الميزات</span>
            : s.live ? <span className="flag success">{`متصل ببوابة الرسائل · ${CHANNEL[s.channel] || s.channel}`}</span>
              : <span className="flag info">وضع تجريبي: الرسائل تُسجَّل في الخادم ولا تُرسل. لربط بوابة SMS أو واتساب اضبط MESSAGING_PROVIDER=webhook وعنوان البوابة على الخادم</span>}
          <span className="muted">{`منتظرة ${s.queued} · فشلت ${s.failed} · أُرسلت اليوم ${s.sentToday}${s.reminderHoursBefore ? ` · التذكير قبل الموعد بـ ${s.reminderHoursBefore} ساعة` : ''}`}</span>
        </div>
      )}
      <Segmented label="حالة الرسائل" value={filter} onChange={setFilter} options={[['', 'الكل'], ['queued', 'منتظرة'], ['sent', 'أُرسلت'], ['failed', 'فشلت']]} />
      <div className="msg-scroll">
        <table>
          <thead><tr><th>المريض</th><th>النوع</th><th>الرسالة</th><th>الحالة</th><th>الوقت</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
          <tbody>
            {!list.data ? <tr><td colSpan={6} className="empty-cell">جارٍ التحميل…</td></tr>
              : !list.data.length ? <tr><td colSpan={6} className="empty-cell">لا رسائل</td></tr>
                : list.data.map((m) => (
                  <tr key={m.id}>
                    <td><a href={`../patient-file/?id=${m.patientId}`}><bdi>{m.patientName || ''}</bdi></a><div className="muted"><bdi>{m.to}</bdi></div></td>
                    <td>{KIND[m.kind] || m.kind}<div className="muted">{CHANNEL[m.channel] || m.channel}</div></td>
                    <td className="msg-text" dir="auto">{m.body}</td>
                    <td><span className={`flag ${MSG_STATUS[m.status]?.[1] || ''}`}>{MSG_STATUS[m.status]?.[0] || m.status}</span>
                      {m.lastError && <div className="muted" dir="ltr" title={m.lastError}>{m.lastError.slice(0, 60)}</div>}</td>
                    <td>{when(m)}</td>
                    <td className="row-actions">
                      {m.status === 'failed' && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => act(m, 'retry')}>إعادة الإرسال</button>}
                      {m.status === 'queued' && <button className="btn btn-sm btn-ghost" type="button" disabled={busy} onClick={() => act(m, 'cancel')}>إلغاء</button>}
                    </td>
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
