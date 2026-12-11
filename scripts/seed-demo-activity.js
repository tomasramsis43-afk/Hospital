/**
 * Local-only demo activity: doctors, clinic schedules, patients, visits, invoices,
 * payments, clinical notes, prescriptions, appointments, ER tickets and admissions.
 *
 * It goes through the running API (not raw SQL), so every record follows the same
 * business rules, ledger postings and audit trail as real work.
 *
 *   ENABLE_DEMO_SEED=true API_URL=http://localhost:3000 ADMIN_USERNAME=admin ADMIN_PASSWORD=... \
 *     node scripts/seed-demo-activity.js
 *
 * Demo staff accounts (reception1, cashier1, nurse1, nurse2, dr.*) use DEMO_PASSWORD
 * (default Demo#Hospital2026). Run `npm run db:seed` first. Safe to run twice: doctors and patients are matched by
 * name / national ID; visits and invoices are added again on each run.
 * Never run this against production.
 */
require('dotenv').config();
const crypto = require('crypto');

if (process.env.NODE_ENV === 'production') {
  console.log('Skipping demo activity in production.');
  process.exit(0);
}
if (process.env.ENABLE_DEMO_SEED !== 'true') {
  console.error('Demo activity is disabled. Set ENABLE_DEMO_SEED=true in a non-production environment only.');
  process.exit(1);
}

const BASE = (process.env.API_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '') + '/api';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'Demo#Hospital2026';
let token = '';

async function login(username, password) {
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password })
  });
  if (!res.ok) throw new Error(`login ${username} failed: ${res.status} ${await res.text()}`);
  return (await res.json()).token;
}

// Run fn as another account, then switch back
async function as(tok, fn) {
  const prev = token;
  token = tok;
  try { return await fn(); } finally { token = prev; }
}

async function api(path, body, { method } = {}) {
  const res = await fetch(BASE + path, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'idempotency-key': crypto.randomUUID()
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && (data.message || data.error?.message)) || text;
    const err = new Error(`${method || (body === undefined ? 'GET' : 'POST')} ${path} → ${res.status}: ${String(msg).slice(0, 300)}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const list = (x) => (Array.isArray(x) ? x : x?.items || x?.rows || x?.data || []);
const pick = (arr, i) => arr[i % arr.length];
const soft = async (label, fn) => {
  try { return await fn(); } catch (e) { console.warn(`  ! ${label}: ${e.message}`); return null; }
};

const DOCTORS = [
  { fullName: 'د. أحمد سامي عبد الله', specialties: ['باطنة'], room: '101' },
  { fullName: 'د. منى إبراهيم فؤاد', specialties: ['أطفال'], room: '102' },
  { fullName: 'د. خالد محمود رضوان', specialties: ['عظام'], room: '103' },
  { fullName: 'د. سارة يوسف حلمي', specialties: ['نساء وتوليد'], room: '104' },
  { fullName: 'د. عمرو طارق الشناوي', specialties: ['عام', 'طوارئ'], room: '105' }
];

// Egyptian national IDs: century(2/3) yymmdd governorate(2) serial(3) gender(1, odd = male) check(1)
const PATIENTS = [
  ['محمود علي حسن', '01001234501', '28503150101231', 'شبرا، القاهرة', 'O+', ['بنسلين']],
  ['فاطمة السيد عبد الرحمن', '01112345602', '29007220102342', 'مدينة نصر، القاهرة', 'A+', []],
  ['يوسف أحمد كمال', '01223456703', '31504100103451', 'المعادي، القاهرة', 'B+', []],
  ['نور الهدى محمد', '01534567804', '29811050104562', 'الدقي، الجيزة', 'AB+', ['أسبرين']],
  ['إبراهيم فتحي سليمان', '01045678905', '26702280105671', 'حلوان، القاهرة', 'A-', []],
  ['هدى عادل منصور', '01156789006', '29209120106782', 'الهرم، الجيزة', 'O-', ['السلفا']],
  ['كريم وليد عثمان', '01267890107', '30106300107891', 'مصر الجديدة، القاهرة', 'B-', []],
  ['سلمى طارق فهمي', '01578901208', '31912010108902', 'المهندسين، الجيزة', 'A+', []],
  ['حسن مصطفى زكي', '01089012309', '25808080109011', 'العباسية، القاهرة', 'O+', ['اللاتكس']],
  ['منة الله رامي', '01190123410', '30403170110122', 'التجمع الخامس، القاهرة', 'B+', []],
  ['عبد الله شريف نبيل', '01201234511', '29505250111231', 'فيصل، الجيزة', 'AB-', []],
  ['ريم أشرف جمال', '01512345612', '28710190112342', 'الزمالك، القاهرة', 'A+', []]
];

// Chronic conditions, current medicines and an emergency contact for some of the files.
const PROFILES = {
  'محمود علي حسن': { chronicConditions: ['ارتفاع ضغط الدم'], currentMedications: ['Amlodipine 5 mg مرة يومياً'], emergencyContactName: 'سعاد محمود', emergencyContactPhone: '01001234599', emergencyContactRelation: 'زوجة' },
  'إبراهيم فتحي سليمان': { chronicConditions: ['سكر النوع الثاني', 'ارتفاع ضغط الدم'], currentMedications: ['Metformin 1000 mg مرتين يومياً', 'Lisinopril 10 mg'], emergencyContactName: 'فتحي إبراهيم', emergencyContactPhone: '01045678999', emergencyContactRelation: 'ابن' },
  'حسن مصطفى زكي': { chronicConditions: ['ربو شعبي'], currentMedications: ['Salbutamol بخاخ عند اللزوم'] },
  'ريم أشرف جمال': { chronicConditions: ['قصور الغدة الدرقية'], currentMedications: ['Levothyroxine 50 mcg'], emergencyContactName: 'أشرف جمال', emergencyContactPhone: '01512345699', emergencyContactRelation: 'أب' }
};
const VITALS = [
  { bpSys: 128, bpDia: 82, pulse: 84, temp: 37.9, spo2: 97, weightKg: 78 },
  { bpSys: 150, bpDia: 95, pulse: 92, temp: 37.1, spo2: 98, weightKg: 91 },
  { bpSys: 118, bpDia: 76, pulse: 76, temp: 38.4, spo2: 96, weightKg: 64 },
  { bpSys: 135, bpDia: 88, pulse: 88, temp: 36.9, spo2: 95, glucose: 212 }
];

const NOTES = [
  { chiefComplaint: 'صداع وارتفاع في الحرارة منذ يومين', examination: 'حرارة 38.4، الحلق محتقن، الصدر سليم', diagnosis: ['J02.9 التهاب البلعوم الحاد'], plan: 'مضاد حيوي 5 أيام، خافض حرارة، سوائل وراحة، متابعة بعد أسبوع' },
  { chiefComplaint: 'ألم أسفل الظهر بعد حمل شيء ثقيل', examination: 'شد عضلي بالمنطقة القطنية، لا علامات عصبية', diagnosis: ['M54.5 ألم أسفل الظهر'], plan: 'مسكن ومرخي عضلات، كمادات دافئة، تجنب حمل الأثقال' },
  { chiefComplaint: 'متابعة ضغط الدم', examination: 'ضغط 150/95، النبض 82 منتظم', diagnosis: ['I10 ارتفاع ضغط الدم الأساسي'], plan: 'ضبط جرعة دواء الضغط، تقليل الملح، قياس يومي بالمنزل' },
  { chiefComplaint: 'سعال وكحة ليلية لطفل', examination: 'أزيز خفيف بالصدر، تشبع الأكسجين 97%', diagnosis: ['J20.9 التهاب الشعب الهوائية الحاد'], plan: 'موسع شعب بالبخار، شراب للكحة، متابعة بعد 3 أيام' },
  { chiefComplaint: 'متابعة حمل الشهر السادس', examination: 'ضغط 110/70، نبض الجنين منتظم', diagnosis: ['Z34.9 متابعة حمل طبيعي'], plan: 'حديد وكالسيوم، سونار بعد 4 أسابيع، تحليل سكر صائم', femaleOnly: true }
];

const RX = [
  [{ drugName: 'Amoxicillin 500mg', genericName: 'amoxicillin', strengthMg: 500, timesPerDay: 3, durationDays: 5, quantity: 15, route: 'oral', instructions: 'بعد الأكل' },
    { drugName: 'Paracetamol 500mg', genericName: 'paracetamol', strengthMg: 500, timesPerDay: 3, durationDays: 3, quantity: 9, route: 'oral', instructions: 'عند اللزوم' }],
  [{ drugName: 'Diclofenac 50mg', genericName: 'diclofenac', strengthMg: 50, timesPerDay: 2, durationDays: 5, quantity: 10, route: 'oral', instructions: 'بعد الأكل' }],
  [{ drugName: 'Amlodipine 5mg', genericName: 'amlodipine', strengthMg: 5, timesPerDay: 1, durationDays: 30, quantity: 30, route: 'oral', instructions: 'صباحاً' }],
  [{ drugName: 'Salbutamol Nebuliser', genericName: 'salbutamol', timesPerDay: 3, durationDays: 3, quantity: 1, route: 'inhaled', instructions: 'جلسة بخار' }],
  [{ drugName: 'Ferrous sulphate 200mg', genericName: 'ferrous sulphate', strengthMg: 200, timesPerDay: 1, durationDays: 30, quantity: 30, route: 'oral', instructions: 'على معدة فارغة' }]
];

async function ensureDoctors() {
  const existing = list(await api('/hr/employees'));
  const out = [];
  for (const d of DOCTORS) {
    let emp = existing.find((e) => (e.fullName || e.full_name) === d.fullName);
    if (!emp) {
      emp = await api('/hr/employees', { fullName: d.fullName, isDoctor: true, staffCategory: 'doctor', specialties: d.specialties, department: 'العيادات الخارجية', jobTitle: 'استشاري', baseSalary: 15000 });
      console.log('  + doctor', d.fullName);
    }
    const username = `dr${DOCTORS.indexOf(d) + 1}`;
    if (!(emp.userId || emp.user_id)) {
      await soft(`account ${username}`, () => api(`/hr/employees/${emp.id}/account`, { username, password: DEMO_PASSWORD, roles: ['doctor'] }));
    }
    out.push({ ...d, employeeId: emp.id, username });
  }
  return out;
}

const STAFF = [
  ['reception1', 'موظف استقبال تجريبي', ['reception']],
  ['cashier1', 'أمين خزنة تجريبي', ['cashier']],
  ['nurse1', 'ممرضة تجريبية', ['nurse']],
  ['nurse2', 'ممرض الوردية المسائية', ['nurse']],
  ['lab1', 'فني معمل تجريبي', ['lab_tech']]
];

async function ensureStaff() {
  const users = list(await api('/users'));
  for (const [username, fullName, roles] of STAFF) {
    if (users.some((u) => u.username === username)) continue;
    await soft(`user ${username}`, () => api('/users', { username, password: DEMO_PASSWORD, fullName, roles }));
    console.log('  + user', username);
  }
}

async function ensureSchedules(doctors) {
  const existing = list(await api('/clinic-schedules'));
  let added = 0;
  for (const d of doctors) {
    for (const weekday of [1, 2, 3, 4, 5, 6, 7]) {
      const has = existing.some((s) => Number(s.doctorEmployeeId ?? s.doctor_employee_id) === Number(d.employeeId) && Number(s.weekday) === weekday);
      if (has) continue;
      const ok = await soft(`schedule ${d.fullName} ${weekday}`, () => api('/clinic-schedules', {
        doctorEmployeeId: d.employeeId, specialty: d.specialties[0], clinicName: `عيادة ${d.specialties[0]}`,
        room: d.room, weekday, startTime: '09:00', endTime: '21:00', slotMinutes: 15
      }));
      if (ok) added += 1;
    }
  }
  console.log(`  schedules added: ${added}`);
}

async function ensurePatients() {
  const out = [];
  for (const [fullName, phone, nationalId, address, bloodType, allergies] of PATIENTS) {
    const found = list(await api(`/patients?phone=${encodeURIComponent(phone)}`)).find((p) => (p.fullName || p.full_name) === fullName);
    if (found) { out.push(found); continue; }
    const p = await soft(`patient ${fullName}`, () => api('/patients', { fullName, phone, nationalId, address, bloodType, allergies, ...(PROFILES[fullName] || {}), confirmNotDuplicate: true }));
    if (p) out.push(p);
  }
  console.log(`  patients ready: ${out.length}`);
  return out;
}

async function ensureShift() {
  const cur = await api('/shifts/current');
  if (cur?.shift) return cur.shift;
  return api('/shifts/open', { countedBalance: String(cur?.drawerBalance ?? 0), varianceReason: 'بيانات تجريبية' });
}

async function clinicServices() {
  const svc = list(await api('/services?category=clinic'));
  return svc.filter((s) => s.category === 'clinic');
}

async function main() {
  token = await login(process.env.ADMIN_USERNAME || 'admin', process.env.ADMIN_PASSWORD);

  // Patient messages on WhatsApp, so bookings below queue confirmations and reminders. The server's default
  // provider (MESSAGING_PROVIDER unset = log) only records them: a demo never texts anyone.
  await soft('messaging on', async () => {
    const features = (await api('/settings')).find((r) => r.key === 'features')?.value || {};
    await api('/settings/features', { ...features, whatsapp: true }, { method: 'PUT' });
  });

  console.log('Staff accounts');
  await ensureStaff();
  console.log('Doctors and schedules');
  const doctors = await ensureDoctors();
  const reception = await login('reception1', DEMO_PASSWORD);
  const cashier = await login('cashier1', DEMO_PASSWORD);
  const nurse = await login('nurse1', DEMO_PASSWORD);
  const doctorTokens = {};
  for (const d of doctors) doctorTokens[d.username] = await soft(`login ${d.username}`, () => login(d.username, DEMO_PASSWORD));
  await ensureSchedules(doctors);

  console.log('Patients');
  const patients = await as(reception, ensurePatients);

  console.log('Clinic visits');
  await as(cashier, ensureShift);
  const services = await clinicServices();
  const visits = [];
  for (let i = 0; i < patients.length; i += 1) {
    const p = patients[i];
    const d = pick(doctors, i);
    const spec = d.specialties[0];
    const svc = services.find((s) => s.specialty === spec && (s.visitKind || s.visit_kind || 'exam') === 'exam') || services[0];
    if (!svc) { console.warn('  ! no clinic service'); break; }
    const inv = await soft(`invoice ${p.fullName}`, () => as(reception, () => api('/invoices', {
      patientId: p.id, doctorEmployeeId: d.employeeId, specialty: spec, items: [{ serviceId: svc.id, quantity: 1 }]
    })));
    if (!inv) continue;
    // leave the last three waiting at the cashier so the inbox is not empty
    if (i >= patients.length - 3) continue;
    const approved = await soft('approve', () => as(cashier, () => api(`/invoices/${inv.id}/approve`, {})));
    if (!approved) continue;
    const paid = await soft('pay', () => as(cashier, () => api(`/invoices/${inv.id}/pay`, { amount: String(approved.total ?? inv.total), method: i % 4 === 3 ? 'card' : 'cash', bookReceiptNumber: `DEMO-${1000 + i}` })));
    const full = await soft('invoice detail', () => api(`/invoices/${inv.id}`));
    const visitId = full?.visitId ?? paid?.visitId ?? inv.visitId;
    if (visitId) visits.push({ visitId, patient: p, doctor: d, i });
  }
  console.log(`  visits paid: ${visits.length}`);

  console.log('Clinical notes, orders and prescriptions');
  // the first half are already seen by the doctor; the rest stay in the waiting list
  const seen = visits.slice(0, Math.ceil(visits.length / 2));
  for (const v of seen) {
    const fits = NOTES.filter((n) => !n.femaleOnly || v.patient.gender === 'female');
    const { femaleOnly: _f, ...note } = pick(fits, v.i);
    const dt = doctorTokens[v.doctor.username];
    if (!dt) continue;
    await as(dt, async () => {
    await soft('vitals', () => api(`/visits/${v.visitId}/vitals`, pick(VITALS, v.i)));
    await soft('note', () => api('/emr/notes', { visitId: v.visitId, specialty: v.doctor.specialties[0], ...note }));
    await soft('rx', () => api('/prescriptions', { patientId: v.patient.id, visitId: v.visitId, items: pick(RX, v.i), overrideReason: 'بيانات تجريبية' }));
    if (v.i % 2 === 0) {
      await soft('lab order', () => api('/emr/orders', { visitId: v.visitId, orderType: 'lab', priority: 'normal', items: [{ name: 'CBC صورة دم كاملة' }, { name: 'سكر صائم' }] }));
    }
    await soft('complete', () => api(`/visits/${v.visitId}/complete`, {}));
    });
  }

  console.log('Appointments');
  const now = new Date();
  for (let k = 0; k < 6; k += 1) {
    const p = pick(patients, k + 2);
    const d = pick(doctors, k);
    const at = new Date(now);
    at.setDate(at.getDate() + 1 + (k % 3));
    at.setHours(10 + k, 0, 0, 0);
    await soft('appointment', () => as(reception, () => api('/appointments', { patientId: p.id, specialty: d.specialties[0], doctorEmployeeId: d.employeeId, scheduledAt: at.toISOString(), durationMin: 15 })));
  }

  console.log('Emergency');
  for (const [k, complaint] of ['ألم شديد بالصدر منذ ساعة', 'جرح قطعي باليد', 'ضيق تنفس وارتفاع حرارة'].entries()) {
    const p = pick(patients, k + 5);
    await soft('er ticket', () => api('/er/tickets', { patientId: p.id, complaint, triageLevel: [2, 4, 3][k], vitals: { bp: ['150/95', '120/80', '130/85'][k], hr: [104, 82, 96][k], temp: [37, 36.8, 38.6][k], spo2: [95, 99, 93][k] } }));
  }

  console.log('Admissions');
  const beds = list(await api('/beds')).filter((b) => b.status === 'available');
  const admitted = [];
  for (let k = 0; k < Math.min(3, beds.length); k += 1) {
    const p = pick(patients, k);
    const adm = await soft('admission', () => api('/admissions', { patientId: p.id, bedId: beds[k].id, diagnosis: ['التهاب رئوي', 'كسر بعظمة الفخذ', 'ارتفاع سكر الدم'][k], admissionSource: 'clinic' }));
    if (adm?.id) {
      await soft('nursing note', () => as(nurse, () => api(`/admissions/${adm.id}/notes`, { note: 'المريض مستقر، تم إعطاء العلاج في موعده', vitals: { bp: '125/80', hr: 84, temp: 37.2, spo2: 97 } })));
      admitted.push(adm.id);
    }
  }
  // nurse1 hands the morning shift over; nurse2 can receive it on the ward screen
  const existing = await as(nurse, () => api('/handovers?limit=1')).catch(() => []);
  if (admitted.length && !list(existing).length) {
    const notes = ['حرارة 38.1 صباحاً، أُعطي خافض حرارة، متابعة كل 4 ساعات', 'ألم مسيطر عليه بالمسكن، ممنوع الحركة بدون مساعدة', 'سكر صائم 240، جرعة الأنسولين القادمة 8 مساءً'];
    await soft('handover', () => as(nurse, () => api('/handovers', {
      shift: 'day', summary: 'القسم هادئ، لا حالات طارئة. سرير S-02 يحتاج تنظيفاً بعد الخروج.',
      items: admitted.map((id, i) => ({ admissionId: id, status: i === 0 || i === 2 ? 'watch' : 'stable', note: notes[i] || '' }))
    })));
  }

  console.log('Demo activity complete');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
