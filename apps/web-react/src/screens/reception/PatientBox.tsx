import { useRef, useState } from 'react';
import { useAction } from '../../lib/hooks';
import { api, fmt, print, toast, type ApiError } from '../../lib/legacy';
import { ageYears, contractPctText, describeNationalId, latinDigits, type Contract, type Patient } from './shared';

export type Tag = { cls: string; text: string; value?: string };
type Dup = { message: string; matches: Array<{ id: number; fullName?: string; mrn?: string }>; allowNew: boolean };
type ContractRow = Contract & { active: boolean; startDate: string; endDate: string; contractNumber: string };

type Props = {
  patient: Patient | null; contract: Contract | null; tags: Tag[]; lastText: string | null;
  newOpen: boolean; setNewOpen(v: boolean): void;
  onPick(p: Patient): Promise<void>; onScan(p: Patient): Promise<void>; onClear(): void; onEdit(): Promise<void>; onRepeat(): Promise<void>; onContract(c: Contract | null): Promise<void>;
};

export function PatientBox({ patient, contract, tags, lastText, newOpen, setNewOpen, onPick, onScan, onClear, onEdit, onRepeat, onContract }: Props) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Patient[] | null>(null);
  const searched = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [contracts, setContracts] = useState<ContractRow[] | null>(null);
  const [nid, setNid] = useState('');
  const [dup, setDup] = useState<Dup | null>(null);
  const newForm = useRef<HTMLFormElement>(null);
  const act = useAction();

  async function search(term: string) {
    const t = term.trim();
    const rows = t ? await api<Patient[]>(`/patients?q=${encodeURIComponent(t)}`) : null;
    if (t !== (document.getElementById('searchQ') as HTMLInputElement | null)?.value.trim()) return;
    searched.current = t;
    setHits(rows);
  }
  const choose = (p: Patient) => {
    setHits(null); setQ('');
    toast.success(`تم اختيار ${p.fullName}`);
    void onPick(p).catch((e: Error) => toast.error(e.message));
  };

  function closeNew() {
    newForm.current?.reset();
    setNewOpen(false); setNid(''); setDup(null);
  }
  async function register(confirmNotDuplicate: boolean) {
    const form = newForm.current!;
    window.ui?.clearFormErrors(form);
    setDup(null);
    const data: Record<string, unknown> = { ...Object.fromEntries(new FormData(form)), confirmNotDuplicate };
    data.nationalId = latinDigits(data.nationalId).trim();
    data.phone = latinDigits(data.phone).trim();
    // Registration rules: a mobile is 11 digits, a national ID 14 digits.
    if (!/^[0-9]{11}$/.test(String(data.phone))) { window.ui?.applyApiErrors(form, { details: { fields: ['phone'] } } as ApiError); throw new Error('رقم الموبايل لازم يكون 11 رقم'); }
    if (data.nationalId && !/^[0-9]{14}$/.test(String(data.nationalId))) { window.ui?.applyApiErrors(form, { details: { fields: ['nationalId'] } } as ApiError); throw new Error('الرقم القومي لازم يكون 14 رقم'); }
    // The age stands in for a birth date when neither the date nor a national ID gives one.
    const age = latinDigits(data.ageYears).trim();
    delete data.ageYears;
    if (age) {
      const years = Number(age);
      if (!Number.isInteger(years) || years < 0 || years > 130) throw new Error('اكتب السن رقماً صحيحاً بالسنوات');
      if (!data.dateOfBirth && !data.nationalId) {
        const d = new Date(); d.setFullYear(d.getFullYear() - years);
        data.dateOfBirth = d.toISOString().slice(0, 10);
      }
    }
    for (const k of ['allergies', 'chronicConditions', 'currentMedications']) data[k] = String(data[k] || '').split(/[,،\n]/).map((x) => x.trim()).filter(Boolean);
    for (const [k, v] of Object.entries(data)) if (v === '') delete data[k];
    let p: Patient;
    try { p = await api<Patient>('/patients', data); }
    catch (e) {
      const err = e as ApiError;
      if (err.offline && window.offline) {
        // No server: keep the registration and send it by itself when the connection returns.
        window.offline.enqueue({ path: '/patients', body: data, label: `تسجيل مريض: ${data.fullName}` });
        closeNew();
        toast.warning(`لا يوجد اتصال. حُفظ تسجيل ${data.fullName} وسيُرسل تلقائياً عند عودة الاتصال، ويظهر رقم الملف بعدها.`);
        return;
      }
      const d = err.details as { possibleDuplicates?: Dup['matches']; existingId?: number; existingMRN?: string } | undefined;
      if (d?.possibleDuplicates) { setDup({ message: err.message, matches: d.possibleDuplicates, allowNew: true }); return; }
      if (d?.existingId) { setDup({ message: err.message, matches: [{ id: d.existingId, mrn: d.existingMRN }], allowNew: false }); return; }
      window.ui?.applyApiErrors(form, err);
      throw err;
    }
    closeNew();
    await onPick(p);
    toast.success(`تم تسجيل ${p.fullName} · ${p.mrn}`);
  }

  async function openContracts() {
    if (!patient) throw new Error('اختر المريض أولاً');
    const list = (await api<ContractRow[]>('/contracts')) || [];
    const today = new Date().toISOString().slice(0, 10);
    const valid = list.filter((c) => c.active && String(c.startDate).slice(0, 10) <= today && String(c.endDate).slice(0, 10) >= today);
    if (!valid.length) throw new Error('لا توجد عقود سارية، أضف عقداً من شاشة التعاقدات');
    setContracts(valid);
  }

  return (
    <div className="box-section">
      <div className="findbar">
        <div className="field">
          <label htmlFor="searchQ">المريض <kbd>F2</kbd></label>
          <input
            id="searchQ" type="search" autoComplete="off" placeholder="الاسم أو الهاتف أو الرقم الطبي أو امسح الباركود" value={q}
            onChange={(e) => {
              const v = e.target.value;
              setQ(v);
              clearTimeout(timer.current);
              timer.current = setTimeout(() => { act.run(() => search(v)); }, 280);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              // A barcode scanner types the medical number and Enter: open that file straight away
              const code = q.trim().toUpperCase();
              if (/^MRN\d{4,}$/.test(code)) {
                clearTimeout(timer.current);
                act.run(async () => {
                  const rows = await api<Patient[]>(`/patients?q=${encodeURIComponent(code)}`);
                  const hit = rows.find((r) => String(r.mrn || '').toUpperCase() === code);
                  if (!hit) throw new Error(`لا يوجد ملف بالرقم ${code}`);
                  setHits(null); setQ('');
                  await onScan(hit);
                });
                return;
              }
              if (q.trim() !== searched.current) { clearTimeout(timer.current); act.run(() => search(q)); return; }
              if (hits?.length) choose(hits[0]);
            }}
          />
        </div>
        <button className="btn" type="button" onClick={() => setNewOpen(!newOpen)}>مريض جديد <kbd>F4</kbd></button>
      </div>
      <div id="searchResults">
        {hits && !hits.length && <div className="muted">لا نتائج</div>}
        {hits?.map((p) => (
          <div key={p.id} className="svc-item" role="button" tabIndex={0} style={{ cursor: 'pointer' }}
            onClick={() => choose(p)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(p); } }}>
            <div>
              <strong dir="auto" translate="no">{p.fullName}</strong>
              <div className="muted"><bdi>{p.mrn || ''}</bdi> · <bdi>{p.phone || ''}</bdi></div>
            </div>
          </div>
        ))}
      </div>

      {!patient && <p className="muted no-patient">ابحث بالاسم أو الهاتف أو الرقم الطبي، أو سجّل مريضاً جديداً.</p>}
      {patient && (
        <div className="patient-bar">
          <div className="record-head">
            <div className="avatar" aria-hidden="true">{fmt().initials(patient.fullName)}</div>
            <div>
              <h2 className="record-name" dir="auto" translate="no">{patient.fullName}</h2>
              <div className="record-sub">
                {[
                  patient.dateOfBirth ? `${ageYears(patient.dateOfBirth)} سنة` : null,
                  ({ male: 'ذكر', female: 'أنثى' } as Record<string, string>)[patient.gender || ''],
                ].filter(Boolean).map((x) => <span key={x}>{x} · </span>)}
                <bdi>{[patient.mrn, patient.phone].filter(Boolean).join(' · ')}</bdi>
                {contract && <span> · تأمين: {contract.companyName || ''} ({contractPctText(contract)})</span>}
              </div>
            </div>
            <div className="record-actions">
              <a className="btn" href={`/screens/patient-file/?id=${patient.id}`}>ملف المريض</a>
              <button className="btn" type="button" onClick={onClear}>تغيير المريض</button>
            </div>
          </div>
          {tags.length > 0 && (
            <div className="flags">
              {tags.map((t) => <span key={t.text} className={`tag ${t.cls}`}>{t.text}{t.value && <bdi>{t.value}</bdi>}</span>)}
            </div>
          )}
          <div className="record-tools">
            <button className="btn btn-ghost" type="button" disabled={act.busy} onClick={() => act.run(onEdit)}>تعديل البيانات</button>
            <button className="btn btn-ghost" type="button" disabled={act.busy} onClick={() => act.run(async () => {
              print('printPatientCard', await api(`/patients/${patient.id}/card`));
            })}>طباعة البطاقة</button>
            <button className="btn btn-ghost" type="button" disabled={act.busy} onClick={() => act.run(openContracts)}>التعاقد</button>
            {lastText && (
              <div className="last-visit">
                <span><span>آخر زيارة:</span> <span>{lastText}</span></span>
                <button className="btn" type="button" disabled={act.busy} onClick={() => act.run(onRepeat)}>كرر آخر زيارة</button>
              </div>
            )}
          </div>
        </div>
      )}

      {contracts && patient && (
        <form className="field-row" onSubmit={(e) => {
          e.preventDefault();
          const f = e.currentTarget;
          act.run(async () => {
            const fd = new FormData(f);
            const picked = contracts.find((c) => String(c.id) === String(fd.get('contractId'))) || null;
            await onContract(picked);
            setContracts(null);
            toast.success(picked ? `تعاقد ${picked.companyName} لهذه الزيارة فقط` : 'هذه الزيارة بدون تعاقد');
          });
        }}>
          <div className="field"><label htmlFor="contractSelect">جهة التعاقد لهذه الزيارة</label>
            <select id="contractSelect" name="contractId" defaultValue={contract?.id ?? ''}>
              <option value="">بدون تعاقد</option>
              {contracts.map((c) => <option key={c.id} value={c.id}>{`${c.companyName} · ${c.contractNumber} (${contractPctText(c)})`}</option>)}
            </select>
          </div>
          <div className="actions">
            <button className="btn btn-primary" type="submit" disabled={act.busy}>تطبيق</button>
            <button className="btn" type="button" onClick={() => setContracts(null)}>إلغاء</button>
          </div>
        </form>
      )}

      <form id="newPatient" ref={newForm} hidden={!newOpen}
        onInput={(e) => {
          setDup(null);
          const t = e.target as HTMLInputElement;
          if (t.name === 'nationalId') setNid(describeNationalId(latinDigits(t.value).trim()));
        }}
        onSubmit={(e) => { e.preventDefault(); act.run(() => register(false)); }}>
        <div className="field-row">
          <div className="field"><label htmlFor="npName">الاسم الكامل *</label><input id="npName" name="fullName" required maxLength={200} /></div>
          <div className="field"><label htmlFor="npPhone">رقم الموبايل * (11 رقم)</label><input id="npPhone" name="phone" required maxLength={11} minLength={11} inputMode="numeric" dir="ltr" placeholder="01XXXXXXXXX" autoComplete="off" /></div>
        </div>
        <div className="field-row">
          <div className="field"><label htmlFor="npNid">الرقم القومي (14 رقم)</label><input id="npNid" name="nationalId" maxLength={14} inputMode="numeric" dir="ltr" autoComplete="off" /><div className="muted" aria-live="polite">{nid}</div></div>
          <div className="field"><label htmlFor="npAge">السن (بالسنوات)</label><input id="npAge" name="ageYears" inputMode="numeric" maxLength={3} dir="ltr" autoComplete="off" /></div>
        </div>
        <div className="field-row">
          <div className="field"><label htmlFor="npGender">النوع</label><select id="npGender" name="gender" defaultValue=""><option value="">—</option><option value="male">ذكر</option><option value="female">أنثى</option></select></div>
          <div className="field"><label htmlFor="npDob">تاريخ الميلاد</label><input id="npDob" name="dateOfBirth" type="date" /></div>
        </div>
        <div className="field"><label htmlFor="npAddress">العنوان</label><input id="npAddress" name="address" maxLength={500} /></div>
        <details className="np-more">
          <summary>بيانات صحية وجهة اتصال (اختياري)</summary>
          <div className="field"><label htmlFor="npAllergies">الحساسية</label><input id="npAllergies" name="allergies" placeholder="افصل بفاصلة، مثل: البنسلين، السلفا" /></div>
          <div className="field"><label htmlFor="npChronic">أمراض مزمنة</label><input id="npChronic" name="chronicConditions" placeholder="مثل: سكر، ضغط" /></div>
          <div className="field"><label htmlFor="npMeds">أدوية يتناولها حالياً</label><input id="npMeds" name="currentMedications" /></div>
          <div className="field-row">
            <div className="field"><label htmlFor="npEcName">اسم للطوارئ</label><input id="npEcName" name="emergencyContactName" maxLength={160} /></div>
            <div className="field"><label htmlFor="npEcPhone">هاتف للطوارئ</label><input id="npEcPhone" name="emergencyContactPhone" type="tel" maxLength={20} /></div>
          </div>
          <div className="field"><label htmlFor="npEcRel">صلة القرابة</label><input id="npEcRel" name="emergencyContactRelation" maxLength={60} placeholder="مثل: زوج، ابن" /></div>
        </details>
        <div className="actions">
          <button className="btn btn-primary" type="submit" disabled={act.busy}>حفظ المريض</button>
          <button className="btn" type="button" onClick={closeNew}>إلغاء</button>
        </div>
      </form>
      {dup && (
        <div className="dup" role="alert">
          <strong>{dup.message}</strong>
          {dup.matches.map((m) => (
            <div className="svc-item" key={m.id}>
              <span translate="no">{[m.fullName, m.mrn].filter(Boolean).join(' · ')}</span>
              <button className="btn" type="button" disabled={act.busy} onClick={() => act.run(async () => {
                await onPick(await api<Patient>(`/patients/${m.id}`));
                closeNew();
              })}>اختيار هذا الملف</button>
            </div>
          ))}
          {dup.allowNew && <button className="btn" type="button" disabled={act.busy} onClick={() => act.run(() => register(true))}>مريض مختلف، سجّله</button>}
        </div>
      )}
    </div>
  );
}

export const dueTag = (due: number): Tag | null => (due > 0 ? { cls: 'wr', text: 'غير مسدد:', value: fmt().money(due) } : null);
