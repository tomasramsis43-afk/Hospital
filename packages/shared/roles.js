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
 * Examples: patient:create, invoice:void, shift:close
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

  // Billing & Cashier
  'invoice:create': 'إنشاء فاتورة',
  'invoice:read': 'عرض الفواتير',
  'invoice:pay': 'تأكيد السداد',
  'invoice:void': 'إلغاء إيصال',
  'invoice:refund': 'استرداد',
  'shift:open': 'فتح وردية',
  'shift:close': 'قفل وردية',
  'discount:request': 'طلب خصم',
  'discount:approve': 'اعتماد خصم',
  'doctor:read': 'عرض دليل الأطباء',
  'service:read': 'عرض دليل الخدمات والأسعار',
  'service:manage': 'إدارة الخدمات والأسعار',
  'discount:read': 'عرض قواعد الخصم',
  'discount:manage': 'إدارة قواعد الخصم',
  'receipt:cancel:request': 'طلب إلغاء إيصال',
  'receipt:cancel:approve': 'اعتماد أو رفض طلب إلغاء إيصال',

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
    'patient:read', 'visit:read', 'invoice:read', 'discount:approve',
    'service:read', 'service:manage', 'discount:read', 'discount:manage',
    'emr:read', 'user:manage', 'role:assign', 'settings:prices',
    'audit:read', 'report:financial', 'patient:export'
  ],
  [Roles.FINANCIAL_DIRECTOR]: [
    'invoice:read', 'invoice:void', 'invoice:refund', 'discount:approve',
    'shift:close', 'report:financial', 'audit:read', 'settings:prices',
    'service:read', 'service:manage', 'discount:read', 'discount:manage'
  ],
  [Roles.TREASURY]: [
    'patient:read', 'invoice:read', 'invoice:pay', 'shift:open', 'receipt:cancel:approve'
  ],
  [Roles.TREASURY_SUPERVISOR]: [
    'patient:read', 'invoice:read', 'invoice:pay', 'shift:open', 'shift:close',
    'receipt:cancel:approve'
  ],
  [Roles.RECEPTION]: [
    'patient:create', 'patient:read', 'patient:update', 'visit:create', 'invoice:create', 'invoice:read',
    'receipt:cancel:request', 'doctor:read', 'service:read', 'discount:read',
    'visit:read', 'queue:manage', 'appointment:create', 'appointment:read', 'appointment:manage'
  ],
  [Roles.RECEPTION_SUPERVISOR]: [
    'patient:create', 'patient:read', 'patient:update', 'patient:merge', 'invoice:create', 'invoice:read',
    'receipt:cancel:request', 'service:read', 'discount:read',
    'visit:create', 'visit:read', 'queue:manage',
    'appointment:create', 'appointment:read', 'appointment:manage'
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
  // Separation of duties: even super-admins cannot collect or decide receipt cancellations.
  if (permission === 'invoice:pay') return userRoles.some((r) => [Roles.TREASURY, Roles.TREASURY_SUPERVISOR].includes(r));
  if (permission === 'receipt:cancel:approve') return userRoles.some((r) => [Roles.TREASURY, Roles.TREASURY_SUPERVISOR].includes(r));
  if (userRoles.includes(Roles.SUPER_ADMIN)) return true;
  for (const role of userRoles) {
    const perms = RolePermissions[role] || [];
    if (perms.includes(permission)) return true;
  }
  return false;
}

module.exports = {
  Roles,
  Permissions,
  RolePermissions,
  hasPermission
};
