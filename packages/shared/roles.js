/**
 * Roles & Permissions Catalog
 * مستخرج من مصفوفة الصلاحيات في الخطة
 * Segregation of Duties enforced
 */

const Roles = {
  SUPER_ADMIN: 'super_admin',
  GENERAL_MANAGER: 'general_manager',
  MEDICAL_DIRECTOR: 'medical_director',
  FINANCIAL_DIRECTOR: 'financial_director',
  ACCOUNTANT: 'accountant',
  // There is no cashier desk: reception issues invoices, treasury only collects.
  TREASURY: 'treasury',
  TREASURY_SUPERVISOR: 'treasury_supervisor',
  RECEPTION: 'reception',
  RECEPTION_SUPERVISOR: 'reception_supervisor',
  DOCTOR: 'doctor',
  NURSE: 'nurse',
  LAB_TECH: 'lab_tech',
  RADIOLOGY_TECH: 'radiology_tech',
  PHARMACIST: 'pharmacist',
  STOREKEEPER: 'storekeeper',
  QUALITY: 'quality',
  DATA_PROTECTION_OFFICER: 'data_protection_officer',
  INTERNAL_AUDITOR: 'internal_auditor',
  IT_ADMIN: 'it_admin'
};

/**
 * Permission format: resource:action
 * Examples: patient:create, invoice:review_void, shift:close
 */
const Permissions = {
  // Patients
  'patient:create': 'تسجيل مريض جديد',
  'patient:read': 'عرض بيانات المريض',
  'patient:update': 'تعديل بيانات المريض',
  'patient:merge': 'دمج ملفات مرضى',
  'patient:export': 'تصدير بيانات مرضى',

  // Visits & Queue
  'visit:create': 'فتح زيارة',
  'visit:read': 'عرض الزيارات',
  'queue:manage': 'إدارة الطابور',

  // Appointments
  'appointment:create': 'حجز موعد',
  'appointment:read': 'عرض المواعيد',
  'appointment:manage': 'إلغاء وتسجيل وصول المواعيد',

  // Billing & Treasury
  'invoice:create': 'إنشاء فاتورة وإرسالها للخزينة',
  'invoice:read': 'عرض الفواتير',
  'invoice:discount': 'تطبيق خصم على الفاتورة',
  'invoice:pay': 'تأكيد السداد وتحصيل الإيصال',
  'invoice:request_void': 'طلب إلغاء إيصال',
  'invoice:review_void': 'مراجعة طلب الإلغاء (موافقة/رفض)',
  'invoice:refund': 'استرداد',
  'receipt:print': 'طباعة إيصال الانتظار',
  'shift:open': 'فتح وردية',
  'shift:close': 'قفل وردية',

  // Clinical
  'emr:read': 'عرض الملف الطبي',
  'emr:write': 'كتابة في الملف الطبي',
  'order:create': 'طلب تحليل/أشعة',
  'lab:result': 'إدخال نتائج معمل',
  'radiology:report': 'كتابة تقرير أشعة',

  // Admin
  'user:manage': 'إدارة المستخدمين',
  'role:assign': 'منح أدوار',
  'settings:prices': 'تعديل الأسعار والنسب',
  'audit:read': 'عرض سجل التدقيق',
  'report:financial': 'التقارير المالية'
};

/**
 * Role → Permissions mapping (simplified from the matrix)
 * Least privilege principle
 */
const RolePermissions = {
  [Roles.GENERAL_MANAGER]: [
    'patient:read', 'visit:read', 'invoice:read',
    'emr:read', 'user:manage', 'role:assign', 'settings:prices',
    'audit:read', 'report:financial', 'patient:export'
  ],
  [Roles.FINANCIAL_DIRECTOR]: [
    'invoice:read', 'invoice:review_void', 'invoice:refund',
    'shift:close', 'report:financial', 'audit:read', 'settings:prices'
  ],
  [Roles.ACCOUNTANT]: [
    'invoice:read', 'report:financial', 'audit:read'
  ],
  // Treasury has no invoice editor and no direct void. It collects, prints and reviews requests.
  [Roles.TREASURY]: [
    'patient:read', 'visit:read', 'invoice:read', 'invoice:pay',
    'invoice:review_void', 'receipt:print', 'shift:open'
  ],
  [Roles.TREASURY_SUPERVISOR]: [
    'patient:read', 'visit:read', 'invoice:read', 'invoice:pay',
    'invoice:review_void', 'receipt:print', 'shift:open', 'shift:close'
  ],
  // Reception owns the invoice: items, discount and cancellation request.
  [Roles.RECEPTION]: [
    'patient:create', 'patient:read', 'patient:update', 'visit:create',
    'visit:read', 'queue:manage', 'appointment:create', 'appointment:read', 'appointment:manage',
    'invoice:create', 'invoice:read', 'invoice:discount', 'invoice:request_void'
  ],
  [Roles.RECEPTION_SUPERVISOR]: [
    'patient:create', 'patient:read', 'patient:update', 'patient:merge',
    'visit:create', 'visit:read', 'queue:manage',
    'appointment:create', 'appointment:read', 'appointment:manage',
    'invoice:create', 'invoice:read', 'invoice:discount', 'invoice:request_void'
  ],
  [Roles.DOCTOR]: [
    'patient:read', 'visit:read', 'emr:read', 'emr:write', 'order:create', 'appointment:read'
  ],
  [Roles.NURSE]: [
    'patient:read', 'visit:read', 'emr:read'
  ],
  [Roles.LAB_TECH]: [
    'patient:read', 'order:create', 'lab:result'
  ],
  [Roles.IT_ADMIN]: [
    'user:manage', 'role:assign', 'audit:read'
  ],
  [Roles.INTERNAL_AUDITOR]: [
    'audit:read', 'report:financial', 'patient:read', 'invoice:read'
  ]
};

function hasPermission(userRoles = [], permission) {
  if (userRoles.includes(Roles.SUPER_ADMIN)) return true;
  for (const role of userRoles) {
    const perms = RolePermissions[role] || [];
    if (perms.includes(permission)) return true;
  }
  return false;
}

function permissionsFor(userRoles = []) {
  if (userRoles.includes(Roles.SUPER_ADMIN)) return ['*'];
  return [...new Set(userRoles.flatMap((role) => RolePermissions[role] || []))];
}

module.exports = {
  Roles,
  Permissions,
  RolePermissions,
  hasPermission,
  permissionsFor
};
