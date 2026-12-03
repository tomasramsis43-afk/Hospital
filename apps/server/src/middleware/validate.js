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
const id = z.coerce.number().int().positive().max(2147483647);
const roles = z.array(z.string().max(40)).max(10);

const schemas = {
  login: z.object({ username: text(50), password: z.string().min(1).max(200) }),
  user: z.object({
    username: text(50),
    password: z.string().min(12).max(200),
    fullName: text(150),
    roles: roles.default([]),
    branchId: id.default(1)
  }),
  patient: z.object({
    fullName: text(200),
    phone: z.preprocess(latinDigits, z.string().regex(/^\+?[0-9]{7,19}$/)),
    nationalId: optional(text(20)),
    dateOfBirth: optional(z.iso.date()),
    gender: optional(z.enum(['male', 'female'])),
    address: optional(text(500)),
    bloodType: optional(z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'])),
    allergies: z.array(text(100)).max(30).default([]),
    confirmNotDuplicate: z.boolean().default(false)
  }),
  visit: z.object({
    patientId: id,
    specialty: optional(text(50)),
    doctorId: optional(id),
    visitType: optional(z.enum(['clinic', 'emergency', 'followup'])),
    notes: optional(text(2000))
  }),
  callNext: z.object({ specialty: text(50) }),
  intake: z.object({
    patientId: id, specialty: text(50), doctorId: optional(id), serviceId: id,
    quantity: z.coerce.number().int().min(1).max(1000).default(1),
    discountPolicyId: optional(id)
  }),
  appointment: z.object({
    patientId: id,
    specialty: text(50),
    doctorId: optional(id),
    scheduledAt: z.iso.datetime({ offset: true }),
    durationMin: z.coerce.number().int().min(5).max(240).default(15),
    notes: optional(text(1000))
  }),
  appointmentCancel: z.object({ reason: text(300) }),
  patientMerge: z.object({ sourceId: id, targetId: id, reason: text(500) }),
  invoice: z.object({
    visitId: id,
    items: z.array(z.object({
      serviceId: id,
      quantity: z.coerce.number().int().min(1).max(1000).default(1)
    })).min(1).max(100),
    discountPolicyId: optional(id)
  }),
  service: z.object({
    code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/),
    nameAr: text(180), nameEn: optional(text(180)), department: text(80), price: money
  }),
  serviceUpdate: z.object({
    nameAr: optional(text(180)), nameEn: optional(text(180)), department: optional(text(80)),
    price: optional(money), isActive: z.boolean().optional()
  }).refine((v) => Object.keys(v).length > 0),
  discountPolicy: z.object({
    code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/),
    nameAr: text(180), nameEn: optional(text(180)),
    discountType: z.enum(['percent', 'fixed']), discountValue: money,
    maxDiscountAmount: optional(money), startsAt: optional(z.iso.datetime({ offset: true })),
    endsAt: optional(z.iso.datetime({ offset: true }))
  }).refine((v) => v.discountType !== 'percent' || Number(v.discountValue) < 100),
  receiptCancellationRequest: z.object({ reason: text(500) }),
  receiptCancellationDecision: z.object({ decision: z.enum(['approve', 'reject']), reason: text(500) }),
  payment: z.object({ amount: money, method }),
  voidInvoice: z.object({ reason: text(500) }),
  refund: z.object({ amount: money, method, reason: text(500) }),
  shiftOpen: z.object({ openingBalance: moneyOrZero.default('0') }),
  shiftClose: z.object({ closingBalance: moneyOrZero })
};

const labels = {
  username: 'اسم المستخدم', password: 'كلمة المرور (12 حرفاً على الأقل)', fullName: 'الاسم الكامل',
  phone: 'رقم الهاتف', nationalId: 'الرقم القومي', dateOfBirth: 'تاريخ الميلاد', gender: 'النوع',
  bloodType: 'فصيلة الدم', amount: 'المبلغ', method: 'طريقة الدفع', items: 'بنود الفاتورة', visitId: 'الزيارة', openingBalance: 'رصيد الافتتاح', closingBalance: 'رصيد الإقفال', scheduledAt: 'موعد الحجز', durationMin: 'مدة الموعد', doctorId: 'الطبيب', reason: 'السبب', sourceId: 'الملف المراد دمجه', targetId: 'الملف المراد الإبقاء عليه', allergies: 'الحساسية', patientId: 'المريض', specialty: 'التخصص', serviceId: 'الخدمة', discountPolicyId: 'قاعدة الخصم', discountValue: 'قيمة الخصم'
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
