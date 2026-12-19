const { z } = require('zod');
const { AppError, ErrorCodes } = require('../core/errors/AppError');

const optional = (schema) => z.preprocess((v) => (v === '' || v === null ? undefined : v), schema.optional());
const text = (max) => z.string().trim().min(1).max(max);
const latinDigits = (v) => (typeof v === 'string'
  ? v.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf)).replace(/[\s-]/g, '')
  : v);
// Money is a decimal string with at most two places; numbers are stringified, never rounded
const money = z.preprocess((v) => (typeof v === 'number' ? String(v) : v),
  z.string().regex(/^\d{1,12}(\.\d{1,2})?$/).refine((v) => /[1-9]/.test(v)));
const moneyOrZero = z.preprocess((v) => (typeof v === 'number' ? String(v) : v),
  z.string().regex(/^\d{1,12}(\.\d{1,2})?$/));
const method = z.enum(['cash', 'card', 'transfer']);
// An invoice may also be paid from, or refunded back to, the patient's advance (F-REV-07).
const invoiceMethod = z.enum(['cash', 'card', 'transfer', 'deposit']);
const id = z.coerce.number().int().positive().max(2147483647);
const BED_UNIT_TYPES = ['inpatient', 'icu', 'intermediate', 'nursery', 'dialysis'];
const invoiceItem = z.object({
  serviceId: id,
  quantity: z.coerce.number().int().min(1).max(1000).default(1),
  // unitPrice: variable and open-price services only; doctor and note: open-price only (the server re-checks)
  unitPrice: optional(money),
  priceDoctor: optional(z.string().regex(/^(user|employee):\d+$/)),
  priceNote: optional(text(300)),
  // Who performs the line (procedures): a doctor's login account or an HR doctor, and his specialty
  doctorEmployeeId: optional(id),
  doctorId: optional(id),
  doctorSpecialty: optional(text(50)),
  doctorWaived: z.boolean().optional(),
  // Whose revenue the line is: the doctor earns his share ('doctor', default) or the administration keeps it all.
  revenueTo: z.enum(['doctor', 'hospital']).optional()
}).refine((d) => !(d.doctorId && d.doctorEmployeeId), { message: 'اختر طبيبًا واحدًا لكل بند', path: ['doctorId'] });
const clearable = (schema) => z.union([z.literal(''), schema]).optional();
const roles = z.array(z.string().max(40)).max(10);

const cashCounts = z.record(z.string().max(6), z.coerce.number().int().min(0).max(100000));

const labTests = z.array(z.object({
  code: optional(text(40)),
  name: text(200),
  value: text(200),
  unit: optional(text(40)),
  referenceRange: optional(text(80)),
  flag: z.enum(['normal', 'low', 'high', 'abnormal', 'critical']).default('normal')
})).min(1).max(100);

// Patient registration: an Egyptian mobile is 11 digits, a national ID 14 digits.
const mobile11 = z.preprocess(latinDigits, z.string().trim().regex(/^[0-9]{11}$/, 'رقم الموبايل لازم يكون 11 رقم'));
const nationalId14 = z.preprocess(latinDigits, z.string().trim().regex(/^[0-9]{14}$/, 'الرقم القومي لازم يكون 14 رقم'));

const schemas = {
  onlineBooking: z.object({
    fullName: text(200),
    phone: z.preprocess(latinDigits, z.string().regex(/^\+?[0-9]{7,19}$/)),
    specialty: text(50),
    nationalId: optional(text(20)),
    preferredAt: optional(z.iso.datetime({ offset: true })),
    notes: optional(text(500)),
    branchId: id.default(1)
  }),
  login: z.object({ username: text(50), password: z.string().min(1).max(200) }),
  changePassword: z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) }),
  pharmacySale: z.object({
    items: z.array(z.object({
      itemId: optional(id),
      sku: optional(text(60)),
      quantity: z.coerce.number().positive().max(100000),
      unitPrice: optional(moneyOrZero),
      prescriptionItemId: optional(id)
    })).min(1).max(200),
    patientId: optional(id),
    customerName: optional(text(200)),
    discount: optional(moneyOrZero),
    discountReason: optional(text(300)),
    approvalUsername: optional(text(50)),
    approvalPassword: optional(z.string().min(1).max(200)), approvalCode: z.string().trim().max(20).optional(),
    paymentMethod: z.enum(['cash', 'card', 'transfer', 'credit']).default('cash'),
    paidAmount: optional(moneyOrZero),
    notes: optional(text(500))
  }),
  pharmacyVoid: z.object({ reason: text(500) }),
  pharmacyCollect: z.object({
    amount: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,12}(\.\d{1,2})?$/)),
    method: z.enum(['cash', 'card', 'transfer']).default('cash'),
    notes: optional(text(1000))
  }),
  user: z.object({
    username: text(50),
    password: z.string().min(12).max(200),
    fullName: text(150),
    roles: roles.default([]),
    branchId: id.default(1),
    specialties: z.array(text(50)).max(20).default([])
  }),
  userUpdate: z.object({
    fullName: optional(text(150)),
    password: optional(z.string().min(12).max(200)),
    roles: optional(roles),
    branchId: optional(id),
    specialties: optional(z.array(text(50)).max(20))
  }),
  breakGlass: z.object({
    reason: text(1000).refine((v) => v.length >= 10, 'سبب الوصول يجب أن يكون واضحاً'),
    dataScope: optional(text(120))
  }),
  breakGlassReview: z.object({ note: optional(text(1000)) }),
  approvalWorkflow: z.object({
    code: text(80).transform((v) => v.toUpperCase()), nameAr: text(180), entityType: text(80),
    steps: z.array(z.object({ nameAr: text(180), requiredRoleCode: optional(text(60)), requiredPermissionCode: optional(text(100)),
      minAmount: optional(moneyOrZero), maxAmount: optional(moneyOrZero) })).min(1).max(20)
  }),
  approvalRequest: z.object({ workflowCode: text(80), entityType: text(80), entityId: z.union([z.string().min(1).max(80), z.number().int().positive()]),
    amount: optional(moneyOrZero), payload: z.record(z.string(), z.unknown()).default({}) }),
  approvalAction: z.object({ action: z.enum(['approve', 'reject', 'return', 'cancel']), note: optional(text(1000)) }),
  patient: z.object({
    fullName: text(200),
    phone: mobile11,
    nationalId: optional(nationalId14),
    dateOfBirth: optional(z.iso.date()),
    gender: optional(z.enum(['male', 'female'])),
    address: optional(text(500)),
    bloodType: optional(z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'])),
    allergies: z.array(text(100)).max(30).default([]),
    chronicConditions: z.array(text(120)).max(30).default([]),
    currentMedications: z.array(text(160)).max(40).default([]),
    emergencyContactName: optional(text(160)),
    emergencyContactPhone: optional(z.preprocess(latinDigits, z.string().regex(/^\+?[0-9]{7,19}$/))),
    emergencyContactRelation: optional(text(60)),
    confirmNotDuplicate: z.boolean().default(false)
  }),
  patientUpdate: z.object({
    fullName: text(200).optional(),
    phone: mobile11.optional(),
    nationalId: clearable(nationalId14),
    dateOfBirth: clearable(z.iso.date()),
    gender: clearable(z.enum(['male', 'female'])),
    address: clearable(text(500)),
    bloodType: clearable(z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'])),
    allergies: z.array(text(100)).max(30).optional(),
    chronicConditions: z.array(text(120)).max(30).optional(),
    currentMedications: z.array(text(160)).max(40).optional(),
    emergencyContactName: clearable(text(160)),
    emergencyContactPhone: clearable(z.preprocess(latinDigits, z.string().regex(/^\+?[0-9]{7,19}$/))),
    emergencyContactRelation: clearable(text(60))
  }).refine((o) => Object.keys(o).length > 0),
  visit: z.object({
    patientId: id,
    specialty: optional(text(50)),
    doctorId: optional(id),
    doctorEmployeeId: optional(id),
    visitType: optional(z.enum(['clinic', 'emergency', 'followup'])),
    notes: optional(text(2000))
  }).refine((o) => !(o.doctorId && o.doctorEmployeeId), { message: 'اختر طبيبًا واحدًا فقط' }),
  callNext: z.object({ specialty: text(50) }),
  appointment: z.object({
    patientId: id,
    specialty: text(50),
    doctorId: optional(id),
    doctorEmployeeId: optional(id),
    scheduledAt: z.iso.datetime({ offset: true }),
    durationMin: z.coerce.number().int().min(5).max(240).default(15),
    notes: optional(text(1000))
  }).refine((o) => !(o.doctorId && o.doctorEmployeeId), { message: 'اختر طبيبًا واحدًا فقط' }),
  appointmentUpdate: z.object({
    specialty: optional(text(50)),
    doctorId: z.union([z.literal(''), z.null(), id]).optional(),
    doctorEmployeeId: z.union([z.literal(''), z.null(), id]).optional(),
    scheduledAt: optional(z.iso.datetime({ offset: true })),
    durationMin: optional(z.coerce.number().int().min(5).max(240)),
    notes: z.union([z.literal(''), text(1000)]).optional()
  }).refine((o) => !(o.doctorId && o.doctorEmployeeId), { message: 'اختر طبيبًا واحدًا فقط' }),
  appointmentCancel: z.object({ reason: text(300) }),
  specialtyCreate: z.object({
    nameAr: text(50),
    nameEn: optional(text(120)),
    sortOrder: z.coerce.number().int().min(0).max(32000).optional()
  }),
  specialtyUpdate: z.object({
    nameEn: z.union([z.literal(''), text(120), z.null()]).optional(),
    sortOrder: z.coerce.number().int().min(0).max(32000).optional(),
    isActive: z.boolean().optional()
  }).refine((o) => Object.keys(o).length > 0, { message: 'لا يوجد ما يُحدَّث' }),
  specialtyAlias: z.object({ alias: text(120) }),
  clinicSchedule: z.object({
    doctorId: optional(id),
    doctorEmployeeId: optional(id),
    specialty: text(50),
    clinicName: optional(text(120)),
    room: optional(text(40)),
    weekday: z.coerce.number().int().min(1).max(7),
    startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    slotMinutes: z.coerce.number().int().min(5).max(240).default(15)
  }).refine((o) => Boolean(o.doctorId) !== Boolean(o.doctorEmployeeId), { message: 'اختر طبيبًا واحدًا فقط' }),
  clinicScheduleUpdate: z.object({
    specialty: optional(text(50)),
    clinicName: z.union([z.literal(''), text(120)]).optional(),
    room: z.union([z.literal(''), text(40)]).optional(),
    weekday: optional(z.coerce.number().int().min(1).max(7)),
    startTime: optional(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)),
    endTime: optional(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)),
    slotMinutes: optional(z.coerce.number().int().min(5).max(240)),
    isActive: z.boolean().optional()
  }),
  clinicAbsence: z.object({
    scheduleId: id,
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reason: optional(text(300)),
    coveringDoctorId: optional(id)
  }),
  clinicCover: z.object({ coveringDoctorId: id }),
  clinicCoverToday: z.object({ scheduleId: id, coveringDoctorId: id, reason: text(300) }),
  patientMerge: z.object({ sourceId: id, targetId: id, reason: text(500) }),
  invoice: z.object({
    visitId: optional(id),
    patientId: optional(id),
    specialty: optional(text(50)),
    doctorId: optional(id),
    doctorEmployeeId: optional(id),
    // Contract for this invoice only; null = no contract. Omitted = the visit's/patient's contract.
    contractId: id.nullable().optional(),
    items: z.array(invoiceItem).min(1).max(100),
    discountPercent: z.coerce.number().min(0).max(100).default(0),
    discountReason: optional(text(300)),
    approvalUsername: optional(text(50)),
    approvalPassword: z.string().max(200).optional(), approvalCode: z.string().trim().max(20).optional(),
    priceApprovalUsername: optional(text(50)),
    priceApprovalPassword: z.string().max(200).optional(),
    priceApprovalCode: z.string().trim().max(20).optional(),
    // Patient came on behalf of a doctor or an employee: the invoice is charged to them, not the patient.
    referral: z.object({ kind: z.enum(['doctor', 'employee']), employeeId: id }).nullable().optional()
  }).refine((d) => d.visitId || d.patientId, { message: 'patientId or visitId required', path: ['patientId'] })
    .refine((d) => !(d.doctorId && d.doctorEmployeeId), { message: 'اختر طبيبًا واحدًا فقط' }),
  invoiceEdit: z.object({
    items: z.array(invoiceItem).min(1).max(100),
    discountPercent: z.coerce.number().min(0).max(100).default(0),
    discountReason: optional(text(300)),
    approvalUsername: optional(text(50)),
    approvalPassword: z.string().max(200).optional(), approvalCode: z.string().trim().max(20).optional(),
    priceApprovalUsername: optional(text(50)),
    priceApprovalPassword: z.string().max(200).optional(),
    priceApprovalCode: z.string().trim().max(20).optional()
  }),
  serviceCreate: z.object({
    code: optional(text(40).transform((v) => v.toUpperCase())), nameAr: text(160), nameEn: optional(text(160)),
    category: z.enum(['clinic','dental','emergency','lab','radiology','pharmacy','inpatient','intermediate','icu','nursery','dialysis','procedure','other','room','nursing']),
    price: moneyOrZero, specialty: optional(text(50)), visitKind: optional(z.enum(['exam', 'consultation'])),
    vatRate: z.number().min(0).max(100).optional(), priceVariable: z.boolean().optional()
  }),
  clinicGeneral: z.object({ exam: optional(moneyOrZero), consultation: optional(moneyOrZero), applyToAll: z.boolean().optional(), reason: text(300) }),
  clinicException: z.object({ specialty: text(50), visitKind: z.enum(['exam', 'consultation']), price: moneyOrZero, reason: text(300) }),
  servicePrice: z.object({ price: moneyOrZero, reason: text(300) }),
  serviceBulkPrice: z.object({
    specialtyCode: optional(text(50)), category: optional(text(30)), percent: z.coerce.number(),
    roundTo: z.coerce.number().optional(), reason: optional(text(300)), apply: z.boolean().optional()
  }),
  serviceDoctorShare: z.object({
    type: z.enum(['percent', 'fixed', 'none']), value: z.coerce.number().min(0).max(1000000).default(0), reason: text(300)
  }).refine((d) => d.type !== 'percent' || d.value <= 100, { message: 'النسبة لا تزيد عن 100%', path: ['value'] }),
  serviceOpenPricing: z.object({ priceMode: z.enum(['fixed', 'variable', 'open']), minPrice: optional(money), maxPrice: optional(money), reason: text(300) }),
  payrollAdjustment: z.object({
    employeeId: id,
    year: z.coerce.number().int().min(2020).max(2100),
    month: z.coerce.number().int().min(1).max(12),
    kind: z.enum(['allowance', 'bonus', 'overtime', 'penalty']),
    amount: money,
    note: optional(text(300))
  }),
  employeeLoan: z.object({
    employeeId: id,
    kind: z.enum(['advance', 'loan']),
    principal: money,
    installments: z.coerce.number().int().min(1).max(60).optional(),
    startYear: z.coerce.number().int().min(2020).max(2100),
    startMonth: z.coerce.number().int().min(1).max(12),
    reason: optional(text(300))
  }),
  loanDecision: z.object({ decision: z.enum(['approve', 'reject']), note: optional(text(300)) }),
  loanDisburse: z.object({ method: z.enum(['cash', 'bank']) }),
  serviceVat: z.object({ vatRate: z.number().min(0).max(100), reason: text(300) }),
  payment: z.object({ amount: money, method: invoiceMethod, bookReceiptNumber: optional(text(60)) }),
  patientDeposit: z.object({ amount: money, method: method.default('cash'), bookReceiptNumber: text(60) }),
  patientDepositRefund: z.object({
    amount: money, method: method.default('cash'), reason: text(500),
    approvalUsername: optional(text(50)), approvalPassword: optional(z.string().min(1).max(200)), approvalCode: z.string().trim().max(20).optional()
  }),
  withholdingRemit: z.object({
    accountCode: z.enum(['2420', '2430']), amount: money, method: z.enum(['bank', 'cash']).default('bank'), reference: text(100),
    periodYear: optional(z.coerce.number().int().min(2000).max(2100)), periodMonth: optional(z.coerce.number().int().min(1).max(12))
  }),
  journalReverse: z.object({ reason: text(500) }),
  claimStatus: z.object({
    status: z.enum(['draft', 'submitted', 'paid', 'rejected']),
    receivedAmount: optional(moneyOrZero),
    reason: optional(text(500))
  }),
  // Manual journal: unknown keys (referenceType, referenceId) are dropped, see ledger.postJournal.
  manualJournal: z.object({
    description: optional(text(500)),
    entryDate: optional(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
    lines: z.array(z.object({
      accountCode: z.string().trim().min(1).max(20),
      debit: optional(moneyOrZero),
      credit: optional(moneyOrZero),
      memo: optional(text(300))
    })).min(2).max(100)
  }),
  returnInvoice: z.object({ reason: text(500) }),
  cancelRequest: z.object({ reason: text(500), amount: optional(money), itemId: optional(z.coerce.number().int().positive()) }),
  cancelApprove: z.object({
    note: optional(text(500)), refundMethod: optional(invoiceMethod), originalReceiptReturned: z.boolean().optional(),
    approvalUsername: optional(text(50)), approvalPassword: optional(z.string().min(1).max(200)), approvalCode: z.string().trim().max(20).optional()
  }),
  cancelReject: z.object({ note: text(500) }),
  // New flow: count the cash physically received from the previous shift.
  // openingBalance remains accepted as a legacy alias for older clients.
  shiftOpen: z.object({
    countedBalance: optional(moneyOrZero), openingBalance: optional(moneyOrZero),
    counts: optional(cashCounts), varianceReason: optional(text(500)),
    drawer: optional(z.enum(['treasury', 'pharmacy']))
  })
    .refine((v) => v.countedBalance !== undefined || v.openingBalance !== undefined,
      { message: 'أدخل المبلغ الفعلي المستلم والمعدود' }),
  shiftClose: z.object({ closingBalance: moneyOrZero, counts: optional(cashCounts), varianceReason: optional(text(500)) }),
  shiftHandover: z.object({ countedBalance: moneyOrZero, counts: optional(cashCounts), varianceReason: optional(text(500)) }),
  shiftReceive: z.object({ countedBalance: moneyOrZero, counts: optional(cashCounts), varianceReason: optional(text(500)) }),
  cashDeposit: z.object({
    amount: money, destination: z.enum(['bank', 'main_safe']), slipNumber: text(60), notes: optional(text(500))
  }),
  treasurySettings: z.object({
    drawerMax: z.coerce.number().min(0).max(1000000000), directorApprovalAbove: z.coerce.number().min(0).max(1000000000)
  }),
  cashboxIncomeItem: z.object({
    nameAr: text(120),
    accountCode: optional(text(20)),
    active: z.boolean().optional()
  }),
  cashboxReceipt: z.object({
    itemId: id, amount: money, method: method.default('cash'),
    payerName: text(200), notes: optional(text(500))
  }),
  cashboxExpense: z.object({
    amount: money, beneficiary: text(200), reason: text(500), expenseAccount: optional(text(20)),
    doctorEmployeeId: optional(id),
    providerId: optional(id),
    attachment: optional(z.object({ name: text(200), type: text(60), data: z.string().min(1).max(960000) }))
  }),
  erPaymentRequest: z.object({ doctorEmployeeId: optional(id) }),
  serviceProviders: z.object({ providers: z.array(z.object({ name: text(160), cost: moneyOrZero })).max(20) }),
  itemProvider: z.object({ providerId: id }),
  itemTerms: z.object({
    providerId: optional(id), cost: optional(moneyOrZero), shareType: optional(z.enum(['percent', 'fixed'])),
    shareValue: optional(z.coerce.number().min(0).max(10000000)), doctorEmployeeId: optional(id), reason: text(300)
  }),
  doctorShares: z.object({
    defaultPercent: z.preprocess((v) => (v === '' || v === undefined ? null : v), z.coerce.number().min(0).max(100).nullable()),
    services: z.array(z.object({
      serviceId: id, type: z.enum(['percent', 'fixed']),
      value: z.coerce.number().min(0).max(1000000000)
    }).refine((o) => o.type !== 'percent' || o.value <= 100, { message: 'النسبة لا تتجاوز 100' })).max(500)
  }),
  doctorOpening: z.object({ amount: moneyOrZero, side: z.enum(['due_to_doctor', 'due_from_doctor']),
    date: optional(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)), note: text(300) }),
  doctorAdjustment: z.object({ kind: z.enum(['bonus', 'deduction']), amount: money, note: text(300) }),
  cashboxDecision: z.object({
    decision: z.enum(['approve', 'reject']),
    note: optional(text(500)),
    expenseAccount: optional(text(20))
  }),
  clinicalNote: z.object({
    visitId: id,
    chiefComplaint: optional(text(2000)),
    history: optional(text(8000)),
    examination: optional(text(8000)),
    diagnosis: z.array(text(200)).max(30).default([]),
    plan: optional(text(8000)),
    specialty: optional(text(50))
  }),
  clinicalOrder: z.object({
    visitId: id,
    orderType: z.enum(['lab', 'radiology', 'procedure']),
    items: z.array(z.object({
      code: optional(text(40)),
      name: text(200),
      price: optional(text(20))
    })).min(1).max(50),
    priority: z.enum(['normal', 'urgent', 'stat']).default('normal'),
    notes: optional(text(2000))
  }),
  orderStatus: z.object({
    status: z.enum(['pending', 'paid', 'in_progress', 'completed', 'cancelled']),
    note: optional(text(1000))
  }),
  labSample: z.object({
    orderId: id,
    sampleType: z.enum(['blood', 'urine', 'stool', 'sputum', 'swab', 'other']).default('blood'),
    barcode: optional(text(40))
  }),
  labTest: z.object({
    name: text(200), sampleType: optional(text(50)), active: z.boolean().optional(),
    tatMinutes: z.number().int().min(1).max(43200).nullish(),
    serviceId: id.nullish(),
    items: z.array(z.object({
      name: text(200), unit: optional(text(40)),
      ranges: z.array(z.object({
        sex: z.enum(['male', 'female']).nullish(),
        ageMin: z.number().min(0).nullish(), ageMax: z.number().min(0).nullish(),
        low: z.number().nullish(), high: z.number().nullish(),
        criticalLow: z.number().nullish(), criticalHigh: z.number().nullish()
      }).refine((r) => r.low == null || r.high == null || r.low <= r.high, { message: 'الحد الأدنى أكبر من الأعلى' })).max(20)
    })).min(1).max(60)
  }),
  labRange: z.object({ testId: optional(id), serviceId: optional(id), name: text(200), unit: optional(text(40)), range: text(60) }),
  labResult: z.object({ orderId: id, tests: labTests }),
  labCorrection: z.object({ reason: text(300), tests: labTests }),
  radiologyReport: z.object({
    orderId: id,
    modality: z.enum(['XRAY', 'CT', 'MRI', 'US', 'MAMMO']),
    bodyPart: optional(text(80)),
    findings: optional(text(8000)),
    impression: optional(text(4000)),
    recommendation: optional(text(4000)),
    finalize: z.boolean().default(true)
  }),
  bedStatus: z.object({
    status: z.enum(['available', 'occupied', 'reserved', 'maintenance', 'cleaning'])
  }),
  bedCreate: z.object({
    code: text(20),
    ward: text(50),
    building: optional(text(100)),
    floor: optional(text(50)),
    room: optional(text(50)),
    unitType: z.enum(BED_UNIT_TYPES).default('inpatient')
  }),
  bedUpdate: z.object({
    code: optional(text(20)),
    ward: optional(text(50)),
    building: optional(text(100)),
    floor: optional(text(50)),
    room: optional(text(50)),
    unitType: optional(z.enum(BED_UNIT_TYPES))
  }).refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'لا توجد تعديلات', path: ['changes'] }),
  admission: z.object({
    patientId: id,
    visitId: optional(id),
    bedId: id,
    diagnosis: optional(text(2000)),
    attendingDoctorId: optional(id),
    doctorEmployeeId: optional(id),
    roomServiceId: optional(id),
    nursingServiceId: optional(id),
    admissionSource: optional(z.enum(['clinic', 'emergency', 'transfer', 'direct']))
  }),
  charge: z.object({
    serviceId: id,
    quantity: z.coerce.number().int().min(1).max(999).default(1),
    chargeType: z.enum(['service', 'nursing', 'doctor_visit', 'medication', 'supply', 'lab', 'radiology', 'surgery']).default('service'),
    unitPrice: optional(money),
    doctorWaived: z.boolean().optional(),
    // The doctor who gave the service (one of the ER ticket's doctors) and who keeps its revenue.
    doctorId: optional(id),
    doctorEmployeeId: optional(id),
    revenueTo: z.enum(['doctor', 'hospital']).optional(),
    note: optional(text(300))
  }).refine((d) => !(d.doctorId && d.doctorEmployeeId), { message: 'اختر طبيبًا واحدًا فقط', path: ['doctorId'] }),
  chargeUpdate: z.object({
    quantity: z.coerce.number().int().min(1).max(999).optional(),
    doctorId: optional(id),
    doctorEmployeeId: optional(id),
    revenueTo: z.enum(['doctor', 'hospital']).optional()
  }).refine((d) => !(d.doctorId && d.doctorEmployeeId), { message: 'اختر طبيبًا واحدًا فقط', path: ['doctorId'] }),
  erTeamDoctor: z.object({
    doctorId: optional(id),
    doctorEmployeeId: optional(id),
    level: z.enum(['resident', 'specialist', 'consultant'])
  }).refine((d) => Boolean(d.doctorId) !== Boolean(d.doctorEmployeeId), { message: 'اختر طبيبًا واحدًا', path: ['doctorId'] }),
  discharge: z.object({ reason: optional(text(500)), type: optional(z.enum(['discharge', 'transfer'])) }),
  referral: z.object({
    visitId: id,
    toSpecialty: optional(text(60)),
    toDoctorId: optional(id),
    externalFacility: optional(text(200)),
    urgency: z.enum(['routine', 'urgent', 'emergency']).default('routine'),
    reason: z.string().trim().min(3).max(2000)
  }),
  referralStatus: z.object({ status: z.enum(['accepted', 'declined', 'completed', 'cancelled']), note: optional(z.string().trim().max(1000)) }),
  consent: z.object({
    visitId: id,
    procedureName: text(200),
    risksExplained: z.string().trim().min(10).max(4000),
    alternatives: optional(z.string().trim().max(2000)),
    decision: z.enum(['consented', 'refused']),
    signerName: text(160),
    signerRelation: optional(text(60)),
    witnessName: optional(text(160)),
    signature: z.string().max(200000).optional(),
    signatureMethod: z.enum(['electronic', 'paper']).default('electronic'),
    paperScan: z.string().max(900000).optional()
  }),
  consentPaperScan: z.object({ scan: z.string().min(30).max(900000) }),
  consentSettings: z.object({ signatureMode: z.enum(['electronic', 'paper']) }),
  patientMessage: z.object({ patientId: id, body: z.string().trim().min(2).max(600) }),
  handover: z.object({
    shift: z.enum(['day', 'evening', 'night']),
    unit: optional(text(60)),
    summary: optional(z.string().trim().max(2000)),
    items: z.array(z.object({ admissionId: id, status: z.enum(['stable', 'watch']).default('stable'), note: z.string().trim().max(1000).default('') })).max(100).default([])
  }),
  nursingNote: z.object({
    note: text(4000),
    vitals: z.record(z.string(), z.union([z.string().max(50), z.number()])).default({})
  }),
  erTicketUpdate: z.object({
    complaint: optional(text(2000)), manualTicketRef: optional(text(60)), companionName: optional(text(160)),
    companionPhone: optional(text(40)), companionRelation: optional(text(60)),
    doctorId: optional(id), doctorEmployeeId: optional(id), doctorSpecialty: optional(text(50))
  }).refine((d) => !(d.doctorId && d.doctorEmployeeId), { message: 'اختر طبيبًا واحدًا فقط', path: ['doctorId'] }),
  erTicket: z.object({
    patientId: id,
    complaint: text(2000),
    triageLevel: optional(z.coerce.number().int().min(1).max(5)),
    visitId: optional(id),
    isManual: z.boolean().optional(),
    manualTicketRef: optional(text(60)),
    companionName: optional(text(160)),
    companionPhone: optional(text(40)),
    companionRelation: optional(text(60)),
    doctorId: optional(id),
    doctorEmployeeId: optional(id),
    doctorSpecialty: optional(text(50)),
    vitals: z.record(z.string(), z.union([z.string().max(50), z.number()])).default({})
  }).refine((d) => !(d.doctorId && d.doctorEmployeeId), { message: 'اختر طبيبًا واحدًا فقط', path: ['doctorId'] }),
  erTriage: z.object({
    triageLevel: z.coerce.number().int().min(1).max(5),
    vitals: z.record(z.string(), z.union([z.string().max(50), z.number()])).default({}),
    doctorId: optional(id)
  }),
  erStart: z.object({ doctorId: optional(id) }),
  erClose: z.object({
    status: z.enum(['discharged', 'admitted', 'left']),
    disposition: optional(text(1000))
  }),
  surgery: z.object({
    patientId: id,
    roomId: id,
    surgeonId: id,
    procedureName: text(200),
    scheduledAt: z.iso.datetime({ offset: true }),
    durationMin: z.coerce.number().int().min(10).max(1440),
    anesthesiaType: z.enum(['general', 'regional', 'local', 'sedation']).default('general'),
    team: z.array(z.object({ userId: id, role: z.enum(['assistant', 'anesthetist', 'nurse']) })).max(12).default([])
  }),
  surgeryChecklist: z.object({ stage: z.enum(['sign_in', 'time_out', 'sign_out']), items: z.array(text(30)).max(10) }),
  surgeryTray: z.object({ trayId: id }),
  surgeryCancel: z.object({ reason: text(500) }),
  surgeryFees: z.object({ surgeon: moneyOrZero, assistant: moneyOrZero, anesthetist: moneyOrZero, nurse: moneyOrZero }),
  tray: z.object({ code: text(40), name: text(150) }),
  sterilization: z.object({
    method: z.enum(['steam', 'plasma', 'eto']),
    result: z.enum(['passed', 'failed']),
    validDays: z.coerce.number().int().min(1).max(365)
  }),
  twoFactorCode: z.object({ code: text(20) }),
  twoFactorVerify: z.object({ challengeToken: text(2000), code: text(20) }),
  twoFactorDisable: z.object({ password: z.string().min(1).max(200), code: text(20) }),
  mfaPolicy: z.object({ required: z.boolean() }),

  // Inventory (Phase 8)
  inventoryItemUpsert: z.object({
    sku: text(80).transform((v) => v.toUpperCase()),
    name: text(200),
    category: z.enum(['drug', 'supply', 'consumable', 'equipment', 'general']).default('general'),
    unit: text(30).default('piece'),
    minStock: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,14}(\.\d{1,3})?$/).default('10')),
    quantity: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,14}(\.\d{1,3})?$/).default('0')),
    unitCost: moneyOrZero.default('0'),
    expiryDate: optional(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
    edaCode: optional(z.string().trim().regex(/^[A-Za-z0-9._-]{1,40}$/, 'كود هيئة الدواء غير صحيح')),
    barcode: optional(z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/, 'الباركود غير صحيح'))
  }),
  stockMove: z.object({
    sku: text(80),
    quantity: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^\d{1,14}(\.\d{1,3})?$/)),
    type: z.enum(['in', 'out', 'adjustment']).default('in'),
    reason: optional(text(500)),
    referenceId: optional(text(100)),
    referenceType: optional(text(40)),
    lotNumber: optional(text(100)),
    unitCost: moneyOrZero.default('0')
  }),
  inventoryList: z.object({
    category: optional(z.enum(['drug', 'supply', 'consumable', 'equipment', 'general'])),
    lowStockOnly: z.preprocess((v) => v === 'true' || v === true, z.boolean().default(false)),
    q: optional(text(100))
  }),

  // Equipment (Phase 8)
  equipmentUpsert: z.object({
    code: z.string().trim().min(1).max(40).transform((v) => v.toUpperCase()),
    name: z.string().trim().min(1).max(200),
    category: z.enum(['general', 'medical', 'it', 'laboratory', 'radiology', 'surgical', 'other']).default('general'),
    location: optional(z.string().max(200)),
    nextMaintenanceDate: optional(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
  }),
  maintenanceRecord: z.object({
    assetId: id,
    maintenanceType: z.enum(['routine', 'repair', 'calibration', 'inspection']).default('routine'),
    notes: optional(z.string().max(1000)),
    nextDue: optional(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
  }),

  // Contracts (Phase 9)
  contractCreate: z.object({
    companyName: text(200),
    contractNumber: text(100).transform((v) => v.toUpperCase()),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    coveragePercent: z.coerce.number().int().min(0).max(100).default(70),
    hospitalSharePercent: z.coerce.number().int().min(0).max(100).default(0),
    maxCoverageAmount: moneyOrZero.optional(),
    capBasis: z.enum(['company_share', 'covered_amount']).default('company_share'),
    capScope: z.enum(['invoice', 'visit', 'year']).default('invoice'),
    requiresApprovalAbove: moneyOrZero.default('5000'),
    active: z.preprocess((v) => (v === undefined ? undefined : v === 'true' || v === true), z.boolean().default(true))
  }),
  contractLinkPatient: z.object({
    patientId: id,
    contractId: id,
    membershipNumber: optional(text(100))
  }),

  // Quality (Phase 10)

  bloodUnitAdd: z.object({
    bloodType: z.enum(['A+','A-','B+','B-','AB+','AB-','O+','O-']),
    donorId: optional(text(80)),
    collectedAt: optional(z.string().max(40)),
    expiryDate: text(20),
    volumeMl: z.coerce.number().int().min(50).max(600).default(450)
  }),
  bloodIssue: z.object({
    unitId: id, patientId: id,
    emergencyRelease: z.boolean().optional(),
    reason: optional(text(500))
  }),
  bloodCrossmatch: z.object({
    unitId: id, patientId: id,
    result: z.enum(['compatible', 'incompatible']),
    notes: optional(z.string().max(1000))
  }),
  qualityIncident: z.object({
    title: text(200),
    category: z.enum(['clinical','medication','fall','infection','complaint','other']).default('other'),
    severity: z.enum(['minor','moderate','major','sentinel']).default('minor'),
    description: optional(z.string().max(4000)),
    patientId: optional(id)
  }),
  qualityResolve: z.object({ resolutionNotes: optional(z.string().max(2000)) }),
  qualityIndicator: z.object({
    code: text(80),
    name: text(200),
    value: z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.string().regex(/^-?\d{1,14}(\.\d{1,4})?$/)),
    period: z.enum(['monthly', 'quarterly', 'yearly']).default('monthly'),
    notes: optional(text(1000))
  })
};

const labels = {
  receivedAmount: 'المبلغ المحصّل',
  entryDate: 'تاريخ القيد', lines: 'سطور القيد', description: 'البيان',
  preferredAt: 'الموعد المفضل', notes: 'ملاحظات',
  roomId: 'غرفة العمليات', surgeonId: 'الجراح', procedureName: 'اسم العملية', team: 'الفريق', validDays: 'مدة صلاحية التعقيم', code: 'الكود',
  username: 'اسم المستخدم', password: 'كلمة المرور (12 حرفاً على الأقل)', fullName: 'الاسم الكامل',
  phone: 'رقم الهاتف', nationalId: 'الرقم القومي', dateOfBirth: 'تاريخ الميلاد', gender: 'النوع',
  bloodType: 'فصيلة الدم', amount: 'المبلغ', method: 'طريقة الدفع', items: 'بنود الفاتورة', visitId: 'الزيارة', openingBalance: 'رصيد الافتتاح', closingBalance: 'رصيد الإقفال', scheduledAt: 'موعد الحجز', durationMin: 'مدة الموعد', doctorId: 'الطبيب', reason: 'السبب', sourceId: 'الملف المراد دمجه', targetId: 'الملف المراد الإبقاء عليه', allergies: 'الحساسية', patientId: 'المريض', specialty: 'التخصص', discountPercent: 'نسبة الخصم', discountReason: 'سبب الخصم', approvalUsername: 'اسم المشرف المعتمد', approvalPassword: 'كلمة مرور المشرف', unitPrice: 'سعر الخدمة', level: 'درجة الطبيب', revenueTo: 'الإيراد على', priceDoctor: 'الطبيب الذي قرر السعر', priceNote: 'ملاحظة السعر', priceApprovalUsername: 'اسم المشرف المعتمد للسعر', priceApprovalPassword: 'كلمة مرور المشرف', chiefComplaint: 'الشكوى الرئيسية', history: 'التاريخ المرضي', examination: 'الفحص الإكلينيكي', diagnosis: 'التشخيص', plan: 'الخطة العلاجية', orderType: 'نوع الطلب', priority: 'الأولوية', status: 'الحالة', note: 'ملاحظة', sampleType: 'نوع العينة', barcode: 'الباركود', name: 'اسم الفحص', value: 'النتيجة', unit: 'الوحدة', referenceRange: 'المعدل الطبيعي', flag: 'التنبيه', modality: 'نوع الأشعة', bodyPart: 'منطقة التصوير', findings: 'الوصف', impression: 'الانطباع التشخيصي', recommendation: 'التوصية', bedId: 'السرير', diagnosis: 'التشخيص', attendingDoctorId: 'الطبيب المعالج', doctorEmployeeId: 'الطبيب المعالج', vitals: 'العلامات الحيوية', complaint: 'الشكوى', triageLevel: 'درجة الفرز', disposition: 'مصير الحالة',
  scan: 'صورة الورقة الموقّعة', paperScan: 'صورة الورقة الموقّعة', signatureMethod: 'طريقة التوقيع', signatureMode: 'طريقة التوقيع',
  ward: 'القسم', building: 'المبنى', floor: 'الدور', room: 'الغرفة', unitType: 'نوع الوحدة', changes: 'التعديلات (أرسل حقلاً واحداً على الأقل)'
};

function validate(name) {
  return (req, res, next) => {
    const result = schemas[name].safeParse(req.body || {});
    if (!result.success) {
      const fields = [...new Set(result.error.issues.map((i) => i.path[0]))];
      return next(new AppError(ErrorCodes.VALIDATION_ERROR,
        `بيانات غير صحيحة: ${fields.map((f) => labels[f] || f).join('، ')}`, 400, { fields }));
    }
    req.body = result.data;
    next();
  };
}

module.exports = { validate };
