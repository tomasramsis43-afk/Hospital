/** What the app shell shows: screens with the roles that may open them, sidebar groups, icons. (Was in nav.js.) */
/** [path, Arabic, English, roles allowed ('*' = everyone; super_admin sees all)] */
export type ScreenRow = [string, string, string, string[] | '*'];

export const SCREENS: ScreenRow[] = [
  ['home', 'مساحة عملي', 'My workspace', '*'],
  ['account', 'حسابي', 'My account', '*'],
  ['reception', 'الاستقبال', 'Reception', ['reception', 'reception_supervisor']],
  ['patient-file', 'ملف المريض', 'Patient file', ['reception', 'reception_supervisor', 'doctor', 'nurse', 'medical_director', 'general_manager']],
  ['clinic-schedules', 'جداول العيادات', 'Clinic schedules', ['reception_supervisor', 'medical_director', 'general_manager']],
  ['dashboard', 'لوحة القيادة', 'Dashboard', ['general_manager', 'medical_director', 'financial_director', 'accountant']],
  ['cashier', 'الخزينة', 'Cashier', ['cashier', 'cashier_supervisor', 'financial_director', 'accountant']],
  ['waiting-receipt', 'إيصال الانتظار', 'Waiting receipt', ['cashier', 'cashier_supervisor']],
  ['queue-display', 'شاشة الانتظار', 'Waiting room display', ['reception', 'reception_supervisor', 'nurse', 'general_manager']],
  ['doctor', 'العيادات', 'Clinics', ['doctor', 'medical_director', 'nurse']],
  ['lab', 'المعمل', 'Laboratory', ['lab_tech', 'medical_director', 'doctor']],
  ['radiology', 'الأشعة', 'Radiology', ['radiology_tech', 'medical_director', 'doctor']],
  ['er', 'الطوارئ', 'Emergency', ['doctor', 'nurse', 'reception', 'reception_supervisor', 'medical_director', 'general_manager']],
  ['ward', 'الداخلي', 'Inpatient', ['nurse', 'doctor', 'medical_director', 'admin_director', 'general_manager']],
  ['or', 'العمليات', 'Operating Rooms', ['doctor', 'medical_director', 'nurse', 'general_manager', 'financial_director']],
  ['inventory', 'المخازن', 'Inventory', ['pharmacist', 'storekeeper', 'general_manager']],
  ['suppliers', 'الموردون والمشتريات', 'Suppliers & Procurement', ['pharmacist', 'storekeeper', 'accountant', 'financial_director', 'general_manager', 'admin_director']],
  ['supplier-reports', 'تقارير الموردين', 'Supplier reports', ['storekeeper', 'accountant', 'financial_director', 'general_manager']],
  ['pharmacy', 'الصيدلية', 'Pharmacy', ['pharmacist', 'storekeeper']],
  ['equipment', 'صيانة الأجهزة', 'Equipment', ['it_admin', 'general_manager', 'admin_director', 'facility_engineer', 'storekeeper']],
  ['contracts', 'التعاقدات', 'Contracts', ['financial_director', 'accountant', 'general_manager']],
  ['blood-bank', 'بنك الدم', 'Blood Bank', ['lab_tech', 'medical_director', 'nurse', 'pharmacist', 'storekeeper', 'quality', 'general_manager']],
  ['quality', 'الجودة', 'Quality', ['quality', 'medical_director', 'general_manager', 'admin_director']],
  ['hr', 'الموارد البشرية', 'HR', ['general_manager', 'it_admin', 'admin_director', 'hr_manager', 'accountant', 'financial_director']],
  ['organization', 'الهيكل والتكليفات', 'Organization & assignments', ['general_manager', 'it_admin', 'medical_director', 'reception_supervisor']],
  ['accounting', 'المحاسبة', 'Accounting', ['accountant', 'financial_director', 'general_manager', 'internal_auditor']],
  ['doctor-statement', 'كشف حساب الطبيب', 'Doctor statement', ['accountant', 'financial_director']],
  ['cash-statement', 'كشف حساب الخزنة', 'Cash statement', ['accountant', 'financial_director', 'general_manager', 'internal_auditor']],
  ['management', 'لوحة الإدارة', 'Management', ['general_manager', 'medical_director', 'financial_director', 'accountant']],
  ['reports', 'التقارير', 'Reports', ['general_manager', 'medical_director', 'financial_director', 'accountant', 'quality', 'internal_auditor']],
  ['services', 'إدارة الخدمات والأسعار', 'Services & pricing', ['financial_director', 'general_manager']],
  ['settings', 'الإعدادات والموظفين', 'Settings & HR', ['general_manager', 'it_admin']],
  ['admin-daily', 'التقرير الإداري اليومي', 'Administrative daily report', ['admin_director', 'general_manager']],
  ['admin-kpis', 'مؤشرات الإدارة', 'Administrative indicators', ['admin_director', 'general_manager', 'financial_director']],
  ['maintenance', 'الصيانة والمرافق', 'Maintenance & utilities', '*'],
  ['complaints', 'الشكاوى والمقترحات', 'Complaints & suggestions', ['reception', 'reception_supervisor', 'nurse', 'quality', 'admin_director', 'general_manager', 'medical_director', 'services_supervisor', 'security_officer']],
  ['security', 'الأمن والزوار', 'Security & visitors', ['security_officer', 'admin_director', 'general_manager']],
  ['compliance', 'التراخيص والعقود والتفتيش', 'Licenses, contracts & inspections', ['admin_director', 'general_manager', 'quality']],
  ['hotel-services', 'الخدمات الفندقية', 'Hotel services', ['services_supervisor', 'admin_director', 'general_manager']],
  ['fleet', 'الحركة والإسعاف', 'Fleet & ambulance', ['services_supervisor', 'admin_director', 'general_manager']],
  ['fixed-assets', 'الأصول الثابتة', 'Fixed assets', ['admin_director', 'general_manager', 'financial_director', 'accountant', 'storekeeper']],
  ['admin-purchasing', 'المشتريات الإدارية والعهد', 'Admin purchasing & petty cash', ['admin_director', 'general_manager', 'financial_director', 'accountant', 'storekeeper', 'facility_engineer', 'services_supervisor']],
  ['approvals', 'الاعتمادات', 'Approvals', ['general_manager', 'medical_director', 'financial_director', 'accountant']],
  ['audit', 'سجل التدقيق', 'Audit log', ['general_manager', 'medical_director', 'financial_director', 'accountant', 'it_admin', 'data_protection_officer', 'internal_auditor']],
  ['transactions', 'المعاملات بين الأقسام', 'Inter-department transactions', '*']
];

export const GROUPS: Array<[string, string, string[]]> = [
  ['نظرة عامة', 'Overview', ['home', 'dashboard', 'management', 'approvals']],
  ['الاستقبال والمرضى', 'Front desk & patients', ['reception', 'patient-file', 'clinic-schedules', 'waiting-receipt', 'queue-display']],
  ['العيادات والخدمات الطبية', 'Clinical services', ['doctor', 'lab', 'radiology', 'pharmacy', 'blood-bank']],
  ['الطوارئ والتنويم والعمليات', 'Acute care', ['er', 'ward', 'or']],
  ['المالية', 'Finance', ['cashier', 'cash-statement', 'accounting', 'doctor-statement', 'contracts', 'services']],
  ['الشؤون الإدارية', 'Administrative affairs', ['admin-daily', 'admin-kpis', 'maintenance', 'complaints', 'transactions', 'security', 'compliance', 'hotel-services', 'fleet', 'fixed-assets', 'admin-purchasing']],
  ['الإدارة والدعم', 'Operations', ['inventory', 'suppliers', 'supplier-reports', 'equipment', 'quality', 'hr', 'reports', 'audit', 'settings']]
];

/** Fallback dock order for roles without their own list. */
export const PINNED = ['home', 'reception', 'patient-file', 'doctor', 'lab', 'radiology', 'pharmacy', 'cashier', 'dashboard', 'er', 'ward'];

/**
 * The dock per role, in order. A user with several roles gets the lists merged in order without repeats,
 * then filtered by what they may open. The dock shows as many as fit; the rest stay in the full menu.
 */
export const DOCK_BY_ROLE: Record<string, string[]> = {
  hr_manager: ['home', 'hr'],
  internal_auditor: ['home', 'audit', 'reports', 'accounting', 'cash-statement'],
  data_protection_officer: ['home', 'audit'],
  super_admin: ['home', 'dashboard', 'reception', 'patient-file', 'doctor', 'cashier', 'lab', 'ward', 'er', 'pharmacy', 'reports', 'settings'],
  general_manager: ['home', 'dashboard', 'management', 'reports', 'patient-file', 'cashier', 'ward', 'hr', 'admin-daily', 'quality'],
  medical_director: ['home', 'dashboard', 'patient-file', 'doctor', 'ward', 'er', 'lab', 'radiology', 'or', 'quality', 'reports'],
  financial_director: ['home', 'dashboard', 'management', 'cashier', 'accounting', 'cash-statement', 'doctor-statement', 'contracts', 'reports'],
  accountant: ['home', 'accounting', 'cashier', 'cash-statement', 'doctor-statement', 'contracts', 'suppliers', 'reports'],
  cashier: ['home', 'cashier', 'waiting-receipt'],
  cashier_supervisor: ['home', 'cashier', 'waiting-receipt'],
  reception: ['home', 'reception', 'patient-file', 'waiting-receipt', 'queue-display', 'er', 'complaints'],
  reception_supervisor: ['home', 'reception', 'patient-file', 'clinic-schedules', 'waiting-receipt', 'queue-display', 'er', 'organization'],
  doctor: ['home', 'doctor', 'patient-file', 'lab', 'radiology', 'er', 'ward', 'or'],
  nurse: ['home', 'ward', 'er', 'patient-file', 'doctor', 'or', 'blood-bank', 'queue-display'],
  lab_tech: ['home', 'lab', 'blood-bank'],
  radiology_tech: ['home', 'radiology'],
  pharmacist: ['home', 'pharmacy', 'inventory', 'suppliers'],
  storekeeper: ['home', 'inventory', 'suppliers', 'supplier-reports', 'fixed-assets', 'admin-purchasing'],
  quality: ['home', 'quality', 'complaints', 'compliance', 'reports'],
  it_admin: ['home', 'settings', 'hr', 'organization', 'equipment'],
  admin_director: ['home', 'admin-daily', 'admin-kpis', 'maintenance', 'complaints', 'transactions', 'hr', 'ward', 'quality'],
  facility_engineer: ['home', 'maintenance', 'equipment', 'admin-purchasing', 'transactions'],
  services_supervisor: ['home', 'hotel-services', 'fleet', 'complaints', 'admin-purchasing', 'transactions'],
  security_officer: ['home', 'security', 'complaints', 'transactions']
};

/** Short dock labels where the full screen name does not fit under an icon: [Arabic, English]. */
export const DOCK_SHORT: Record<string, [string, string]> = {
  home: ['الرئيسية', 'Home'],
  dashboard: ['القيادة', 'Dashboard'],
  'patient-file': ['ملف المريض', 'Patient'],
  'clinic-schedules': ['الجداول', 'Schedules'],
  'waiting-receipt': ['الإيصال', 'Receipt'],
  'queue-display': ['شاشة الدور', 'Queue'],
  lab: ['المعمل', 'Lab'],
  ward: ['الداخلي', 'Wards'],
  or: ['العمليات', 'OR'],
  suppliers: ['الموردون', 'Suppliers'],
  'supplier-reports': ['تقارير الموردين', 'Supplier rpt'],
  equipment: ['الأجهزة', 'Equipment'],
  'blood-bank': ['بنك الدم', 'Blood'],
  organization: ['الهيكل', 'Structure'],
  'doctor-statement': ['حساب الطبيب', 'Dr statement'],
  'cash-statement': ['كشف الخزنة', 'Cash stmt'],
  management: ['الإدارة', 'Management'],
  services: ['الأسعار', 'Prices'],
  settings: ['الإعدادات', 'Settings'],
  'admin-daily': ['اليومي', 'Daily'],
  'admin-kpis': ['المؤشرات', 'KPIs'],
  maintenance: ['الصيانة', 'Maintenance'],
  complaints: ['الشكاوى', 'Complaints'],
  security: ['الأمن', 'Security'],
  compliance: ['التراخيص', 'Licenses'],
  'hotel-services': ['الفندقية', 'Hotel'],
  fleet: ['الحركة', 'Fleet'],
  'fixed-assets': ['الأصول', 'Assets'],
  'admin-purchasing': ['المشتريات', 'Purchasing'],
  transactions: ['المعاملات', 'Requests']
};

/** Screens for the dock, in role order, limited to what the user may open. */
export function dockFor(roles: string[], screens: ScreenRow[]): ScreenRow[] {
  const byPath = new Map(screens.map((row) => [row[0], row]));
  const order: string[] = [];
  for (const role of roles) for (const p of DOCK_BY_ROLE[role] || []) if (!order.includes(p)) order.push(p);
  if (!order.length) order.push(...PINNED, ...screens.map((row) => row[0]));
  return [...new Set(order)].map((p) => byPath.get(p)).filter((r): r is ScreenRow => !!r);
}

/** Quick actions in the command palette: [path, Arabic, English]. */
export const ACTIONS: Array<[string, string, string]> = [
  ['reception', 'تسجيل مريض جديد وفتح زيارة', 'Register a patient and open a visit'],
  ['patient-file', 'فتح ملف مريض', 'Open a patient file'],
  ['cashier', 'طلبات الدفع في الخزينة', 'Payment requests at the cashier'],
  ['doctor', 'قائمة مرضى العيادة', 'Clinic patient list'],
  ['lab', 'عينات بانتظار النتيجة', 'Samples awaiting results'],
  ['hr', 'مسير الرواتب والسلف', 'Payroll and advances'],
  ['reports', 'التقارير اليومية', 'Daily reports']
];

/** [Arabic, English] */
export const ROLE_NAMES: Record<string, [string, string]> = {
  super_admin: ['مدير النظام', 'System Admin'],
  hr_manager: ['مدير الموارد البشرية', 'HR Manager'],
  general_manager: ['المدير العام', 'General Manager'],
  medical_director: ['المدير الطبي', 'Medical Director'],
  financial_director: ['المدير المالي', 'Financial Director'],
  accountant: ['محاسب', 'Accountant'],
  cashier: ['خزينة', 'Cashier'],
  cashier_supervisor: ['مشرف خزينة', 'Cashier Supervisor'],
  reception: ['استقبال', 'Reception'],
  reception_supervisor: ['مشرف استقبال', 'Reception Supervisor'],
  doctor: ['طبيب', 'Doctor'],
  nurse: ['تمريض', 'Nurse'],
  lab_tech: ['فني معمل', 'Lab Technician'],
  radiology_tech: ['فني أشعة', 'Radiology Technician'],
  pharmacist: ['صيدلي', 'Pharmacist'],
  storekeeper: ['أمين مخزن', 'Storekeeper'],
  quality: ['الجودة', 'Quality'],
  data_protection_officer: ['حماية البيانات', 'Data Protection'],
  internal_auditor: ['مراجع داخلي', 'Internal Auditor'],
  it_admin: ['مسؤول تقنية المعلومات', 'IT Admin'],
  admin_director: ['مدير إداري', 'Administrative Director'],
  facility_engineer: ['مهندس صيانة ومرافق', 'Facilities Engineer'],
  services_supervisor: ['مشرف الخدمات الفندقية والحركة', 'Hotel Services Supervisor'],
  security_officer: ['مسؤول الأمن', 'Security Officer']
};

/** SVG content (24×24 viewBox) per screen. */
export const ICONS: Record<string, string> = {
  account: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  'clinic-schedules': '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 15l2 2 4-4"/>',
  reception: '<path d="M15 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
  'patient-file': '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8M8 9h2"/>',
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/>',
  cashier: '<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 10h20"/><path d="M6 15h4"/>',
  'queue-display': '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  'waiting-receipt': '<path d="M6 3h12a1 1 0 0 1 1 1v17l-3-2-2 2-2-2-2 2-3-2V4a1 1 0 0 1 1-1z"/><path d="M9 8h6M9 12h6"/>',
  doctor: '<path d="M4 3v5a4 4 0 0 0 8 0V3"/><path d="M8 12v3a5 5 0 0 0 10 0v-2"/><circle cx="19" cy="10" r="2"/>',
  lab: '<path d="M9 3h6"/><path d="M10 3v6l-5.5 9a2 2 0 0 0 1.7 3h11.6a2 2 0 0 0 1.7-3L14 9V3"/><path d="M7.5 15h9"/>',
  radiology: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18"/><circle cx="12" cy="12" r="4"/>',
  er: '<path d="M3 12h4l2-5 3 10 2-5h5"/>',
  ward: '<path d="M3 18v-8a2 2 0 0 1 2-2h8a3 3 0 0 1 3 3v7"/><path d="M3 18h18"/><path d="M7 11V8"/><circle cx="7" cy="6" r="1.5"/>',
  or: '<path d="M4 20l6-6"/><path d="M14 4l6 6"/><path d="M14 10l-6 6"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="7" r="2"/>',
  inventory: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/>',
  suppliers: '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="10" r="2.5"/><path d="M3 20a6 6 0 0112 0M14 20a5 5 0 017 0"/>',
  'supplier-reports': '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/><path d="M4 7l5-3 6 4 5-5"/>',
  pharmacy: '<path d="M9 3h6v4H9zM10 11h4v10h-4zM7 11h10v2H7z"/>',
  equipment: '<path d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  contracts: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8M8 11h8M8 15h5"/>',
  'blood-bank': '<path d="M12 3c-3 4-6 7-6 10a6 6 0 0012 0c0-3-3-6-6-10z"/>',
  quality: '<path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7l8-4z"/><path d="M9 12l2 2 4-4"/>',
  hr: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  organization: '<path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6"/>',
  audit: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3M8 11h6M8 8h6M8 14h4"/>',
  approvals: '<path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/>',
  'doctor-statement': '<path d="M6 3h9l4 4v14H6z"/><path d="M9 12h6M9 16h6M12 9v0"/>',
  'cash-statement': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10M7 13h6M7 17h8"/><circle cx="17" cy="17" r="2"/>',
  accounting: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10M7 12h6M7 16h8"/>',
  management: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  'admin-daily': '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 3v3h8V3"/><path d="M8 12l2 2 4-4M8 17h8"/>',
  'admin-kpis': '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/><circle cx="19" cy="6" r="2"/>',
  maintenance: '<path d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z"/>',
  complaints: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v4M12 14h.01"/>',
  security: '<path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7l8-4z"/><circle cx="12" cy="11" r="2.5"/>',
  compliance: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><circle cx="12" cy="14" r="3"/><path d="M10.5 16.5 9 20l3-1 3 1-1.5-3.5"/>',
  'hotel-services': '<path d="M3 11h18M5 11V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v4M4 11v8M20 11v8M4 16h16"/>',
  fleet: '<rect x="1" y="7" width="14" height="10" rx="2"/><path d="M15 10h4l3 3v4h-7z"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/><path d="M8 10v4M6 12h4"/>',
  'fixed-assets': '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/>',
  'admin-purchasing': '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18M16 10a4 4 0 0 1-8 0"/>',
  transactions: '<path d="M17 3l4 4-4 4"/><path d="M3 7h18"/><path d="M7 21l-4-4 4-4"/><path d="M21 17H3"/>',
  reports: '<path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20H2"/>',
  services: '<path d="M12 2v4M12 18v4M2 12h4M18 12h4"/><circle cx="12" cy="12" r="4"/><path d="M19.1 4.9l-2.8 2.8M7.7 16.3l-2.8 2.8M19.1 19.1l-2.8-2.8M7.7 7.7L4.9 4.9"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/>'
};
