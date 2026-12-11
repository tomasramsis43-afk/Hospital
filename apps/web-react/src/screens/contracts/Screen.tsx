import { Fragment, useState, type FormEvent } from 'react';
import { api, editRecord, patch, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { date, money, SERVICE_CATEGORIES } from '../../lib/format';
import { PatientPicker, type PatientHit } from '../../components/PatientPicker';
import { AddButton, Sheet } from '../../components/Sheet';
import { ContractStatement } from './Statement';

type CapBasis = 'company_share' | 'covered_amount';
type CapScope = 'invoice' | 'visit' | 'year';
type CategoryRate = { category: string; coveragePercent: number; hospitalSharePercent: number; maxAmount?: number | null; capBasis?: CapBasis | null; capScope?: CapScope | null };
type Contract = { id: number; companyName: string; contractNumber: string; startDate: string; endDate: string; coveragePercent?: number; hospitalSharePercent?: number; patientSharePercent?: number; maxCoverageAmount?: string | number | null; capBasis?: CapBasis; capScope?: CapScope; requiresApprovalAbove?: string; active: boolean; categoryRates?: CategoryRate[] };

/** How a ceiling is read. */
const CAP_BASIS: Array<[CapBasis, string]> = [['company_share', 'حد لما تدفعه الشركة'], ['covered_amount', 'حد للمبلغ المغطّى']];
/** Over what a ceiling accumulates. */
const CAP_SCOPE: Array<[CapScope, string]> = [['invoice', 'لكل فاتورة'], ['visit', 'لكل زيارة'], ['year', 'لكل مريض في سنة التعاقد']];
const basisLabel = (b?: string | null) => CAP_BASIS.find(([k]) => k === b)?.[1] || CAP_BASIS[0][1];
const scopeLabel = (s?: string | null) => CAP_SCOPE.find(([k]) => k === s)?.[1] || CAP_SCOPE[0][1];
const fmtN = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/**
 * A worked example of one ceiling, on a bill twice the ceiling so it bites: "a bill of 10,000: the company
 * pays 1,000 and the patient 9,000". Empty when there is no ceiling.
 */
function capExample(percent: number, max: number | null, basis: CapBasis) {
  if (max == null || !(max > 0) || !(percent > 0)) return '';
  const bill = max * 2;
  const company = basis === 'covered_amount' ? (Math.min(bill, max) * percent) / 100 : Math.min((bill * percent) / 100, max);
  const rule = basis === 'covered_amount' ? `${percent}% على أول ${fmtN(max)} فقط` : `${percent}% من الفاتورة بحد أقصى ${fmtN(max)}`;
  return `مثال: فاتورة ${fmtN(bill)} — ${rule}: الشركة ${fmtN(company)} والمريض ${fmtN(bill - company)}`;
}

function CapSelects({ prefix, basis, scope, onBasis, onScope }: { prefix: string; basis: string; scope: string; onBasis(v: string): void; onScope(v: string): void }) {
  return (
    <>
      <div className="field"><label htmlFor={`${prefix}-basis`}>طريقة حساب السقف</label>
        <select id={`${prefix}-basis`} value={basis} onChange={(e) => onBasis(e.target.value)}>
          {CAP_BASIS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select></div>
      <div className="field"><label htmlFor={`${prefix}-scope`}>السقف يُحسب</label>
        <select id={`${prefix}-scope`} value={scope} onChange={(e) => onScope(e.target.value)}>
          {CAP_SCOPE.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select></div>
    </>
  );
}
type Claim = { id: number; companyName: string; year: number; month: number; totalInvoices: number; totalCompanyShare: string; status: string };
type Service = { id: number; name: string; price?: string };

const CLAIM_STATUS: Record<string, string> = { draft: 'مسودة', submitted: 'مُرسلة', paid: 'محصّلة', rejected: 'مرفوضة' };
const NEXT: Record<string, string[]> = { draft: ['submitted', 'paid', 'rejected'], submitted: ['paid', 'rejected'], rejected: ['draft'], paid: [] };
const ACTION: Record<string, string> = { submitted: 'إرسال', paid: 'تحصيل', rejected: 'رفض', draft: 'إرجاع لمسودة' };

function ContractSelect({ id, name, list }: { id: string; name: string; list: Contract[] }) {
  return (
    <div className="field"><label htmlFor={id}>العقد *</label>
      <select id={id} name={name} required defaultValue="">
        <option value="" disabled>اختر العقد</option>
        {list.map((c) => <option key={c.id} value={c.id}>{`${c.companyName} — ${c.contractNumber}`}</option>)}
      </select></div>
  );
}

type RateRow = { company: string; hospital: string; max: string; basis: string; scope: string };
const EMPTY_ROW: RateRow = { company: '', hospital: '', max: '', basis: '', scope: '' };
type RunFn = (fn: () => Promise<void>) => Promise<unknown>;

const savedRows = (c: Contract): Record<string, RateRow> =>
  Object.fromEntries((c.categoryRates || []).map((r) => [r.category, {
    company: String(r.coveragePercent), hospital: String(r.hospitalSharePercent),
    max: r.maxAmount != null ? String(r.maxAmount) : '', basis: r.capBasis || '', scope: r.capScope || ''
  }]));

/** The editable table for one contract; it is remounted (key) when the contract or its saved rates change. */
function RatesTable({ contract, busy, run, reload }: { contract: Contract; busy: boolean; run: RunFn; reload(): Promise<unknown> }) {
  const [rows, setRows] = useState<Record<string, RateRow>>(() => savedRows(contract));
  const clean: Record<keyof RateRow, (v: string) => string> = {
    company: (v) => v.replace(/[^0-9]/g, '').slice(0, 3), hospital: (v) => v.replace(/[^0-9]/g, '').slice(0, 3),
    max: (v) => v.replace(/[^0-9.]/g, '').slice(0, 12), basis: (v) => v, scope: (v) => v
  };
  const set = (cat: string, k: keyof RateRow, value: string) =>
    setRows((r) => ({ ...r, [cat]: { ...(r[cat] || EMPTY_ROW), [k]: clean[k](value) } }));
  const blank = (r?: RateRow) => !r || Object.values(r).every((v) => v === '');
  const contractBasis = contract.capBasis || 'company_share';
  const contractScope = contract.capScope || 'invoice';
  const generalCompany = Number(contract.coveragePercent || 0);
  const generalHospital = Number(contract.hospitalSharePercent || 0);

  const save = () => run(async () => {
    const rates: CategoryRate[] = [];
    for (const [cat, label] of SERVICE_CATEGORIES) {
      const r = rows[cat];
      if (blank(r)) continue;
      const company = r.company === '' ? generalCompany : Number(r.company);
      const hospital = r.hospital === '' ? generalHospital : Number(r.hospital);
      if (company > 100 || hospital > 100 || company + hospital > 100) throw new Error(`${label}: الشركة + المستشفى يجب ألا تزيد عن 100%`);
      if (r.max !== '' && !(Number(r.max) >= 0)) throw new Error(`${label}: السقف غير صحيح`);
      rates.push({ category: cat, coveragePercent: company, hospitalSharePercent: hospital,
        maxAmount: r.max === '' ? null : Number(r.max), capBasis: (r.basis || null) as CapBasis | null, capScope: (r.scope || null) as CapScope | null });
    }
    await api('/contracts/' + contract.id + '/category-rates', { rates }, { method: 'PUT' });
    toast.success(rates.length ? `تم حفظ نسب ${rates.length} قسم` : 'كل الأقسام على النسبة العامة للعقد');
    await reload();
  });

  return (
    <>
      <p className="hint">{`القسم المتروك فارغاً يأخذ النسبة العامة للعقد: الشركة ${generalCompany}% · المستشفى ${generalHospital}%. سقف القسم اختياري، ويُطبَّق سقف العقد العام فوقه على الفاتورة كلها.`}</p>
      <p className="hint">{`سقف القسم بلا إعداد خاص يتبع العقد: ${basisLabel(contractBasis)} · ${scopeLabel(contractScope)}`}</p>
      <div className="table-wrap"><table className="plain-table rates-table" data-no-search data-no-export>
        <thead><tr><th>القسم</th><th>تحمل الشركة %</th><th>تحمل المستشفى %</th><th>تحمل المريض %</th><th>سقف القسم</th><th>طريقة السقف</th><th>يُحسب</th></tr></thead>
        <tbody>{SERVICE_CATEGORIES.map(([cat, label]) => {
          const r = rows[cat] || EMPTY_ROW;
          const own = !blank(r);
          const c = r.company === '' ? generalCompany : Number(r.company);
          const h = r.hospital === '' ? generalHospital : Number(r.hospital);
          const patient = 100 - c - h;
          const example = capExample(c, r.max === '' ? null : Number(r.max), (r.basis || contractBasis) as CapBasis);
          return (
            <Fragment key={cat}>
            <tr className={example ? 'has-example' : undefined}>
              <td>{label}</td>
              <td><input className="rate-input num" inputMode="numeric" aria-label={`${label}: تحمل الشركة %`} placeholder={String(generalCompany)} value={r.company} onChange={(e) => set(cat, 'company', e.target.value)} /></td>
              <td><input className="rate-input num" inputMode="numeric" aria-label={`${label}: تحمل المستشفى %`} placeholder={String(generalHospital)} value={r.hospital} onChange={(e) => set(cat, 'hospital', e.target.value)} /></td>
              <td className={`num${patient < 0 ? ' text-danger' : own ? '' : ' muted'}`}>{patient < 0 ? 'أكثر من 100%' : `${patient}%`}</td>
              <td><input className="cap-input num" inputMode="decimal" aria-label={`${label}: سقف القسم`} placeholder="بلا سقف" value={r.max} onChange={(e) => set(cat, 'max', e.target.value)} /></td>
              <td><select aria-label={`${label}: طريقة السقف`} value={r.basis} disabled={r.max === ''} onChange={(e) => set(cat, 'basis', e.target.value)}>
                <option value="">مثل العقد</option>
                {CAP_BASIS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select></td>
              <td><select aria-label={`${label}: السقف يُحسب`} value={r.scope} disabled={r.max === ''} onChange={(e) => set(cat, 'scope', e.target.value)}>
                <option value="">مثل العقد</option>
                {CAP_SCOPE.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select></td>
            </tr>
            {example && <tr className="cap-example-row"><td colSpan={7} className="cap-example">{example}</td></tr>}
            </Fragment>
          );
        })}</tbody>
      </table></div>
      <div className="actions">
        <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void save()}>حفظ نسب الأقسام</button>
        <button className="btn" type="button" disabled={busy} onClick={() => setRows({})}>الكل على النسبة العامة</button>
      </div>
    </>
  );
}

/**
 * Company % and hospital % per department for one contract. A department left empty uses the contract's
 * own rates (shown as the placeholder), so only the departments that differ need filling in.
 */
function DepartmentRates({ contracts, busy, run, reload }: { contracts: Contract[]; busy: boolean; run: RunFn; reload(): Promise<unknown> }) {
  const [id, setId] = useState('');
  const contract = contracts.find((c) => String(c.id) === id) || null;
  return (
    <section className="panel rates-panel">
      <div className="panel-title"><span>نسب وسقوف الأقسام</span></div>
      <div className="field"><label htmlFor="r-contract">العقد</label>
        <select id="r-contract" value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">اختر العقد</option>
          {contracts.map((c) => <option key={c.id} value={c.id}>{`${c.companyName} — ${c.contractNumber}`}</option>)}
        </select></div>
      {contract
        ? <RatesTable key={`${contract.id}:${JSON.stringify(contract.categoryRates || [])}:${contract.coveragePercent}:${contract.hospitalSharePercent}:${contract.capBasis}:${contract.capScope}`} contract={contract} busy={busy} run={run} reload={reload} />
        : <p className="hint">اختر العقد لتحديد نسبة وسقف خاص لكل قسم، مثلاً الأسنان 20% على أول 5,000 والمعمل 30% والأشعة 40%.</p>}
    </section>
  );
}

export function Screen() {
  const { data, error, reload } = useLoad(() => Promise.all([
    api<Contract[]>('/contracts'),
    api<Claim[]>('/contracts/claims').catch(() => [] as Claim[]),
    api<Service[]>('/services').catch(() => [] as Service[])
  ]));
  const { busy, run } = useAction();
  const [contracts, claims, services] = data || [[], [], []];
  const [cov, setCov] = useState(70);
  const [hosp, setHosp] = useState(10);
  const [max, setMax] = useState('');
  const [basis, setBasis] = useState<CapBasis>('company_share');
  const [scope, setScope] = useState<CapScope>('invoice');
  const [patient, setPatient] = useState<PatientHit | null>(null);
  const [sheet, setSheet] = useState<'contract' | 'link' | 'price' | 'claim' | null>(null);
  const active = contracts.filter((c) => c.active);

  const v = (f: FormData, k: string) => String(f.get(k) || '').trim();
  const submit = (fn: (f: FormData) => Promise<string | void>) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => { const m = await fn(f); if (m) toast.success(m); form.reset(); setSheet(null); await reload(); });
  };

  const edit = (c: Contract) => run(async () => {
    const saved = await editRecord({
      title: 'تعديل التعاقد ' + c.contractNumber,
      values: c,
      fields: [
        { key: 'companyName', label: 'اسم الشركة', required: true, maxLength: 200 },
        { key: 'startDate', label: 'بداية العقد', type: 'date', required: true },
        { key: 'endDate', label: 'نهاية العقد', type: 'date', required: true },
        { key: 'coveragePercent', label: 'تحمل الشركة %', type: 'number', min: 0, max: 100 },
        { key: 'hospitalSharePercent', label: 'تحمل المستشفى %', type: 'number', min: 0, max: 100 },
        { key: 'maxCoverageAmount', label: 'سقف التغطية', type: 'number', min: 0 },
        { key: 'capBasis', label: 'طريقة حساب السقف', type: 'select', options: CAP_BASIS },
        { key: 'capScope', label: 'السقف يُحسب', type: 'select', options: CAP_SCOPE },
        { key: 'requiresApprovalAbove', label: 'يحتاج موافقة فوق مبلغ', type: 'number', min: 0 },
        { key: 'active', label: 'العقد نشط', type: 'checkbox', wide: true }
      ],
      save: (payload) => patch('/contracts/' + c.id, payload)
    });
    if (saved) { toast.success('تم تعديل التعاقد'); await reload(); }
  });

  const setStatus = (c: Claim, status: string) => run(async () => {
    // Settling asks for the amount the company actually paid; a shortfall needs its reason.
    const r = status === 'paid'
      ? await editRecord({
        title: `تسوية مطالبة ${c.companyName} ${c.year}-${String(c.month).padStart(2, '0')}`,
        sendAll: true,
        values: { receivedAmount: c.totalCompanyShare },
        fields: [
          { key: 'receivedAmount', label: `المبلغ المحصّل فعلاً (حصة الشركة ${money(c.totalCompanyShare)})`, type: 'number', min: 0, step: '0.01', required: true },
          { key: 'reason', label: 'سبب الفرق إن وُجد (رفض بنود أو خصم تعاقدي)', type: 'textarea', maxLength: 500 }
        ],
        save: (p: Record<string, unknown>) => api<{ journalId?: number }>('/contracts/claims/' + c.id + '/status',
          { status, receivedAmount: p.receivedAmount, reason: p.reason || undefined })
      }) as { journalId?: number } | null
      : await api<{ journalId?: number }>('/contracts/claims/' + c.id + '/status', { status });
    if (!r) return;
    toast.success(status === 'paid' && r.journalId ? `تم التحصيل وقيد محاسبي #${r.journalId}` : `تم تحديث الحالة: ${CLAIM_STATUS[status]}`);
    await reload();
  });

  const now = new Date();

  return (
    <>
      <div className="page-header"><h1 className="page-title">التعاقدات</h1></div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <div className="two-col">
        <section className="panel">
          <div className="panel-title"><span>العقود</span>
            <div className="title-actions">
              <button className="btn btn-sm" type="button" onClick={() => void reload()}>تحديث</button>
              <button className="btn btn-sm" type="button" disabled={!active.length} onClick={() => setSheet('price')}>سعر خدمة</button>
              <button className="btn btn-sm" type="button" disabled={!active.length} onClick={() => { setPatient(null); setSheet('link'); }}>ربط مريض</button>
              <AddButton label="عقد جديد" onClick={() => setSheet('contract')} />
            </div></div>
          <div className="table-wrap scroll-y"><table className="plain-table">
            <thead><tr><th>الشركة</th><th>الرقم</th><th>الفترة</th><th>شركة / مستشفى / مريض</th><th>الحالة</th><th /></tr></thead>
            <tbody>{contracts.length ? contracts.map((c) => (
              <tr key={c.id}>
                <td>{c.companyName}</td><td className="num">{c.contractNumber}</td>
                <td className="num">{`${date(c.startDate)} → ${date(c.endDate)}`}</td>
                <td className="num">{`${c.coveragePercent || 0}% / ${c.hospitalSharePercent || 0}% / ${c.patientSharePercent ?? '—'}%`}
                  {c.categoryRates?.length ? <><br /><small className="muted">{`+ نسب خاصة لـ ${c.categoryRates.length} قسم`}</small></> : null}
                  {c.maxCoverageAmount != null && <><br /><small className="muted">{`سقف ${fmtN(Number(c.maxCoverageAmount))} · ${basisLabel(c.capBasis)} · ${scopeLabel(c.capScope)}`}</small></>}</td>
                <td><span className={`badge${c.active ? ' active' : ''}`}>{c.active ? 'نشط' : 'موقوف'}</span></td>
                <td><button className="btn btn-sm" type="button" onClick={() => void edit(c)}>تعديل</button></td>
              </tr>
            )) : <tr><td colSpan={6} className="empty">لا توجد عقود</td></tr>}</tbody>
          </table></div>
        </section>
        <section className="panel">
          <div className="panel-title"><span>المطالبات</span><AddButton label="مطالبة شهرية" disabled={!active.length} onClick={() => setSheet('claim')} /></div>
          <div className="table-wrap scroll-y"><table className="plain-table">
            <thead><tr><th>شركة</th><th>فترة</th><th>فواتير</th><th>حصة الشركة</th><th>حالة</th><th /></tr></thead>
            <tbody>{claims.length ? claims.map((c) => (
              <tr key={c.id}>
                <td>{c.companyName}</td><td className="num">{`${c.year}-${String(c.month).padStart(2, '0')}`}</td><td className="num">{c.totalInvoices}</td>
                <td className="num">{money(c.totalCompanyShare)}</td><td><span className="badge">{CLAIM_STATUS[c.status] || c.status}</span></td>
                <td className="row-actions">{(NEXT[c.status] || []).map((st) => <button key={st} className="btn btn-sm" type="button" disabled={busy} onClick={() => void setStatus(c, st)}>{ACTION[st]}</button>)}</td>
              </tr>
            )) : <tr><td colSpan={6} className="empty">لا مطالبات</td></tr>}</tbody>
          </table></div>
        </section>
      </div>
      <Sheet title="عقد جديد" open={sheet === 'contract'} onClose={() => setSheet(null)} wide>
        <form onSubmit={submit(async (f) => {
          await api('/contracts', { companyName: v(f, 'companyName'), contractNumber: v(f, 'contractNumber'), startDate: v(f, 'startDate'), endDate: v(f, 'endDate'), coveragePercent: cov, hospitalSharePercent: hosp, maxCoverageAmount: max || undefined, capBasis: basis, capScope: scope });
          setCov(70); setHosp(10); setMax(''); setBasis('company_share'); setScope('invoice');
          return 'تم الحفظ';
        })}>
          <div className="field-row">
            <div className="field"><label htmlFor="c-company">اسم الشركة *</label><input id="c-company" name="companyName" required maxLength={200} /></div>
            <div className="field"><label htmlFor="c-number">رقم العقد *</label><input id="c-number" name="contractNumber" required maxLength={100} /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="c-start">من *</label><input id="c-start" name="startDate" type="date" required /></div>
            <div className="field"><label htmlFor="c-end">إلى *</label><input id="c-end" name="endDate" type="date" required /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="c-cov">تحمل الشركة %</label><input id="c-cov" type="number" min={0} max={100} value={cov} onChange={(e) => setCov(Number(e.target.value || 0))} /></div>
            <div className="field"><label htmlFor="c-hosp">تحمل المستشفى %</label><input id="c-hosp" type="number" min={0} max={100} value={hosp} onChange={(e) => setHosp(Number(e.target.value || 0))} /></div>
            <div className="field"><label htmlFor="c-pat">تحمل المريض % (تلقائي)</label><input id="c-pat" type="number" value={Math.max(0, 100 - cov - hosp)} readOnly /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="c-max">سقف التغطية (اختياري)</label><input id="c-max" inputMode="decimal" placeholder="بلا سقف" value={max} onChange={(e) => setMax(e.target.value.replace(/[^0-9.]/g, ''))} /></div>
            <CapSelects prefix="c" basis={basis} scope={scope} onBasis={(b) => setBasis(b as CapBasis)} onScope={(x) => setScope(x as CapScope)} />
          </div>
          {capExample(cov, max === '' ? null : Number(max), basis) && <p className="hint cap-example">{capExample(cov, max === '' ? null : Number(max), basis)}</p>}
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ</button><button className="btn" type="button" onClick={() => setSheet(null)}>إلغاء</button></div>
        </form>
      </Sheet>
      <Sheet title="ربط مريض" open={sheet === 'link'} onClose={() => setSheet(null)}>
        <form onSubmit={(e) => {
          e.preventDefault();
          if (!patient) { toast.error('اختر المريض من نتائج البحث'); return; }
          submit(async (f) => {
            await api('/contracts/link-patient', { patientId: patient.id, contractId: Number(v(f, 'contractId')), membershipNumber: v(f, 'membershipNumber') || undefined });
            setPatient(null);
            return 'تم الربط';
          })(e);
        }}>
          <PatientPicker key={patient ? 'set' : 'empty'} required value={patient} onChange={setPatient} />
          <div className="field-row">
            <ContractSelect id="l-contract" name="contractId" list={active} />
            <div className="field"><label htmlFor="l-member">رقم العضوية</label><input id="l-member" name="membershipNumber" maxLength={100} /></div>
          </div>
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>ربط</button><button className="btn" type="button" onClick={() => setSheet(null)}>إلغاء</button></div>
        </form>
      </Sheet>
      <Sheet title="سعر خدمة للعقد" open={sheet === 'price'} onClose={() => setSheet(null)}>
        <form onSubmit={submit(async (f) => { await api('/contracts/' + v(f, 'contractId') + '/prices', { serviceId: Number(v(f, 'serviceId')), price: v(f, 'price') }); return 'تم حفظ سعر الخدمة'; })}>
          <div className="field-row">
            <ContractSelect id="p-contract" name="contractId" list={active} />
            <div className="field"><label htmlFor="p-service">الخدمة *</label>
              <select id="p-service" name="serviceId" required defaultValue="">
                <option value="" disabled>اختر الخدمة</option>
                {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></div>
          </div>
          <div className="field"><label htmlFor="p-price">السعر *</label><input id="p-price" name="price" required inputMode="decimal" /></div>
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>حفظ السعر</button><button className="btn" type="button" onClick={() => setSheet(null)}>إلغاء</button></div>
        </form>
      </Sheet>
      <Sheet title="مطالبة شهرية" open={sheet === 'claim'} onClose={() => setSheet(null)}>
        <form onSubmit={submit(async (f) => {
          const r = await api<{ totalInvoices: number; totalCompanyShare: string }>('/contracts/' + v(f, 'contractId') + '/claims', { year: Number(v(f, 'year')), month: Number(v(f, 'month')) });
          return `مطالبة: فواتير ${r.totalInvoices} | حصة الشركة ${r.totalCompanyShare}`;
        })}>
          <div className="field-row">
            <ContractSelect id="m-contract" name="contractId" list={active} />
            <div className="field"><label htmlFor="m-year">السنة *</label><input id="m-year" name="year" required type="number" defaultValue={now.getFullYear()} /></div>
            <div className="field"><label htmlFor="m-month">الشهر *</label><input id="m-month" name="month" required type="number" min={1} max={12} defaultValue={now.getMonth() + 1} /></div>
          </div>
          <div className="actions"><button className="btn btn-primary" type="submit" disabled={busy}>إنشاء / تحديث المطالبة</button><button className="btn" type="button" onClick={() => setSheet(null)}>إلغاء</button></div>
        </form>
      </Sheet>
      <DepartmentRates contracts={contracts} busy={busy} run={run} reload={reload} />
      <ContractStatement contracts={contracts} />
    </>
  );
}
