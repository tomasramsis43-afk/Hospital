import { useState, type FormEvent } from 'react';
import { api, hasRole, lang, toast } from '../../lib/legacy';
import { useAction, useLoad, useT } from '../../lib/hooks';
import { PatientPicker, type PatientHit } from '../../components/PatientPicker';
import { ExportButtons } from '../../components/ExportButtons';

type Surgery = {
  id: number; status: string; procedureName: string; patientName: string; mrn: string; roomCode: string; surgeonName: string; scheduledAt: string; anesthesiaType: string;
  allergies: string[]; team: Array<{ fullName: string; role: string; fee: string }>; trays: Array<{ code: string; name: string; expiresAt: string }>;
  checklist: Record<string, { at: string } | null | undefined>;
};
type Tray = { id: number; code: string; name: string; status: string; expiresAt?: string };
type Staff = { id: number; fullName: string; roles: string[] };
type Room = { id: number; code: string; status: string };

const CHECKLIST: Record<string, string[]> = {
  sign_in: ['identity', 'site', 'consent', 'anesthesia', 'allergies'],
  time_out: ['team', 'procedure', 'antibiotic', 'imaging'],
  sign_out: ['counts', 'specimens', 'equipment']
};
const FEE_ROLES = ['surgeon', 'assistant', 'anesthetist', 'nurse'];
const loc = () => (lang() === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB');
const when = (v: string) => new Date(v).toLocaleString(loc(), { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo' });
const clock = (v: string) => new Date(v).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Cairo' });
const todayCairo = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });

function Stage({ s, stage, open, busy, onSign }: { s: Surgery; stage: string; open: boolean; busy: boolean; onSign(): void }) {
  const t = useT();
  const signed = s.checklist[stage];
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const items = CHECKLIST[stage];
  return (
    <fieldset className="stage">
      <legend>{t(`or.stage.${stage}`)}</legend>
      {items.map((item) => (
        <label key={item}><input type="checkbox" checked={!!signed || !!checked[item]} disabled={!open} onChange={(e) => setChecked((c) => ({ ...c, [item]: e.target.checked }))} /><span>{t(`or.item.${item}`)}</span></label>
      ))}
      {signed && <p className="list-meta">{t('or.signedAt', { date: when(signed.at) })}</p>}
      {open && <button className="btn" type="button" disabled={busy || !items.every((i) => checked[i])} onClick={onSign}>{t('or.sign')}</button>}
    </fieldset>
  );
}

export function Screen() {
  const t = useT();
  const can = {
    schedule: hasRole('doctor', 'medical_director'),
    checklist: hasRole('doctor', 'medical_director', 'nurse'),
    manage: hasRole('doctor', 'medical_director'),
    sterilize: hasRole('nurse'),
    fees: hasRole('financial_director', 'general_manager')
  };
  const [day, setDay] = useState(todayCairo());
  const [current, setCurrent] = useState<Surgery | null>(null);
  const [patient, setPatient] = useState<PatientHit | null>(null);
  const [team, setTeam] = useState<Array<{ userId: string; role: string }>>([]);
  const [attach, setAttach] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const { busy, run } = useAction();

  const cases = useLoad(() => api<Surgery[]>(`/surgeries${day ? `?date=${day}` : ''}`), day);
  const trays = useLoad(() => api<Tray[]>('/cssd/trays'));
  const setup = useLoad(async () => ({
    rooms: can.schedule ? await api<Room[]>('/or/rooms') : [],
    staff: can.schedule ? await api<Staff[]>('/or/staff') : [],
    fees: can.fees ? await api<Record<string, string>>('/or/fees') : null
  }));
  const trayList = trays.data || [];
  const sterile = trayList.filter((x) => x.status === 'sterile');
  const staff = setup.data?.staff || [];
  const err = cases.error || trays.error || setup.error;

  const open = (id: number) => run(async () => { setCurrent(await api<Surgery>(`/surgeries/${id}`)); setCancelReason(''); });
  const act = (action: string, body: unknown, doneKey: string) => run(async () => {
    const s = await api<Surgery>(`/surgeries/${current!.id}/${action}`, body);
    setCurrent(s);
    await Promise.all([cases.reload(), trays.reload()]);
    toast.success(t(doneKey));
  });

  const saveSurgery = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => {
      if (!patient) throw new Error(t('or.pickPatient'));
      const s = await api<Surgery>('/surgeries', {
        patientId: patient.id, roomId: Number(f.get('room')), surgeonId: Number(f.get('surgeon')), procedureName: String(f.get('procedure')),
        scheduledAt: new Date(String(f.get('startAt'))).toISOString(), durationMin: Number(f.get('duration')), anesthesiaType: String(f.get('anesthesia')),
        team: team.map((m) => ({ userId: Number(m.userId), role: m.role }))
      });
      form.reset(); setTeam([]); setPatient(null);
      setDay(new Date(s.scheduledAt).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }));
      setCurrent(s);
      await cases.reload();
      toast.success(t('or.scheduled'));
    });
  };
  const submit = (fn: (f: FormData) => Promise<string>) => (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    void run(async () => { const k = await fn(f); toast.success(t(k)); });
  };

  const s = current;
  const scheduled = s?.status === 'scheduled';
  const stageOpen = (stage: string) => !!s && can.checklist && !s.checklist[stage] && (stage === 'sign_out' ? s.status === 'in_progress' : s.status === 'scheduled' && (stage === 'sign_in' || !!s.checklist.sign_in));

  return (
    <div className="or">
      <div className="page-header"><h1 className="page-title">{t('or.title')}</h1></div>
      {err && <p className="message error" role="alert">{err.message}</p>}
      <div className="reception-layout">
        <div className="stack">
          <section className="panel">
            <div className="h2-row"><h2>{t('or.schedule')}</h2>
              <ExportButtons title={t('or.schedule')} subtitle={day} rows={cases.data} columns={[
                { label: 'الموعد', value: (c) => when(c.scheduledAt) }, { label: 'الغرفة', value: (c) => c.roomCode }, { label: 'العملية', value: (c) => c.procedureName },
                { label: 'المريض', value: (c) => c.patientName }, { label: 'الرقم الطبي', value: (c) => c.mrn }, { label: 'الجراح', value: (c) => c.surgeonName },
                { label: 'التخدير', value: (c) => (c.anesthesiaType ? t(`or.anesthesia.${c.anesthesiaType}`) : '') }, { label: 'الحالة', value: (c) => t(`or.status.${c.status}`) }
              ]} /></div>
            <div className="field"><label htmlFor="or-day">{t('or.day')}</label><input id="or-day" type="date" value={day} onChange={(e) => setDay(e.target.value)} /></div>
            <div>{(cases.data || []).length ? cases.data!.map((c) => (
              <button key={c.id} type="button" className="case" aria-pressed={current?.id === c.id} onClick={() => void open(c.id)}>
                <div className="time">{clock(c.scheduledAt)}<div className="list-meta">{c.roomCode}</div></div>
                <div><strong>{c.procedureName}</strong><div className="list-meta">{`${c.patientName} · ${c.mrn} · ${c.surgeonName}`}</div></div>
                <span className={`status ${c.status}`}>{t(`or.status.${c.status}`)}</span>
              </button>
            )) : <p className="list-meta">{t('or.noCases')}</p>}</div>
          </section>

          {s && (
            <section className="panel">
              <h2>{`${s.procedureName} · ${t(`or.status.${s.status}`)}`}</h2>
              <p className="list-meta">{`${s.patientName} · ${s.mrn} · ${s.roomCode} · ${when(s.scheduledAt)} · ${t(`or.anesthesia.${s.anesthesiaType}`)}`}</p>
              <div>{s.allergies.map((a) => <span className="allergy-tag" key={a}>{`${t('or.allergy')}: ${a}`}</span>)}</div>
              <h3>{t('or.team')}</h3>
              {s.team.map((m, i) => <div className="list-item" key={i}><span>{`${m.fullName} · ${t(`or.role.${m.role}`)}`}</span><span className="time">{m.fee}</span></div>)}
              <h3>{t('or.trays')}</h3>
              {s.trays.length ? s.trays.map((x, i) => <div className="list-item" key={i}><span>{`${x.code} · ${x.name}`}</span><span className="list-meta">{t('or.expires', { date: when(x.expiresAt) })}</span></div>) : <p className="list-meta">{t('or.noTrays')}</p>}
              {scheduled && can.checklist && (
                <div className="field-row">
                  <div className="field"><label htmlFor="or-attach">{t('or.sterileTray')}</label>
                    <select id="or-attach" value={attach || String(sterile[0]?.id ?? '')} onChange={(e) => setAttach(e.target.value)}>{sterile.map((x) => <option key={x.id} value={x.id}>{`${x.code} · ${x.name}`}</option>)}</select></div>
                  <div className="actions"><button className="btn" type="button" disabled={busy || !sterile.length} onClick={() => void act('trays', { trayId: Number(attach || sterile[0]?.id) }, 'or.attached')}>{t('or.attach')}</button></div>
                </div>
              )}
              <h3>{t('or.checklist')}</h3>
              {Object.keys(CHECKLIST).map((stage) => (
                <Stage key={`${s.id}-${stage}-${!!s.checklist[stage]}`} s={s} stage={stage} open={stageOpen(stage)} busy={busy} onSign={() => void act('checklist', { stage, items: CHECKLIST[stage] }, 'or.signed')} />
              ))}
              <div className="actions">
                {can.manage && scheduled && <button className="btn btn-primary" type="button" disabled={busy || !(s.checklist.sign_in && s.checklist.time_out)} onClick={() => void act('start', {}, 'or.started')}>{t('or.start')}</button>}
                {can.manage && s.status === 'in_progress' && <button className="btn btn-primary" type="button" disabled={busy || !s.checklist.sign_out} onClick={() => void act('complete', {}, 'or.completed')}>{t('or.complete')}</button>}
              </div>
              {can.schedule && scheduled && (
                <div className="cancel-box">
                  <div className="field"><label htmlFor="or-cancel">{t('or.cancelReason')}</label><input id="or-cancel" maxLength={500} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} /></div>
                  <button className="btn" type="button" disabled={busy} onClick={() => { if (!cancelReason.trim()) { toast.error(t('or.cancelReasonRequired')); return; } void act('cancel', { reason: cancelReason }, 'or.cancelled'); }}>{t('or.cancel')}</button>
                </div>
              )}
            </section>
          )}

          {can.schedule && setup.data && (
            <section className="panel">
              <h2>{t('or.new')}</h2>
              <form onSubmit={saveSurgery}>
                <PatientPicker label={t('or.patientSearch')} value={patient} onChange={setPatient} />
                <div className="field"><label htmlFor="or-proc">{t('or.procedure')}</label><input id="or-proc" name="procedure" required maxLength={200} /></div>
                <div className="field-row">
                  <div className="field"><label htmlFor="or-room">{t('or.room')}</label><select id="or-room" name="room" required>{setup.data.rooms.filter((r) => r.status === 'available').map((r) => <option key={r.id} value={r.id}>{r.code}</option>)}</select></div>
                  <div className="field"><label htmlFor="or-surgeon">{t('or.role.surgeon')}</label><select id="or-surgeon" name="surgeon" required>{staff.filter((x) => x.roles.some((r) => r === 'doctor' || r === 'medical_director')).map((x) => <option key={x.id} value={x.id}>{x.fullName}</option>)}</select></div>
                </div>
                <div className="field-row">
                  <div className="field"><label htmlFor="or-start">{t('or.startAt')}</label><input id="or-start" name="startAt" type="datetime-local" required /></div>
                  <div className="field"><label htmlFor="or-dur">{t('or.duration')}</label><input id="or-dur" name="duration" type="number" min={10} max={1440} defaultValue={60} required /></div>
                </div>
                <div className="field"><label htmlFor="or-anes">{t('or.anesthesia')}</label><select id="or-anes" name="anesthesia">{['general', 'regional', 'local', 'sedation'].map((a) => <option key={a} value={a}>{t(`or.anesthesia.${a}`)}</option>)}</select></div>
                {team.map((m, i) => (
                  <div className="team-row" key={i}>
                    <div className="field"><select aria-label={t('or.member')} value={m.userId} onChange={(e) => setTeam((all) => all.map((x, j) => (j === i ? { ...x, userId: e.target.value } : x)))}>{staff.map((x) => <option key={x.id} value={x.id}>{x.fullName}</option>)}</select></div>
                    <div className="field"><select aria-label={t('or.memberRole')} value={m.role} onChange={(e) => setTeam((all) => all.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))}>{FEE_ROLES.slice(1).map((r) => <option key={r} value={r}>{t(`or.role.${r}`)}</option>)}</select></div>
                  </div>
                ))}
                <div className="actions">
                  <button className="btn" type="button" disabled={!staff.length} onClick={() => setTeam((all) => [...all, { userId: String(staff[0]?.id ?? ''), role: FEE_ROLES[1] }])}>{t('or.addMember')}</button>
                  <button className="btn btn-primary" type="submit" disabled={busy}>{t('or.save')}</button>
                </div>
              </form>
            </section>
          )}
        </div>

        <div className="stack">
          <section className="panel">
            <div className="h2-row"><h2>{t('or.cssd')}</h2>
              <ExportButtons title={t('or.cssd')} rows={trayList} columns={[
                { label: 'الكود', value: (x) => x.code }, { label: 'الاسم', value: (x) => x.name },
                { label: 'الصلاحية', value: (x) => (x.expiresAt ? when(x.expiresAt) : '') }, { label: 'الحالة', value: (x) => t(`or.tray.${x.status}`) }
              ]} /></div>
            {trayList.length ? trayList.map((x) => (
              <div className="list-item" key={x.id}>
                <div><strong>{`${x.code} · ${x.name}`}</strong>{x.expiresAt && <div className="list-meta">{t('or.expires', { date: when(x.expiresAt) })}</div>}</div>
                <span className={`status ${x.status}`}>{t(`or.tray.${x.status}`)}</span>
              </div>
            )) : <p className="list-meta">{t('or.noTrays')}</p>}
            {can.sterilize && trayList.length > 0 && (
              <form onSubmit={submit(async (f) => {
                await api(`/cssd/trays/${f.get('tray')}/cycles`, { method: f.get('method'), result: f.get('result'), validDays: Number(f.get('validDays')) });
                await trays.reload();
                return 'or.cycleSaved';
              })}>
                <h3>{t('or.newCycle')}</h3>
                <div className="field"><label htmlFor="or-ctray">{t('or.tray')}</label><select id="or-ctray" name="tray" required>{trayList.map((x) => <option key={x.id} value={x.id}>{`${x.code} · ${x.name}`}</option>)}</select></div>
                <div className="field-row">
                  <div className="field"><label htmlFor="or-method">{t('or.method')}</label><select id="or-method" name="method">{['steam', 'plasma', 'eto'].map((m) => <option key={m} value={m}>{t(`or.method.${m}`)}</option>)}</select></div>
                  <div className="field"><label htmlFor="or-result">{t('or.result')}</label><select id="or-result" name="result">{['passed', 'failed'].map((r) => <option key={r} value={r}>{t(`or.result.${r}`)}</option>)}</select></div>
                </div>
                <div className="field"><label htmlFor="or-valid">{t('or.validDays')}</label><input id="or-valid" name="validDays" type="number" min={1} max={365} required /></div>
                <button className="btn btn-primary" type="submit" disabled={busy}>{t('or.recordCycle')}</button>
              </form>
            )}
            {can.sterilize && (
              <form onSubmit={(e) => { const form = e.currentTarget; submit(async (f) => { await api('/cssd/trays', { code: f.get('code'), name: f.get('name') }); form.reset(); await trays.reload(); return 'or.traySaved'; })(e); }}>
                <h3>{t('or.newTray')}</h3>
                <div className="field-row">
                  <div className="field"><label htmlFor="or-tcode">{t('or.trayCode')}</label><input id="or-tcode" name="code" required maxLength={40} /></div>
                  <div className="field"><label htmlFor="or-tname">{t('or.trayName')}</label><input id="or-tname" name="name" required maxLength={150} /></div>
                </div>
                <button className="btn" type="submit" disabled={busy}>{t('or.addTray')}</button>
              </form>
            )}
          </section>

          {can.fees && setup.data?.fees && (
            <section className="panel">
              <h2>{t('or.fees')}</h2>
              <form onSubmit={submit(async (f) => {
                await api('/or/fees', Object.fromEntries(FEE_ROLES.map((r) => [r, String(f.get(r) || '').trim()])), { method: 'PUT' });
                return 'or.feesSaved';
              })}>
                {FEE_ROLES.map((r) => <div className="field" key={r}><label htmlFor={`fee_${r}`}>{t(`or.role.${r}`)}</label><input id={`fee_${r}`} name={r} inputMode="decimal" required defaultValue={setup.data!.fees![r] ?? '0'} /></div>)}
                <button className="btn" type="submit" disabled={busy}>{t('or.saveFees')}</button>
              </form>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
