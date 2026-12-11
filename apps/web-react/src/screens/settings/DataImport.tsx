import { useRef, useState } from 'react';
import { confirmDialog, session, toast } from '../../lib/legacy';
import { useAction } from '../../lib/hooks';
import { Segmented } from '../../components/Segmented';

type Kind = 'specialties' | 'doctors' | 'services';
type Action = 'create' | 'update' | 'unchanged' | 'error';
type Row = { row: number; action: Action; label: string; code: string | null; errors: string[]; changes: string[] };
type Count = { total: number; create: number; update: number; unchanged: number; error: number };
type Preview = { summary: Record<Kind, Count> & { errors: number }; sheets: Record<Kind, { name: string; rows: Row[] }> };

const KINDS: Array<[Kind, string]> = [['specialties', 'التخصصات'], ['doctors', 'الأطباء'], ['services', 'الخدمات والأسعار']];
const ACTION_LABEL: Record<Action, string> = { create: 'جديد', update: 'تعديل', unchanged: 'بدون تغيير', error: 'خطأ' };
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const auth = (): Record<string, string> => { const t = session().token; return t ? { Authorization: `Bearer ${t}` } : {}; };

async function failure(res: Response, fallback: string): Promise<Error & { details?: unknown }> {
  const data = await res.json().catch(() => ({}));
  const err: Error & { details?: unknown } = new Error(data.error?.message || fallback);
  err.details = data.error?.details;
  return err;
}

async function download(withData: boolean) {
  const res = await fetch(`/api/data-import/template${withData ? '?withData=1' : ''}`, { headers: auth() });
  if (!res.ok) throw await failure(res, 'تعذر تنزيل النموذج');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = withData ? 'بيانات-المستشفى.xlsx' : 'نموذج-بيانات-المستشفى.xlsx';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function send(path: 'preview' | 'commit', file: File) {
  const res = await fetch(`/api/data-import/${path}`, {
    method: 'POST', body: file,
    headers: { ...auth(), 'Content-Type': XLSX, 'X-File-Name': encodeURIComponent(file.name) }
  });
  if (!res.ok) throw await failure(res, path === 'preview' ? 'تعذر قراءة الملف' : 'تعذر حفظ البيانات');
  return res.json();
}

/**
 * Excel import of the starting data: download the template (or the current data), fill it,
 * upload it for a row-by-row check, then save the whole file at once.
 */
export function DataImport({ onSaved }: { onSaved?(): void }) {
  const { busy, run } = useAction();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [kind, setKind] = useState<Kind>('services');
  const [onlyIssues, setOnlyIssues] = useState(false);

  const reset = () => { setFile(null); setPreview(null); setOnlyIssues(false); if (input.current) input.current.value = ''; };
  const check = (f: File) => void run(async () => {
    setPreview(null);
    if (!/\.xlsx$/i.test(f.name)) throw new Error('الملف لازم يكون بصيغة Excel الحديثة (.xlsx)');
    const p: Preview = await send('preview', f);
    setPreview(p);
    // Open the sheet that needs attention: the first with errors, else the first with rows
    const first = KINDS.find(([k]) => p.summary[k].error) || KINDS.find(([k]) => p.summary[k].total);
    if (first) setKind(first[0]);
    setOnlyIssues(p.summary.errors > 0);
  });
  const pick = (f: File | undefined) => {
    // Cleared at once so choosing the same file again (after fixing it in Excel) is seen as a new choice
    if (input.current) input.current.value = '';
    if (!f) return;
    setFile(f); check(f);
  };

  const work = preview ? KINDS.reduce((n, [k]) => n + preview.summary[k].create + preview.summary[k].update, 0) : 0;
  const save = () => void run(async () => {
    if (!file || !preview) return;
    const lines = KINDS.filter(([k]) => preview.summary[k].create || preview.summary[k].update)
      .map(([k, l]) => `${l}: ${preview.summary[k].create} جديد، ${preview.summary[k].update} تعديل`);
    if (!(await confirmDialog('حفظ البيانات', `${lines.join('\n')}\n\nسيتم الحفظ مرة واحدة، وتغييرات الأسعار تُسجّل في سجل الأسعار.`, 'حفظ'))) return;
    await send('commit', file);
    toast.success(`تم حفظ ${work} سجل من الملف`);
    reset();
    onSaved?.();
  });

  const sheet = preview?.sheets[kind];
  const rows = (sheet?.rows || []).filter((r) => !onlyIssues || r.action === 'error');
  const counts = preview?.summary;

  return (
    <section className="panel data-import" aria-labelledby="di-title">
      <h2 id="di-title">استيراد البيانات من Excel</h2>
      <p className="list-meta">لتشغيل البرنامج بسرعة: نزّل النموذج، املأ التخصصات والأطباء والخدمات وأسعارها، ثم ارفعه. هتظهر لك مراجعة لكل صف قبل ما يتسجل أي شيء.</p>
      <ol className="di-steps">
        <li>
          <strong>نزّل النموذج</strong>
          <span className="list-meta">ملف فيه صفحة لكل نوع بيانات، وقوائم اختيار للتخصص والقسم، وصفحة تعليمات.</span>
          <div className="row-actions">
            <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void run(() => download(false))}>تنزيل النموذج الفارغ</button>
            <button className="btn" type="button" disabled={busy} onClick={() => void run(() => download(true))}>تنزيل البيانات الحالية للتعديل</button>
          </div>
        </li>
        <li>
          <strong>ارفع الملف بعد ملئه</strong>
          <span className="list-meta">ملف ‎.xlsx حتى 5000 صف. الصف اللي فيه كود موجود يعدّل السجل، والصف بدون كود يضيف سجل جديد.</span>
          <div className="row-actions">
            <label className={`btn${busy ? ' disabled' : ''}`} htmlFor="di-file">{file ? 'رفع الملف بعد التعديل' : 'اختيار الملف'}</label>
            <input ref={input} id="di-file" className="sr-only" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={busy} onChange={(e) => pick(e.target.files?.[0])} />
            {file && <span className="di-file" dir="auto">{file.name}</span>}
          </div>
        </li>
      </ol>

      {busy && !preview && file && <p className="muted" role="status">جارٍ مراجعة الملف…</p>}

      {preview && counts && (
        <div className="di-preview">
          <div className="di-summary" role="status">
            {KINDS.map(([k, l]) => (
              <div key={k} className={`di-card${counts[k].error ? ' has-error' : ''}`}>
                <span>{l}</span>
                <b>{counts[k].total}</b>
                <small>{counts[k].total ? `${counts[k].create} جديد · ${counts[k].update} تعديل · ${counts[k].unchanged} بدون تغيير${counts[k].error ? ` · ${counts[k].error} خطأ` : ''}` : 'لا صفوف'}</small>
              </div>
            ))}
          </div>
          {counts.errors > 0
            ? <p className="message error" role="alert">{`في ${counts.errors} صف به أخطاء. صلّحها في الملف وارفعه تاني؛ الحفظ لا يتم إلا لما الملف كله يبقى سليم.`}</p>
            : work === 0 ? <p className="message">كل البيانات في الملف مطابقة للمسجل بالفعل. لا يوجد شيء للحفظ.</p>
              : <p className="message di-ok">{`الملف سليم: ${work} سجل جاهز للحفظ.`}</p>}

          <div className="di-toolbar">
            <Segmented label="صفحة الملف" value={kind} onChange={setKind}
              options={KINDS.map(([k, l]): [Kind, string] => [k, counts[k].error ? `${l} (${counts[k].error})` : l])} />
            <label className="check"><input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> الأخطاء فقط</label>
          </div>
          <div className="scroll-y di-table">
            <table className="plain-table" data-no-search>
              <thead><tr><th>الصف</th><th>الحالة</th><th>الاسم</th><th>التفاصيل</th></tr></thead>
              <tbody>
                {!rows.length && <tr><td colSpan={4} className="center muted">{sheet?.rows.length ? 'لا أخطاء في هذه الصفحة' : 'الصفحة فارغة في الملف'}</td></tr>}
                {rows.map((r) => (
                  <tr key={r.row} className={r.action === 'error' ? 'di-error' : undefined}>
                    <td><bdi>{r.row}</bdi></td>
                    <td><span className={`di-badge ${r.action}`}>{ACTION_LABEL[r.action]}</span></td>
                    <td><span dir="auto">{r.label || '—'}</span>{r.code && <div className="list-meta"><bdi>{r.code}</bdi></div>}</td>
                    <td>
                      {r.errors.length > 0 && <ul className="di-list errors">{r.errors.map((e) => <li key={e}>{e}</li>)}</ul>}
                      {r.errors.length === 0 && r.changes.length > 0 && <ul className="di-list">{r.changes.map((c) => <li key={c}>{c}</li>)}</ul>}
                      {r.errors.length === 0 && !r.changes.length && <span className="muted">{r.action === 'create' ? 'سجل جديد' : '—'}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="actions">
            <button className="btn btn-primary" type="button" disabled={busy || counts.errors > 0 || work === 0} onClick={save}>
              {work ? `حفظ ${work} سجل` : 'حفظ'}
            </button>
            <button className="btn" type="button" disabled={busy} onClick={reset}>إلغاء</button>
          </div>
        </div>
      )}
    </section>
  );
}
