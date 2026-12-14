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
  CASHIER: 'cashier',
  CASHIER_SUPERVISOR: 'cashier_supervisor',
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
  IT_ADMIN: 'it_admin',
  ADMIN_DIRECTOR: 'admin_director',
  FACILITY_ENGINEER: 'facility_engineer',
  SERVICES_SUPERVISOR: 'services_supervisor',
  SECURITY_OFFICER: 'security_officer',
  HR_MANAGER: 'hr_manager'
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
  'schedule:manage': 'إدارة جداول العيادات الخارجية',
  'schedule:override': 'تسجيل غياب دكتور وتحديد البديل ليوم محدد',
  'schedule:cover_today': 'تغطية عيادة اليوم الحالي ببديل (الاستقبال)',

  // Billing & Cashier
  'invoice:create': 'إنشاء فاتورة',
  'invoice:read': 'عرض الفواتير',
  'invoice:approve': 'اعتماد الفاتورة أو إرجاعها للاستقبال',
  'invoice:cancel_request': 'طلب إلغاء فاتورة من الخزنة',
  'invoice:cancel_decide': 'اعتماد أو رفض طلب إلغاء فاتورة',
  'invoice:pay': 'تأكيد السداد',
  'invoice:void': 'إلغاء إيصال',
  'invoice:refund': 'استرداد',

  'hr:read': 'عرض الموارد البشرية',
  'hr:manage': 'إدارة الموظفين والحضور',
  'employee:read': 'عرض دليل الموظفين',
  'employee:manage': 'إدارة بيانات الموظفين',
  'department:manage': 'إدارة الأقسام والتكليفات',
  'permission:manage': 'إدارة الصلاحيات',
  'approval:request': 'إنشاء طلب اعتماد',
  'approval:act': 'اتخاذ إجراء اعتماد',
  'approval:manage': 'إدارة مسارات الاعتماد',
  'shift:open': 'فتح وردية',
  'shift:close': 'قفل وردية',
  'cashbox:collect': 'تحصيل إيراد آخر في الخزنة',
  'cashbox:expense_request': 'طلب صرف مصروف من الخزنة',
  'cashbox:expense_approve': 'اعتماد أو رفض صرف مصروف الخزنة',
  'doctor_statement:read': 'عرض كشف حساب الطبيب',
  'doctor_statement:manage': 'إدارة نسب الأطباء وتسويات حسابهم',
  'doctor_statement:cancel_share': 'إلغاء نسبة الطبيب لخدمة لم تُقدَّم',
  'discount:request': 'طلب خصم',
  'discount:approve': 'اعتماد خصم',
  'price:approve': 'اعتماد سعر خدمة خارج الحدود المسموحة',

  // Clinical
  'emr:read': 'عرض الملف الطبي',
  'emr:write': 'كتابة في الملف الطبي',
  'order:create': 'طلب تحليل/أشعة',
  'lab:result': 'إدخال نتائج معمل',
  'radiology:report': 'كتابة تقرير أشعة',
  'rx:prescribe': 'كتابة الوصفات الإلكترونية',
  'rx:read': 'عرض الوصفات',
  'rx:dispense': 'صرف الوصفات في الصيدلية',
  'mar:administer': 'تسجيل إعطاء الأدوية للمريض',

  // Inpatient
  'bed:read': 'عرض الأسرّة',
  'bed:manage': 'إدارة حالة الأسرّة',
  'bed:configure': 'إضافة وتعديل وحذف الأسرّة',
  'admission:create': 'تسجيل إدخال مريض',
  'admission:read': 'عرض الإقامات',
  'admission:discharge': 'اعتماد خروج مريض',
  'nursing:read': 'عرض ملاحظات التمريض',
  'nursing:write': 'كتابة ملاحظات التمريض',

  // Emergency
  'er:read': 'عرض تذاكر الطوارئ',
  'er:create': 'فتح تذكرة طوارئ',
  'er:triage': 'فرز حالات الطوارئ',
  'er:manage': 'إدارة علاج وإغلاق تذاكر الطوارئ',

  // Operating rooms & CSSD
  'surgery:read': 'عرض العمليات',
  'surgery:schedule': 'جدولة وإلغاء العمليات',
  'surgery:checklist': 'قائمة التحقق الجراحية',
  'surgery:manage': 'بدء وإنهاء العمليات',
  'cssd:read': 'عرض الأطقم المعقمة',
  'cssd:sterilize': 'تسجيل دورات التعقيم',

  // Inventory & Pharmacy (Phase 8)
  'inventory:read': 'عرض المخازن والأصناف',
  'inventory:manage': 'إدارة المخزون (إدخال وصرف)',
  'stock:adjust': 'تعديل أرصدة المخزون',
  'supplier:read': 'عرض الموردين',
  'supplier:create': 'إنشاء مورد',
  'supplier:update': 'تعديل الموردين',
  'supplier:approve': 'اعتماد الموردين',
  'supplier:manage_documents': 'إدارة مستندات الموردين',
  'supplier:manage_bank': 'إدارة حسابات الموردين البنكية',
  'supplier:suspend': 'إيقاف الموردين',
  'supplier:evaluate': 'تقييم الموردين',
  'procurement:request': 'إنشاء طلب شراء',
  'procurement:approve': 'اعتماد المشتريات',
  'procurement:order': 'إدارة أوامر الشراء',
  'procurement:receive': 'استلام المشتريات',
  'procurement:inspect': 'فحص المشتريات',
  'procurement:return': 'مرتجعات الموردين',
  'supplier_invoice:read': 'عرض فواتير الموردين',
  'supplier_invoice:approve': 'اعتماد فواتير الموردين',
  'supplier_payment:request': 'طلب دفع مورد',
  'supplier_payment:approve': 'اعتماد دفع مورد',
  'supplier_report:read': 'تقارير الموردين',
  'supplier_report:export': 'تصدير تقارير الموردين',
  'report:export_operational': 'تصدير التقارير التشغيلية',
  'report:export_financial': 'تصدير التقارير المالية',
  'report:schedule': 'جدولة التقارير',
  'report:download_all': 'تنزيل كل التصديرات',

  // Contracts & Insurance (Phase 9)
  'contracts:read': 'عرض العقود والتعاقدات',
  'contracts:manage': 'إدارة العقود وربط المرضى',
  'contracts:link': 'ربط المريض بتعاقد من الاستقبال',

  // Quality & Accreditation (Phase 10)
  'quality:read': 'عرض مؤشرات الجودة',
  'quality:record': 'تسجيل مؤشرات الجودة',
  'blood:read': 'عرض بنك الدم',
  'blood:manage': 'إدارة وحدات الدم',
  'blood:crossmatch': 'تسجيل نتيجة اختبار التوافق (Cross-match) لوحدة دم',
  'blood:override': 'صرف دم طارئ بدون اختبار توافق وتصحيح فصيلة وحدة مسجلة',
  'report:operational': 'التقارير التشغيلية',

  // Admin
  'user:manage': 'إدارة المستخدمين',
  'role:assign': 'منح أدوار',
  'settings:prices': 'تعديل الأسعار والنسب',
  'audit:read': 'عرض سجل التدقيق',
  'report:financial': 'التقارير المالية',
  'report:admin_daily': 'التقرير الإداري اليومي',
  'accounting:manage': 'إدارة القيود ودليل الحسابات',
  // Segregation of duties (forensic audit P3)
  'pharmacy:sell': 'البيع والتحصيل في الصيدلية',
  'payroll:approve': 'اعتماد مسير الرواتب',

  // Administrative operations (admin director checklist)
  'admin_ops:read': 'عرض العمليات الإدارية وتقاريرها',
  'workorder:create': 'الإبلاغ عن عطل',
  'workorder:manage': 'إدارة أوامر الشغل والصيانة الوقائية',
  'complaint:create': 'تسجيل شكوى أو مقترح',
  'complaint:manage': 'متابعة الشكاوى وحلها',
  'security:manage': 'سجل الزوار والبلاغات الأمنية',
  'compliance:manage': 'التراخيص والعقود والتفتيش',
  'hotel:manage': 'المطبخ والمغسلة والنظافة والنفايات',
  'fleet:manage': 'السيارات والإسعاف',
  'utility:manage': 'استهلاك المرافق',
  'asset:manage': 'سجل الأصول الثابتة والعهد',
  'asset:dispose': 'استبعاد وتكهين الأصول الثابتة',
  'pettycash:use': 'تسجيل مصروفات العهدة النثرية',
  'pettycash:manage': 'صرف وتسوية العهد النثرية',
  'supply:issue': 'صرف مستلزمات للأقسام',
  'transaction:create': 'إنشاء وتحويل المعاملات بين الأقسام',
  'period:reopen': 'إعادة فتح فترة محاسبية مقفلة',
};

/**
 * Role → Permissions mapping (simplified from the matrix)
 * Least privilege principle
 */
const RolePermissions = {
  [Roles.GENERAL_MANAGER]: [
    'surgery:read', 'cssd:read',
    'patient:read', 'visit:read', 'invoice:read', 'invoice:pay', 'discount:approve', 'price:approve',
    'user:manage', 'role:assign', 'settings:prices',
    'audit:read', 'report:financial', 'patient:export',
    'bed:read', 'bed:configure', 'admission:create', 'admission:read', 'admission:discharge',
    'er:read', 'er:create', 'er:triage', 'er:manage',
    'inventory:read', 'contracts:read', 'contracts:manage',
    'quality:read', 'quality:record', 'blood:read', 'report:operational',
    'hr:read', 'hr:manage', 'payroll:approve', 'approval:request', 'approval:act', 'approval:manage',
    'appointment:read', 'schedule:manage', 'schedule:override',
    // The general manager asks for and approves, he does not run the purchase: ordering is the financial director's,
    // receiving and inspecting the store's, supplier bank details and approving payment the finance side's.
    'supplier:read', 'supplier:create', 'supplier:update', 'supplier:approve', 'supplier:manage_documents', 'supplier:suspend', 'supplier:evaluate',
    'procurement:request', 'procurement:approve', 'supplier_invoice:read', 'supplier_invoice:approve', 'supplier_payment:request', 'supplier_report:read', 'supplier_report:export', 'report:schedule', 'report:download_all',
    'report:admin_daily',
    'workorder:create', 'transaction:create', 'admin_ops:read', 'workorder:manage', 'complaint:create', 'complaint:manage', 'compliance:manage', 'asset:manage', 'asset:dispose', 'supply:issue'
  ],
  [Roles.MEDICAL_DIRECTOR]: [
    'rx:prescribe', 'rx:read',
    'surgery:read', 'surgery:schedule', 'surgery:checklist', 'surgery:manage', 'cssd:read',
    'patient:read', 'visit:read', 'emr:read', 'emr:write', 'order:create',
    'bed:read', 'bed:manage', 'bed:configure', 'admission:create', 'admission:read', 'admission:discharge',
    'nursing:read', 'report:financial', 'audit:read',
    'er:read', 'er:create', 'er:triage', 'er:manage',
    'quality:read', 'quality:record', 'blood:read', 'blood:manage', 'blood:crossmatch', 'blood:override', 'report:operational',
    'employee:read', 'employee:manage', 'department:manage', 'approval:request', 'approval:act',
    'appointment:read', 'schedule:manage', 'schedule:override',
    'workorder:create', 'transaction:create', 'complaint:create'
  ],
  [Roles.FINANCIAL_DIRECTOR]: [
    'surgery:read', 'accounting:manage', 'period:reopen', 'payroll:approve', 'cashbox:expense_approve', 'doctor_statement:read', 'doctor_statement:manage', 'doctor_statement:cancel_share',
    'invoice:read', 'invoice:cancel_decide', 'invoice:pay', 'invoice:void', 'invoice:refund', 'discount:approve', 'price:approve',
    'shift:close', 'report:financial', 'audit:read', 'settings:prices',
    'contracts:read', 'contracts:manage', 'inventory:read',
    'hr:read', 'approval:request', 'approval:act', 'approval:manage',
    'supplier:read', 'supplier:approve', 'supplier:manage_bank', 'supplier:suspend', 'supplier_report:read', 'supplier_report:export', 'report:schedule', 'supplier_invoice:read', 'supplier_invoice:approve', 'supplier_payment:approve', 'procurement:approve', 'procurement:order',
    'workorder:create', 'transaction:create', 'admin_ops:read', 'asset:dispose', 'pettycash:manage'
  ],
  [Roles.ACCOUNTANT]: [
    'accounting:manage', 'cashbox:expense_approve', 'doctor_statement:read', 'doctor_statement:manage',
    'report:financial', 'invoice:read',
    'discount:approve', 'audit:read', 'contracts:read', 'patient:read',
    'hr:read', 'approval:request', 'approval:act', 'supplier:read', 'supplier_report:read', 'supplier_report:export', 'supplier_invoice:read', 'supplier_invoice:approve', 'supplier_payment:approve', 'procurement:approve',
    'workorder:create', 'transaction:create', 'pettycash:manage'
  ],
  [Roles.CASHIER]: [
    'patient:read', 'invoice:read', 'invoice:approve', 'invoice:cancel_decide', 'invoice:pay', 'shift:open',
    'discount:request', 'cashbox:collect', 'cashbox:expense_request',
    'workorder:create', 'transaction:create'
  ],
  [Roles.CASHIER_SUPERVISOR]: [
    'patient:read', 'invoice:read', 'invoice:approve', 'invoice:cancel_decide', 'invoice:pay', 'invoice:void', 'invoice:refund',
    'shift:open', 'shift:close', 'discount:request', 'discount:approve', 'cashbox:collect', 'cashbox:expense_request',
    'workorder:create', 'transaction:create'
  ],
  [Roles.RECEPTION]: [
    'contracts:link',
    'patient:create', 'patient:read', 'patient:update', 'visit:create',
    'visit:read', 'queue:manage', 'appointment:create', 'appointment:read', 'appointment:manage',
    'invoice:create', 'invoice:read', 'invoice:cancel_request', 'discount:request',
    'er:create', 'er:read', 'schedule:cover_today',
    'workorder:create', 'transaction:create', 'complaint:create'
  ],
  [Roles.RECEPTION_SUPERVISOR]: [
    'contracts:link',
    'patient:create', 'patient:read', 'patient:update', 'patient:merge',
    'visit:create', 'visit:read', 'queue:manage',
    'appointment:create', 'appointment:read', 'appointment:manage',
    'invoice:create', 'invoice:read', 'invoice:cancel_request', 'discount:request', 'discount:approve', 'price:approve',
    'bed:read', 'admission:read',
    'er:create', 'er:read', 'employee:read', 'employee:manage', 'department:manage', 'approval:request',
    'schedule:override', 'schedule:cover_today',
    'workorder:create', 'transaction:create', 'complaint:create'
  ],
  [Roles.DOCTOR]: [
    'rx:prescribe', 'rx:read',
    'surgery:read', 'surgery:schedule', 'surgery:checklist', 'surgery:manage', 'cssd:read',
    'patient:read', 'visit:read', 'emr:read', 'emr:write', 'order:create', 'appointment:read',
    'bed:read', 'admission:create', 'admission:read', 'admission:discharge', 'nursing:read',
    'er:read', 'er:create', 'er:triage', 'er:manage',
    'workorder:create', 'transaction:create'
  ],
  [Roles.NURSE]: [
    'rx:read', 'mar:administer',
    'surgery:read', 'surgery:checklist', 'cssd:read', 'cssd:sterilize',
    'patient:create', 'patient:read', 'visit:read', 'emr:read', 'blood:read',
    'bed:read', 'bed:manage', 'admission:read', 'nursing:read', 'nursing:write',
    'er:read', 'er:create', 'er:triage',
    'workorder:create', 'transaction:create', 'complaint:create'
  ],
  [Roles.LAB_TECH]: [
    'patient:read', 'lab:result', 'blood:read', 'blood:manage', 'blood:crossmatch',
    'workorder:create', 'transaction:create'
  ],
  [Roles.RADIOLOGY_TECH]: [
    'patient:read', 'radiology:report',
    'workorder:create', 'transaction:create'
  ],
  [Roles.PHARMACIST]: [
    'rx:read', 'rx:dispense',
    'patient:read', 'inventory:read', 'pharmacy:sell', 'shift:open', 'blood:read', 'blood:manage', 'blood:crossmatch', 'supplier:read', 'supplier:create', 'supplier:update', 'procurement:request', 'procurement:receive', 'procurement:inspect', 'supplier_report:read',
    'workorder:create', 'transaction:create'
  ],
  [Roles.STOREKEEPER]: [
    'patient:read', 'inventory:read', 'inventory:manage', 'stock:adjust', 'blood:read', 'blood:manage', 'supplier:read', 'procurement:request', 'procurement:receive', 'procurement:inspect', 'procurement:return', 'supplier_report:read',
    'workorder:create', 'transaction:create', 'supply:issue', 'asset:manage'
  ],
  [Roles.QUALITY]: [
    'patient:read', 'quality:read', 'quality:record', 'report:operational', 'blood:read',
    'workorder:create', 'transaction:create', 'complaint:create', 'complaint:manage', 'compliance:manage'
  ],
  [Roles.IT_ADMIN]: [
    'user:manage', 'role:assign', 'audit:read', 'hr:read',
    'workorder:create', 'transaction:create', 'workorder:manage'
  ],
  [Roles.DATA_PROTECTION_OFFICER]: [
    'patient:read', 'patient:export', 'audit:read', 'report:operational',
    'workorder:create', 'transaction:create'
  ],
  [Roles.INTERNAL_AUDITOR]: [
    'audit:read', 'report:financial', 'patient:read', 'invoice:read',
    'workorder:create', 'transaction:create'
  ],
  // Administrative director: the daily administrative report and read access to the screens it links to.
  // No financial reports and no approval powers.
  [Roles.ADMIN_DIRECTOR]: [
    'report:admin_daily', 'report:operational', 'hr:read', 'quality:read', 'quality:record',
    'bed:read', 'admission:read', 'inventory:read', 'supplier:read', 'supplier_report:read',
    'admin_ops:read', 'workorder:create', 'workorder:manage', 'complaint:create', 'complaint:manage',
    'security:manage', 'compliance:manage', 'hotel:manage', 'fleet:manage', 'utility:manage',
    'asset:manage', 'pettycash:use', 'supply:issue', 'transaction:create'
  ],
  // Maintenance and facilities engineer: work orders, preventive maintenance, utilities, equipment.
  [Roles.FACILITY_ENGINEER]: [
    'workorder:create', 'workorder:manage', 'utility:manage', 'inventory:read', 'transaction:create', 'pettycash:use'
  ],
  // Hotel services and transport supervisor: kitchen, laundry, cleaning, pest control, waste, fleet.
  [Roles.SERVICES_SUPERVISOR]: [
    'hotel:manage', 'fleet:manage', 'workorder:create', 'complaint:create', 'transaction:create', 'pettycash:use', 'inventory:read'
  ],
  // Security officer: visitor log and security incidents.
  [Roles.SECURITY_OFFICER]: [
    'security:manage', 'workorder:create', 'complaint:create', 'transaction:create'
  ],
  // Human resources: employees, attendance, leaves and payroll preparation. Approval and payment stay with finance.
  [Roles.HR_MANAGER]: [
    'hr:read', 'hr:manage', 'employee:read', 'employee:manage',
    'workorder:create', 'transaction:create', 'complaint:create'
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

const SYSTEM_ROLES = [Roles.SUPER_ADMIN, Roles.IT_ADMIN];

/** Staff roles a grantor may hand out without holding their permissions. */
const GRANTABLE = {
  [Roles.IT_ADMIN]: [
    Roles.RECEPTION, Roles.RECEPTION_SUPERVISOR, Roles.DOCTOR, Roles.NURSE, Roles.LAB_TECH,
    Roles.RADIOLOGY_TECH, Roles.PHARMACIST, Roles.STOREKEEPER, Roles.QUALITY,
    Roles.FACILITY_ENGINEER, Roles.SERVICES_SUPERVISOR, Roles.SECURITY_OFFICER
  ],
  [Roles.MEDICAL_DIRECTOR]: [Roles.DOCTOR, Roles.NURSE, Roles.LAB_TECH, Roles.RADIOLOGY_TECH]
};

function canGrantRole(grantorRoles = [], role) {
  if (grantorRoles.includes(Roles.SUPER_ADMIN)) return true;
  if (SYSTEM_ROLES.includes(role)) return false;
  if (grantorRoles.includes(Roles.GENERAL_MANAGER)) return true;
  if (grantorRoles.some((r) => (GRANTABLE[r] || []).includes(role))) return true;
  return (RolePermissions[role] || []).every((p) => hasPermission(grantorRoles, p));
}

function permissionsFor(roles = []) {
  return Object.keys(Permissions).filter((p) => hasPermission(roles, p));
}

/**
 * Service prices and amounts are shown only to reception and the accounts side (treasury,
 * accounting, finance and general management, internal audit). Nurses, doctors, technicians and
 * everyone else work with services without seeing what they cost.
 */
const PRICE_ROLES = new Set([
  Roles.SUPER_ADMIN, Roles.GENERAL_MANAGER, Roles.FINANCIAL_DIRECTOR, Roles.ACCOUNTANT,
  Roles.CASHIER, Roles.CASHIER_SUPERVISOR, Roles.RECEPTION, Roles.RECEPTION_SUPERVISOR,
  Roles.INTERNAL_AUDITOR
]);
function canSeePrices(userRoles = []) {
  return (userRoles || []).some((r) => PRICE_ROLES.has(r));
}

module.exports = {
  Roles,
  PRICE_ROLES,
  canSeePrices,
  Permissions,
  RolePermissions,
  hasPermission,
  canGrantRole,
  permissionsFor
};
