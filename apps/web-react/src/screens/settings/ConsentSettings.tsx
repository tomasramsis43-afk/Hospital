import { useEffect, useState } from 'react';
import { api, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { Segmented } from '../../components/Segmented';

type Mode = 'electronic' | 'paper';

/**
 * Settings → how informed consent is signed. Electronic (the default): the patient or guardian signs on
 * the screen and the form cannot be saved without it. Paper: the form is saved unsigned, printed with
 * places for the signature, the fingerprint and the witness, and the signed paper is attached later.
 */
export function ConsentSettings() {
  const data = useLoad(() => api<{ signatureMode: Mode }>('/settings/consent'));
  const { busy, run } = useAction();
  const [mode, setMode] = useState<Mode>('electronic');
  useEffect(() => { if (data.data) setMode(data.data.signatureMode); }, [data.data]); // eslint-disable-line react-hooks/set-state-in-effect
  const save = () => void run(async () => {
    await api('/settings/consent', { signatureMode: mode }, { method: 'PUT' });
    toast.success(mode === 'paper' ? 'تم الحفظ: إقرارات الموافقة تُوقَّع على الورق' : 'تم الحفظ: إقرارات الموافقة تُوقَّع على الشاشة');
    await data.reload();
  });
  return (
    <section className="panel" aria-labelledby="cns-title">
      <h2 id="cns-title">توقيع إقرار الموافقة</h2>
      <p className="list-meta">طريقة توقيع المريض أو ولي الأمر على إقرار الموافقة المستنيرة في العيادات.</p>
      {data.error && <p className="message error" role="alert">{data.error.message}</p>}
      {!data.data && !data.error && <p className="muted">جارٍ التحميل…</p>}
      {data.data && <>
        <Segmented label="طريقة التوقيع" value={mode} onChange={setMode} options={[['electronic', 'توقيع إلكتروني'], ['paper', 'توقيع ورقي']]} />
        <p className="list-meta">
          {mode === 'paper'
            ? 'يُحفظ الإقرار بدون توقيع على الشاشة، ويُطبع فيه خانات لتوقيع المريض أو ولي الأمر والبصمة والشاهد. يبقى «بانتظار التوقيع الورقي» حتى تُرفع صورة الورقة الموقّعة من ملف المريض، فيصبح «موقّع».'
            : 'يوقّع المريض أو ولي الأمر على الشاشة بالإصبع أو الماوس، ولا يُحفظ الإقرار بدون توقيع. يمكن إرفاق صورة البصمة أو الورقة الموقّعة بدل الرسم.'}
        </p>
        <div className="actions"><button className="btn btn-primary" type="button" disabled={busy || mode === data.data.signatureMode} onClick={save}>حفظ</button></div>
      </>}
    </section>
  );
}
