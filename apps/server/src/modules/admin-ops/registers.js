/**
 * The administrative registers, declared for engine.js. Arabic labels are the source text; the
 * screens translate them in English mode like every other screen.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');

const TODAY = "(now() AT TIME ZONE 'Africa/Cairo')::date";
const hours = (a, b) => `ROUND((EXTRACT(EPOCH FROM (${a} - ${b})) / 3600)::numeric, 1)`;
const minutes = (a, b) => `ROUND((EXTRACT(EPOCH FROM (${a} - ${b})) / 60)::numeric)`;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());

const PRIORITY = [['urgent', 'عاجل'], ['high', 'عالي'], ['normal', 'عادي'], ['low', 'منخفض']];
const WO_CATEGORY = [
  ['electrical', 'كهرباء'], ['plumbing', 'سباكة'], ['hvac', 'تكييف وتهوية'], ['carpentry', 'نجارة'], ['civil', 'أعمال مدنية'],
  ['elevator', 'مصاعد'], ['medical_equipment', 'أجهزة طبية'], ['medical_gas', 'غازات طبية'], ['it', 'حاسب وشبكات'], ['other', 'أخرى']
];
const LINEN = [
  ['sheet', 'ملاية'], ['pillow_case', 'كيس مخدة'], ['blanket', 'بطانية'], ['gown', 'جاون مريض'], ['towel', 'فوطة'],
  ['scrubs', 'ملابس عمليات'], ['drape', 'مفرش عمليات'], ['curtain', 'ستارة'], ['other', 'أخرى']
];

const vehiclesStatus = async (client, vehicleId, status) =>
  client.query('UPDATE vehicles SET status = $1, updated_at = NOW() WHERE id = $2', [status, vehicleId]);
const bumpOdometer = async (client, vehicleId, km) => {
  if (km == null) return;
  await client.query('UPDATE vehicles SET odometer = GREATEST(odometer, $1), updated_at = NOW() WHERE id = $2', [km, vehicleId]);
};

const registers = {
  // ================= 1. Maintenance =================
  'work-orders': {
    title: 'أوامر الشغل', table: 'work_orders', audit: 'work_order',
    number: { prefix: 'WO', seq: 'work_order_seq' },
    perms: { read: ['workorder:create', 'workorder:manage', 'admin_ops:read'], create: 'workorder:create', write: 'workorder:manage' },
    dateField: 'reportedAt', order: "CASE t.status WHEN 'open' THEN 0 WHEN 'assigned' THEN 1 WHEN 'in_progress' THEN 1 WHEN 'on_hold' THEN 2 ELSE 3 END, CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.reported_at DESC",
    label: "t.number || ' — ' || t.title",
    status: {
      values: [['open', 'مفتوح'], ['assigned', 'مُسند لفني'], ['in_progress', 'جاري التنفيذ'], ['on_hold', 'معلق'],
        ['completed', 'تم الإصلاح'], ['closed', 'مغلق'], ['cancelled', 'ملغي']],
      open: ['open', 'assigned', 'in_progress', 'on_hold']
    },
    closedStatuses: ['closed', 'cancelled'],
    fields: {
      title: { label: 'العطل', type: 'text', required: true },
      category: { label: 'النوع', type: 'enum', values: WO_CATEGORY, default: 'other' },
      priority: { label: 'الأولوية', type: 'enum', values: PRIORITY, default: 'normal' },
      location: { label: 'المكان', type: 'text' },
      departmentId: { label: 'القسم', type: 'department' },
      assetId: { label: 'الجهاز', type: 'asset', hint: 'إن كان العطل في جهاز مسجل' },
      description: { label: 'الوصف', type: 'textarea' },
      reporterName: { label: 'المبلّغ', type: 'text', max: 160 },
      source: { label: 'المصدر', type: 'enum', values: [['corrective', 'بلاغ عطل'], ['preventive', 'صيانة وقائية']], create: false, edit: false },
      assignee: { label: 'الفني المسؤول', type: 'text', max: 160, create: false, edit: false },
      reportedAt: { label: 'وقت البلاغ', type: 'datetime', create: false, edit: false }
    },
    stamps: ['assigned_at', 'started_at', 'completed_at', 'closed_at'],
    computed: {
      responseMinutes: minutes('COALESCE(t.started_at, t.assigned_at)', 't.reported_at'),
      repairMinutes: minutes('t.completed_at', 'COALESCE(t.started_at, t.reported_at)')
    },
    numericComputed: ['responseMinutes', 'repairMinutes'],
    actions: {
      assign: { label: 'إسناد لفني', from: ['open', 'assigned', 'on_hold'], to: 'assigned', stamps: { assigned_at: 'keep' },
        fields: { assignee: { required: true } } },
      start: { label: 'بدء التنفيذ', from: ['assigned', 'on_hold'], to: 'in_progress', stamps: { assigned_at: 'keep', started_at: 'keep' } },
      hold: { label: 'تعليق', from: ['assigned', 'in_progress'], to: 'on_hold',
        fields: { holdReason: { label: 'سبب التعليق', type: 'text', max: 500, required: true } } },
      complete: { label: 'تم الإصلاح', tone: 'primary', from: ['open', 'assigned', 'in_progress', 'on_hold'], to: 'completed',
        stamps: { assigned_at: 'keep', started_at: 'keep', completed_at: 'set' },
        fields: { resolution: { label: 'ما تم عمله', type: 'textarea', required: true }, cost: { label: 'التكلفة', type: 'money' } } },
      close: { label: 'إغلاق', from: ['completed'], to: 'closed', stamps: { closed_at: 'set' } },
      reopen: { label: 'إعادة فتح', from: ['completed'], to: 'in_progress', set: { completed_at: null } },
      cancel: { label: 'إلغاء', tone: 'danger', from: ['open', 'assigned', 'on_hold'], to: 'cancelled', stamps: { cancelled_at: 'set' },
        fields: { cancelReason: { label: 'سبب الإلغاء', type: 'text', max: 500, required: true } } }
    }
  },
  'pm-plans': {
    title: 'خطط الصيانة الوقائية', table: 'pm_plans', audit: 'pm_plan',
    perms: { read: ['workorder:manage', 'admin_ops:read'], write: 'workorder:manage' },
    order: 't.is_active DESC, t.next_due', label: "t.title", optionsWhere: 't.is_active',
    deletable: true,
    fields: {
      title: { label: 'المهمة', type: 'text', required: true },
      category: { label: 'النوع', type: 'enum', values: WO_CATEGORY, default: 'other' },
      assetId: { label: 'الجهاز', type: 'asset' },
      location: { label: 'المكان', type: 'text' },
      frequencyDays: { label: 'التكرار (أيام)', type: 'int', min: 1, max: 3660, required: true },
      nextDue: { label: 'الموعد القادم', type: 'date', required: true },
      assignee: { label: 'المسؤول', type: 'text', max: 160 },
      checklist: { label: 'بنود الفحص', type: 'textarea' },
      isActive: { label: 'فعالة', type: 'bool', create: false, edit: true }
    },
    computed: { daysLeft: `t.next_due - ${TODAY}`, lastDone: "(SELECT to_char(max(e.done_on), 'YYYY-MM-DD') FROM pm_executions e WHERE e.plan_id = t.id)" },
    actions: {
      execute: {
        label: 'تسجيل التنفيذ', tone: 'primary',
        fields: {
          doneOn: { label: 'تاريخ التنفيذ', type: 'date', required: true, default: today, virtual: true },
          performedBy: { label: 'المنفذ', type: 'text', max: 160, virtual: true },
          notes: { label: 'ملاحظات', type: 'textarea', virtual: true }
        },
        check: async (client, plan, v) => {
          if (!plan.isActive) throw new AppError(ErrorCodes.CONFLICT, 'الخطة موقوفة', 409);
          if (v.doneOn > today()) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تاريخ التنفيذ في المستقبل', 400);
        },
        // Done on or before the due date counts as on time; the next due date runs from the day it was done.
        handler: async (client, plan, v, user) => {
          await client.query(
            `INSERT INTO pm_executions (plan_id, due_date, done_on, on_time, performed_by_name, notes, branch_id, created_by)
             VALUES ($1, $2, $3, $3::date <= $2::date, $4, $5, $6, $7)`,
            [plan.id, plan.nextDue, v.doneOn, v.performedBy || null, v.notes || null, user?.branchId || 1, user?.id ?? null]);
          await client.query('UPDATE pm_plans SET next_due = $1::date + frequency_days, updated_at = NOW() WHERE id = $2', [v.doneOn, plan.id]);
        }
      }
    }
  },
  'pm-executions': {
    title: 'سجل تنفيذ الصيانة الوقائية', table: 'pm_executions', readOnly: true,
    perms: { read: ['workorder:manage', 'admin_ops:read'], write: 'workorder:manage' },
    dateField: 'doneOn', order: 't.done_on DESC, t.id DESC', label: "t.id::text",
    fields: {
      planId: { label: 'الخطة', type: 'ref', ref: 'pm-plans', col: 'plan_id' },
      dueDate: { label: 'كان مستحقاً', type: 'date' },
      doneOn: { label: 'نُفذ في', type: 'date' },
      onTime: { label: 'في موعده', type: 'bool' },
      performedByName: { label: 'المنفذ', type: 'text' },
      notes: { label: 'ملاحظات', type: 'textarea' }
    }
  },

  // ================= 2. Complaints =================
  complaints: {
    title: 'الشكاوى والمقترحات', table: 'complaints', audit: 'complaint',
    number: { prefix: 'CMP', seq: 'complaint_seq' },
    // Staff who only record complaints see the ones they recorded; the whole register is for those who handle them.
    perms: { read: ['complaint:create', 'complaint:manage', 'admin_ops:read'], readAll: ['complaint:manage', 'admin_ops:read'], create: 'complaint:create', write: 'complaint:manage' },
    dateField: 'receivedAt', order: "CASE t.status WHEN 'new' THEN 0 WHEN 'assigned' THEN 1 ELSE 2 END, t.received_at DESC",
    label: "t.number",
    status: { values: [['new', 'جديدة'], ['assigned', 'محولة للمسؤول'], ['resolved', 'تم الحل'], ['closed', 'مغلقة']], open: ['new', 'assigned'] },
    closedStatuses: ['closed'],
    fields: {
      kind: { label: 'النوع', type: 'enum', values: [['complaint', 'شكوى'], ['suggestion', 'مقترح'], ['praise', 'شكر']], default: 'complaint' },
      channel: { label: 'الوسيلة', type: 'enum', default: 'in_person', values: [['in_person', 'حضورياً'], ['phone', 'هاتف'], ['box', 'صندوق الشكاوى'],
        ['email', 'بريد إلكتروني'], ['social', 'تواصل اجتماعي'], ['hotline', 'الخط الساخن']] },
      party: { label: 'مقدم الشكوى', type: 'enum', default: 'patient', values: [['patient', 'مريض'], ['visitor', 'زائر أو مرافق'], ['staff', 'موظف'], ['other', 'أخرى']] },
      partyName: { label: 'الاسم', type: 'text', max: 160 },
      phone: { label: 'الهاتف', type: 'text', max: 30 },
      patientRef: { label: 'رقم ملف المريض', type: 'text', max: 60 },
      departmentId: { label: 'القسم المعني', type: 'department' },
      category: { label: 'التصنيف', type: 'enum', default: 'other', values: [['waiting', 'الانتظار'], ['staff_behavior', 'تعامل الموظفين'],
        ['medical', 'الرعاية الطبية'], ['nursing', 'التمريض'], ['cleanliness', 'النظافة'], ['food', 'الطعام'], ['billing', 'الحسابات والفواتير'],
        ['facility', 'المبنى والمرافق'], ['appointments', 'المواعيد'], ['security', 'الأمن'], ['other', 'أخرى']] },
      priority: { label: 'الأولوية', type: 'enum', values: [['urgent', 'عاجلة'], ['high', 'عالية'], ['normal', 'عادية']], default: 'normal' },
      description: { label: 'التفاصيل', type: 'textarea', required: true },
      assignedTo: { label: 'المسؤول عن الحل', type: 'text', max: 160, create: false, edit: false },
      resolution: { label: 'الحل', type: 'textarea', create: false, edit: false },
      satisfaction: { label: 'رضا مقدم الشكوى (1-5)', type: 'int', min: 1, max: 5, create: false, edit: false },
      receivedAt: { label: 'وقت الاستلام', type: 'datetime', create: false, edit: false }
    },
    stamps: ['assigned_at', 'resolved_at', 'closed_at'],
    computed: {
      resolutionHours: hours('t.resolved_at', 't.received_at'),
      overdue: "t.status IN ('new','assigned') AND t.kind = 'complaint' AND now() - t.received_at > interval '72 hours'"
    },
    numericComputed: ['resolutionHours'],
    actions: {
      assign: { label: 'تحويل للمسؤول', from: ['new', 'assigned'], to: 'assigned', stamps: { assigned_at: 'keep' },
        fields: { assignedTo: { required: true }, departmentId: {} } },
      resolve: { label: 'تم الحل', tone: 'primary', from: ['new', 'assigned'], to: 'resolved', stamps: { resolved_at: 'set' },
        fields: { resolution: { required: true } } },
      reopen: { label: 'إعادة فتح', from: ['resolved'], to: 'assigned', set: { resolved_at: null } },
      close: { label: 'إغلاق', from: ['resolved'], to: 'closed', stamps: { closed_at: 'set' }, fields: { satisfaction: {} } }
    }
  },

  // ================= 3. Security =================
  visitors: {
    title: 'سجل الزوار', table: 'visitor_log', audit: 'visitor',
    perms: { read: ['security:manage', 'admin_ops:read'], write: 'security:manage' },
    dateField: 'checkInAt', order: "CASE t.status WHEN 'in' THEN 0 ELSE 1 END, t.check_in_at DESC", label: 't.visitor_name',
    status: { values: [['in', 'داخل المستشفى'], ['out', 'خرج']], open: ['in'] },
    closedStatuses: ['out'],
    fields: {
      visitorName: { label: 'اسم الزائر', type: 'text', max: 160, required: true },
      phone: { label: 'الهاتف', type: 'text', max: 30 },
      idRef: { label: 'رقم الهوية أو الكارنيه', type: 'text', max: 40 },
      purpose: { label: 'الغرض', type: 'enum', default: 'patient_visit', values: [['patient_visit', 'زيارة مريض'], ['companion', 'مرافق'],
        ['business', 'عمل'], ['delivery', 'توريد أو توصيل'], ['contractor', 'مقاول أو صيانة'], ['interview', 'مقابلة'], ['other', 'أخرى']] },
      host: { label: 'المزار (مريض أو موظف)', type: 'text' },
      departmentId: { label: 'القسم', type: 'department' },
      badgeNo: { label: 'رقم بطاقة الزائر', type: 'text', max: 20 },
      checkInAt: { label: 'وقت الدخول', type: 'datetime', create: false, edit: false }
    },
    stamps: ['check_out_at'],
    computed: { minutesInside: minutes('COALESCE(t.check_out_at, now())', 't.check_in_at') },
    numericComputed: ['minutesInside'],
    actions: { checkout: { label: 'تسجيل خروج', tone: 'primary', from: ['in'], to: 'out', stamps: { check_out_at: 'set' } } }
  },
  'security-incidents': {
    title: 'البلاغات الأمنية', table: 'security_incidents', audit: 'security_incident',
    number: { prefix: 'SEC', seq: 'security_incident_seq' },
    perms: { read: ['security:manage', 'admin_ops:read'], write: 'security:manage' },
    dateField: 'occurredAt', order: "CASE t.status WHEN 'closed' THEN 1 ELSE 0 END, t.occurred_at DESC", label: 't.number',
    status: { values: [['open', 'مفتوح'], ['investigating', 'قيد التحقيق'], ['closed', 'مغلق']], open: ['open', 'investigating'] },
    closedStatuses: ['closed'],
    fields: {
      type: { label: 'النوع', type: 'enum', default: 'other', values: [['theft', 'سرقة'], ['violence', 'اعتداء أو عنف'], ['trespass', 'دخول غير مصرح'],
        ['fire_alarm', 'إنذار حريق'], ['lost_found', 'مفقودات'], ['parking', 'مخالفة انتظار'], ['vandalism', 'تخريب'], ['suspicious', 'اشتباه'], ['other', 'أخرى']] },
      severity: { label: 'الخطورة', type: 'enum', default: 'minor', values: [['minor', 'بسيط'], ['moderate', 'متوسط'], ['major', 'كبير']] },
      location: { label: 'المكان', type: 'text' },
      occurredAt: { label: 'وقت الحدوث', type: 'datetime', default: () => new Date().toISOString() },
      description: { label: 'الوصف', type: 'textarea', required: true },
      actionTaken: { label: 'الإجراء المتخذ', type: 'textarea' },
      policeNotified: { label: 'تم إبلاغ الشرطة', type: 'bool', default: false }
    },
    stamps: ['closed_at'],
    actions: {
      investigate: { label: 'بدء التحقيق', from: ['open'], to: 'investigating' },
      close: { label: 'إغلاق', tone: 'primary', from: ['open', 'investigating'], to: 'closed', stamps: { closed_at: 'set' },
        fields: { actionTaken: { required: true } } }
    }
  },

  // ================= 4. Compliance =================
  licenses: {
    title: 'التراخيص والموافقات الرسمية', table: 'facility_licenses', audit: 'license',
    perms: { read: ['compliance:manage', 'admin_ops:read'], write: 'compliance:manage' },
    order: 't.expiry_date', label: 't.name', deletable: true,
    fields: {
      name: { label: 'الترخيص', type: 'text', required: true },
      category: { label: 'النوع', type: 'enum', default: 'other', values: [['operating', 'ترخيص تشغيل'], ['health_ministry', 'وزارة الصحة'],
        ['civil_defense', 'الدفاع المدني'], ['radiation', 'الوقاية الإشعاعية'], ['environment', 'جهاز البيئة'], ['pharmacy', 'صيدلية'],
        ['lab', 'معمل'], ['blood_bank', 'بنك دم'], ['municipality', 'الحي والمحليات'], ['other', 'أخرى']] },
      authority: { label: 'الجهة المانحة', type: 'text', required: true },
      licenseNo: { label: 'رقم الترخيص', type: 'text', max: 80 },
      issueDate: { label: 'تاريخ الإصدار', type: 'date' },
      expiryDate: { label: 'تاريخ الانتهاء', type: 'date', required: true },
      renewalLeadDays: { label: 'التنبيه قبل (أيام)', type: 'int', min: 0, max: 730, default: 60 },
      owner: { label: 'المسؤول عن التجديد', type: 'text', max: 160 },
      renewalStatus: { label: 'التجديد', type: 'enum', values: [['none', 'لم يبدأ'], ['in_progress', 'جاري التجديد']], create: false, edit: true },
      notes: { label: 'ملاحظات', type: 'textarea' }
    },
    computed: {
      daysLeft: `t.expiry_date - ${TODAY}`,
      state: `CASE WHEN t.expiry_date < ${TODAY} THEN 'expired' WHEN t.expiry_date - ${TODAY} <= t.renewal_lead_days THEN 'expiring' ELSE 'valid' END`
    },
    actions: {
      renew: {
        label: 'تسجيل التجديد', tone: 'primary',
        fields: {
          expiryDate: { label: 'تاريخ الانتهاء الجديد', required: true },
          licenseNo: { label: 'رقم الترخيص' },
          issueDate: { label: 'تاريخ الإصدار' }
        },
        check: async (client, lic, v) => {
          if (v.expiryDate <= lic.expiryDate) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تاريخ الانتهاء الجديد يجب أن يكون بعد الحالي', 400);
        },
        set: { renewal_status: 'none' }
      }
    }
  },
  'service-contracts': {
    title: 'عقود شركات الخدمات', table: 'service_contracts', audit: 'service_contract',
    perms: { read: ['compliance:manage', 'admin_ops:read'], write: 'compliance:manage' },
    order: "CASE t.status WHEN 'active' THEN 0 ELSE 1 END, t.end_date", label: "t.vendor || COALESCE(' — ' || t.contract_no, '')",
    status: { values: [['active', 'ساري'], ['ended', 'منتهي'], ['terminated', 'مفسوخ']], open: ['active'] },
    fields: {
      vendor: { label: 'الشركة', type: 'text', required: true },
      service: { label: 'الخدمة', type: 'enum', default: 'other', values: [['cleaning', 'نظافة'], ['security', 'أمن'], ['catering', 'تغذية'],
        ['laundry', 'مغسلة'], ['maintenance', 'صيانة عامة'], ['elevators', 'مصاعد'], ['medical_gas', 'غازات طبية'], ['pest_control', 'مكافحة حشرات'],
        ['waste', 'نقل نفايات'], ['it', 'حاسب وشبكات'], ['transport', 'نقل'], ['other', 'أخرى']] },
      contractNo: { label: 'رقم العقد', type: 'text', max: 80 },
      startDate: { label: 'البداية', type: 'date', required: true },
      endDate: { label: 'النهاية', type: 'date', required: true },
      annualValue: { label: 'القيمة السنوية', type: 'money' },
      slaResponseHours: { label: 'زمن الاستجابة المتفق (ساعات)', type: 'int', min: 0, max: 10000 },
      slaTerms: { label: 'شروط مستوى الخدمة', type: 'textarea' },
      renewalNoticeDays: { label: 'التنبيه قبل (أيام)', type: 'int', min: 0, max: 730, default: 60 },
      autoRenew: { label: 'تجديد تلقائي', type: 'bool', default: false },
      notes: { label: 'ملاحظات', type: 'textarea' }
    },
    beforeSave: async (client, v, before) => {
      const start = v.startDate ?? before?.startDate;
      const end = v.endDate ?? before?.endDate;
      if (start && end && end < start) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نهاية العقد قبل بدايته', 400);
    },
    computed: {
      daysLeft: `t.end_date - ${TODAY}`,
      state: `CASE WHEN t.status <> 'active' THEN t.status WHEN t.end_date < ${TODAY} THEN 'expired' WHEN t.end_date - ${TODAY} <= t.renewal_notice_days THEN 'expiring' ELSE 'valid' END`,
      avgScore: '(SELECT ROUND(AVG(e.score)) FROM (SELECT score FROM contract_evaluations e WHERE e.contract_id = t.id ORDER BY period_month DESC LIMIT 6) e)',
      breaches: '(SELECT COALESCE(SUM(e.sla_breaches), 0) FROM contract_evaluations e WHERE e.contract_id = t.id)'
    },
    numericComputed: ['avgScore', 'breaches'],
    actions: {
      renew: { label: 'تجديد', tone: 'primary', from: ['active', 'ended'], to: 'active',
        fields: { endDate: { label: 'النهاية الجديدة', required: true }, annualValue: { label: 'القيمة السنوية' } },
        check: async (client, c, v) => {
          if (v.endDate <= c.endDate) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'النهاية الجديدة يجب أن تكون بعد الحالية', 400);
        } },
      end: { label: 'انتهى', from: ['active'], to: 'ended' },
      terminate: { label: 'فسخ', tone: 'danger', from: ['active'], to: 'terminated',
        fields: { notes: { label: 'سبب الفسخ', required: true } } }
    }
  },
  'contract-evaluations': {
    title: 'تقييم مستوى الخدمة', table: 'contract_evaluations', audit: 'contract_evaluation',
    perms: { read: ['compliance:manage', 'admin_ops:read'], write: 'compliance:manage' },
    dateField: 'periodMonth', order: 't.period_month DESC, t.id DESC', label: "t.id::text", deletable: true,
    fields: {
      contractId: { label: 'العقد', type: 'ref', ref: 'service-contracts', required: true, col: 'contract_id' },
      periodMonth: { label: 'الشهر', type: 'date', month: true, required: true },
      score: { label: 'الدرجة من 100', type: 'int', min: 0, max: 100, required: true },
      slaBreaches: { label: 'مرات مخالفة الاتفاق', type: 'int', min: 0, default: 0 },
      penalty: { label: 'الغرامة', type: 'money' },
      notes: { label: 'ملاحظات', type: 'textarea' }
    },
    beforeSave: async (client, v, before) => {
      const contract = v.contractId ?? before?.contractId;
      const month = v.periodMonth ?? before?.periodMonth;
      const { rows } = await client.query(
        'SELECT 1 FROM contract_evaluations WHERE contract_id = $1 AND period_month = $2 AND id <> $3', [contract, month, before?.id || 0]);
      if (rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'يوجد تقييم لهذا العقد في هذا الشهر', 409);
    }
  },
  inspections: {
    title: 'زيارات التفتيش', table: 'inspections', audit: 'inspection',
    perms: { read: ['compliance:manage', 'admin_ops:read'], write: 'compliance:manage' },
    dateField: 'inspectedOn', order: 't.inspected_on DESC, t.id DESC',
    label: "to_char(t.inspected_on, 'YYYY-MM-DD') || ' — ' || COALESCE(t.authority, '')",
    fields: {
      inspectedOn: { label: 'التاريخ', type: 'date', required: true, default: today },
      type: { label: 'الجهة', type: 'enum', default: 'internal', values: [['internal', 'تفتيش داخلي'], ['health_ministry', 'وزارة الصحة'],
        ['civil_defense', 'الدفاع المدني'], ['accreditation', 'اعتماد وجودة'], ['environment', 'جهاز البيئة'], ['municipality', 'الحي والمحليات'], ['other', 'أخرى']] },
      authority: { label: 'اسم الجهة أو المفتش', type: 'text' },
      departmentId: { label: 'القسم', type: 'department' },
      result: { label: 'النتيجة', type: 'enum', default: 'remarks', values: [['passed', 'مطابق'], ['remarks', 'مطابق بملاحظات'], ['failed', 'غير مطابق']] },
      summary: { label: 'الملخص', type: 'textarea' }
    },
    computed: { openFindings: "(SELECT count(*) FROM inspection_findings f WHERE f.inspection_id = t.id AND f.status <> 'closed')::int" }
  },
  'inspection-findings': {
    title: 'ملاحظات التفتيش', table: 'inspection_findings', audit: 'inspection_finding',
    perms: { read: ['compliance:manage', 'admin_ops:read'], write: 'compliance:manage' },
    order: "CASE t.status WHEN 'closed' THEN 1 ELSE 0 END, t.due_date NULLS LAST, t.id DESC", label: 't.finding',
    status: { values: [['open', 'مفتوحة'], ['in_progress', 'جاري التصحيح'], ['closed', 'تم التصحيح']], open: ['open', 'in_progress'] },
    closedStatuses: ['closed'],
    fields: {
      inspectionId: { label: 'زيارة التفتيش', type: 'ref', ref: 'inspections', required: true, col: 'inspection_id' },
      finding: { label: 'الملاحظة', type: 'textarea', required: true, list: true },
      severity: { label: 'الأهمية', type: 'enum', default: 'moderate', values: [['minor', 'بسيطة'], ['moderate', 'متوسطة'], ['major', 'جسيمة']] },
      owner: { label: 'المسؤول', type: 'text', max: 160 },
      dueDate: { label: 'موعد التصحيح', type: 'date' },
      correctiveAction: { label: 'الإجراء التصحيحي', type: 'textarea', create: false, edit: false }
    },
    stamps: ['closed_at'],
    computed: { overdue: `t.status <> 'closed' AND t.due_date < ${TODAY}` },
    actions: {
      start: { label: 'بدء التصحيح', from: ['open'], to: 'in_progress' },
      close: { label: 'تم التصحيح', tone: 'primary', from: ['open', 'in_progress'], to: 'closed', stamps: { closed_at: 'set' },
        fields: { correctiveAction: { required: true } } }
    }
  },

  // ================= 5–7. Hotel services =================
  'kitchen-meals': {
    title: 'الوجبات', table: 'kitchen_meals', audit: 'kitchen_meal',
    perms: { read: ['hotel:manage', 'admin_ops:read'], write: 'hotel:manage' },
    dateField: 'servedOn', order: 't.served_on DESC, t.id DESC', label: 't.id::text', deletable: true,
    fields: {
      servedOn: { label: 'التاريخ', type: 'date', required: true, default: today },
      meal: { label: 'الوجبة', type: 'enum', required: true, values: [['breakfast', 'إفطار'], ['lunch', 'غداء'], ['dinner', 'عشاء'], ['snack', 'وجبة خفيفة']] },
      diet: { label: 'النظام الغذائي', type: 'enum', default: 'regular', values: [['regular', 'عادي'], ['diabetic', 'سكري'], ['low_salt', 'قليل الملح'],
        ['soft', 'لين'], ['liquid', 'سوائل'], ['renal', 'مرضى الكلى'], ['other', 'أخرى']] },
      recipient: { label: 'لمن', type: 'enum', default: 'patients', values: [['patients', 'المرضى'], ['staff', 'الموظفون'], ['companions', 'المرافقون']] },
      departmentId: { label: 'القسم', type: 'department' },
      mealsCount: { label: 'عدد الوجبات', type: 'int', min: 0, required: true },
      unitCost: { label: 'تكلفة الوجبة', type: 'money', default: '0.00' },
      wastedCount: { label: 'وجبات مهدرة', type: 'int', min: 0, default: 0 },
      notes: { label: 'ملاحظات', type: 'text', max: 500 }
    },
    beforeSave: async (client, v, before) => {
      const count = v.mealsCount ?? before?.mealsCount;
      const wasted = v.wastedCount ?? before?.wastedCount ?? 0;
      if (wasted > count) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المهدر أكبر من عدد الوجبات', 400);
    },
    computed: { totalCost: '(t.meals_count * t.unit_cost)' }
  },
  laundry: {
    title: 'دفعات المغسلة', table: 'laundry_batches', audit: 'laundry_batch',
    perms: { read: ['hotel:manage', 'admin_ops:read'], write: 'hotel:manage' },
    dateField: 'sentOn', order: "CASE t.status WHEN 'sent' THEN 0 ELSE 1 END, t.sent_on DESC, t.id DESC", label: 't.id::text',
    status: { values: [['sent', 'بالمغسلة'], ['returned', 'تم الاستلام']], open: ['sent'] },
    closedStatuses: ['returned'],
    fields: {
      sentOn: { label: 'تاريخ الإرسال', type: 'date', required: true, default: today },
      departmentId: { label: 'القسم', type: 'department' },
      item: { label: 'الصنف', type: 'enum', required: true, values: LINEN },
      sentQty: { label: 'المرسل', type: 'int', min: 1, required: true },
      infectious: { label: 'ملوث أو معدٍ', type: 'bool', default: false },
      notes: { label: 'ملاحظات', type: 'text', max: 500 },
      returnedQty: { label: 'المستلم', type: 'int', min: 0, create: false, edit: false },
      damagedQty: { label: 'التالف', type: 'int', min: 0, create: false, edit: false },
      lostQty: { label: 'المفقود', type: 'int', min: 0, create: false, edit: false }
    },
    stamps: ['returned_at'],
    actions: {
      receive: {
        label: 'استلام من المغسلة', tone: 'primary', from: ['sent'], to: 'returned', stamps: { returned_at: 'set' },
        fields: { returnedQty: { required: true }, damagedQty: { default: 0 }, lostQty: { default: 0 } },
        // Returned (good + damaged) and lost add up to what was sent.
        check: async (client, b, v) => {
          if (v.returnedQty + v.lostQty !== b.sentQty) {
            throw new AppError(ErrorCodes.VALIDATION_ERROR, `المستلم + المفقود يجب أن يساوي المرسل (${b.sentQty})`, 400);
          }
          if (v.damagedQty > v.returnedQty) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'التالف جزء من المستلم', 400);
        }
      }
    }
  },
  'linen-stock': {
    title: 'جرد المفروشات', table: 'linen_stock', audit: 'linen_stock',
    perms: { read: ['hotel:manage', 'admin_ops:read'], write: 'hotel:manage' },
    dateField: 'countedOn', order: 't.counted_on DESC, t.id DESC', label: 't.id::text', deletable: true,
    fields: {
      item: { label: 'الصنف', type: 'enum', required: true, values: LINEN },
      departmentId: { label: 'القسم', type: 'department' },
      quantity: { label: 'الكمية', type: 'int', min: 0, required: true },
      parLevel: { label: 'الحد المطلوب', type: 'int', min: 0, default: 0 },
      countedOn: { label: 'تاريخ الجرد', type: 'date', required: true, default: today }
    },
    computed: { belowPar: 't.quantity < t.par_level' }
  },
  cleaning: {
    title: 'جدول النظافة', table: 'cleaning_rounds', audit: 'cleaning_round',
    perms: { read: ['hotel:manage', 'admin_ops:read'], write: 'hotel:manage' },
    dateField: 'scheduledAt', order: "CASE t.status WHEN 'scheduled' THEN 0 ELSE 1 END, t.scheduled_at", label: 't.area',
    status: { values: [['scheduled', 'مجدول'], ['done', 'تم'], ['missed', 'لم يُنفذ']], open: ['scheduled'] },
    fields: {
      area: { label: 'المكان', type: 'text', required: true },
      departmentId: { label: 'القسم', type: 'department' },
      type: { label: 'النوع', type: 'enum', default: 'routine', values: [['routine', 'دوري'], ['deep', 'عميق'], ['terminal', 'نهائي بعد خروج مريض'], ['spill', 'انسكاب أو طارئ']] },
      scheduledAt: { label: 'الموعد', type: 'datetime', required: true },
      cleaner: { label: 'عامل النظافة', type: 'text', max: 160 },
      notes: { label: 'ملاحظات', type: 'text', max: 500 },
      score: { label: 'تقييم المشرف (1-5)', type: 'int', min: 1, max: 5, create: false, edit: false }
    },
    stamps: ['done_at'],
    actions: {
      done: { label: 'تم التنفيذ', tone: 'primary', from: ['scheduled', 'missed'], to: 'done', stamps: { done_at: 'set' }, fields: { score: {} } },
      miss: { label: 'لم يُنفذ', tone: 'danger', from: ['scheduled'], to: 'missed' }
    }
  },
  'pest-control': {
    title: 'مكافحة الحشرات والقوارض', table: 'pest_control_visits', audit: 'pest_control',
    perms: { read: ['hotel:manage', 'admin_ops:read'], write: 'hotel:manage' },
    dateField: 'visitOn', order: 't.visit_on DESC', label: 't.company', deletable: true,
    fields: {
      visitOn: { label: 'تاريخ الزيارة', type: 'date', required: true, default: today },
      company: { label: 'الشركة', type: 'text', required: true },
      pestType: { label: 'المستهدف', type: 'enum', default: 'general', values: [['general', 'رش عام'], ['insects', 'حشرات'], ['rodents', 'قوارض'],
        ['termites', 'نمل أبيض'], ['birds', 'طيور'], ['other', 'أخرى']] },
      areas: { label: 'الأماكن', type: 'text', max: 500 },
      materials: { label: 'المواد المستخدمة', type: 'text', max: 500 },
      findings: { label: 'الملاحظات', type: 'textarea' },
      nextVisit: { label: 'الزيارة القادمة', type: 'date' },
      cost: { label: 'التكلفة', type: 'money' }
    },
    computed: { nextInDays: `t.next_visit - ${TODAY}` }
  },
  waste: {
    title: 'النفايات', table: 'waste_records', audit: 'waste_record',
    perms: { read: ['hotel:manage', 'admin_ops:read'], write: 'hotel:manage' },
    dateField: 'recordedOn', order: 't.recorded_on DESC, t.id DESC', label: 't.id::text', deletable: true,
    fields: {
      recordedOn: { label: 'التاريخ', type: 'date', required: true, default: today },
      wasteType: { label: 'النوع', type: 'enum', required: true, values: [['general', 'عادية'], ['infectious', 'معدية'], ['sharps', 'أدوات حادة'],
        ['pharmaceutical', 'دوائية'], ['chemical', 'كيميائية'], ['pathological', 'باثولوجية'], ['radioactive', 'مشعة'], ['recyclable', 'قابلة للتدوير']] },
      departmentId: { label: 'القسم', type: 'department' },
      weightKg: { label: 'الوزن (كجم)', type: 'number', required: true },
      contractor: { label: 'متعهد النقل', type: 'text' },
      manifestNo: { label: 'رقم بيان النقل', type: 'text', max: 60 },
      cost: { label: 'التكلفة', type: 'money' }
    }
  },

  // ================= 8. Fleet =================
  vehicles: {
    title: 'المركبات', table: 'vehicles', audit: 'vehicle',
    perms: { read: ['fleet:manage', 'admin_ops:read'], write: 'fleet:manage' },
    order: 't.plate', label: "t.plate || COALESCE(' — ' || t.model, '')",
    fields: {
      plate: { label: 'رقم اللوحة', type: 'text', max: 30, required: true },
      type: { label: 'النوع', type: 'enum', default: 'car', values: [['ambulance', 'إسعاف'], ['car', 'سيارة ركوب'], ['van', 'ميكروباص'], ['bus', 'أتوبيس'], ['truck', 'نقل']] },
      model: { label: 'الموديل', type: 'text', max: 120 },
      modelYear: { label: 'سنة الصنع', type: 'int', min: 1950, max: 2100 },
      driver: { label: 'السائق', type: 'text', max: 160 },
      odometer: { label: 'العداد (كم)', type: 'int', min: 0, default: 0 },
      licenseExpiry: { label: 'انتهاء الرخصة', type: 'date' },
      insuranceExpiry: { label: 'انتهاء التأمين', type: 'date' },
      status: { label: 'الحالة', type: 'enum', create: false, edit: true, values: [['available', 'متاحة'], ['on_trip', 'في رحلة'],
        ['maintenance', 'في الصيانة'], ['out_of_service', 'خارج الخدمة']] }
    },
    beforeSave: async (client, v, before, user) => {
      if (v.plate) {
        const { rows } = await client.query('SELECT 1 FROM vehicles WHERE branch_id = $1 AND plate = $2 AND id <> $3', [user?.branchId || 1, v.plate, before?.id || 0]);
        if (rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'رقم اللوحة مسجل', 409);
      }
    },
    computed: {
      licenseDaysLeft: `t.license_expiry - ${TODAY}`,
      insuranceDaysLeft: `t.insurance_expiry - ${TODAY}`,
      unpaidViolations: "(SELECT COALESCE(SUM(v.amount), 0) FROM traffic_violations v WHERE v.vehicle_id = t.id AND NOT v.paid)"
    }
  },
  trips: {
    title: 'الرحلات', table: 'vehicle_trips', audit: 'vehicle_trip',
    perms: { read: ['fleet:manage', 'admin_ops:read'], write: 'fleet:manage' },
    dateField: 'departedAt', order: "CASE t.status WHEN 'open' THEN 0 ELSE 1 END, t.departed_at DESC", label: 't.id::text',
    status: { values: [['open', 'في الطريق'], ['done', 'عادت']], open: ['open'] },
    closedStatuses: ['done'],
    fields: {
      vehicleId: { label: 'المركبة', type: 'ref', ref: 'vehicles', required: true, col: 'vehicle_id' },
      purpose: { label: 'الغرض', type: 'enum', default: 'other', values: [['patient_transfer', 'نقل مريض'], ['emergency', 'طوارئ'], ['staff', 'نقل موظفين'],
        ['supplies', 'مشتريات وتوريد'], ['official', 'مأمورية'], ['other', 'أخرى']] },
      driver: { label: 'السائق', type: 'text', max: 160 },
      fromPlace: { label: 'من', type: 'text' },
      toPlace: { label: 'إلى', type: 'text' },
      startKm: { label: 'عداد البداية', type: 'int', min: 0 },
      departedAt: { label: 'وقت التحرك', type: 'datetime', default: () => new Date().toISOString() },
      endKm: { label: 'عداد العودة', type: 'int', min: 0, create: false, edit: false }
    },
    stamps: ['returned_at'],
    computed: { distanceKm: '(t.end_km - t.start_km)', durationMinutes: minutes('t.returned_at', 't.departed_at') },
    numericComputed: ['durationMinutes'],
    beforeSave: async (client, v, before) => {
      if (before) return;
      const { rows } = await client.query("SELECT status FROM vehicles WHERE id = $1", [v.vehicleId]);
      if (['on_trip', 'maintenance', 'out_of_service'].includes(rows[0]?.status)) {
        throw new AppError(ErrorCodes.CONFLICT, 'المركبة غير متاحة الآن', 409);
      }
    },
    afterCreate: async (client, id, v) => {
      await vehiclesStatus(client, v.vehicleId, 'on_trip');
      await bumpOdometer(client, v.vehicleId, v.startKm);
    },
    actions: {
      finish: {
        label: 'تسجيل العودة', tone: 'primary', from: ['open'], to: 'done', stamps: { returned_at: 'set' },
        fields: { endKm: {} },
        check: async (client, trip, v) => {
          if (v.endKm != null && trip.startKm != null && v.endKm < trip.startKm) {
            throw new AppError(ErrorCodes.VALIDATION_ERROR, 'عداد العودة أقل من عداد البداية', 400);
          }
        },
        after: async (client, trip, v) => {
          await client.query("UPDATE vehicles SET status = 'available', updated_at = NOW() WHERE id = $1 AND status = 'on_trip'", [trip.vehicleId]);
          await bumpOdometer(client, trip.vehicleId, v.endKm);
        }
      }
    }
  },
  fuel: {
    title: 'الوقود', table: 'fuel_logs', audit: 'fuel_log',
    perms: { read: ['fleet:manage', 'admin_ops:read'], write: 'fleet:manage' },
    dateField: 'filledOn', order: 't.filled_on DESC, t.id DESC', label: 't.id::text', deletable: true,
    fields: {
      vehicleId: { label: 'المركبة', type: 'ref', ref: 'vehicles', required: true, col: 'vehicle_id' },
      filledOn: { label: 'التاريخ', type: 'date', required: true, default: today },
      liters: { label: 'اللترات', type: 'number', required: true },
      amount: { label: 'المبلغ', type: 'money', required: true },
      odometer: { label: 'العداد', type: 'int', min: 0 },
      station: { label: 'المحطة', type: 'text', max: 160 }
    },
    afterCreate: async (client, id, v) => bumpOdometer(client, v.vehicleId, v.odometer)
  },
  'vehicle-maintenance': {
    title: 'صيانة المركبات', table: 'vehicle_maintenance', audit: 'vehicle_maintenance',
    perms: { read: ['fleet:manage', 'admin_ops:read'], write: 'fleet:manage' },
    dateField: 'doneOn', order: 't.done_on DESC, t.id DESC', label: 't.id::text', deletable: true,
    fields: {
      vehicleId: { label: 'المركبة', type: 'ref', ref: 'vehicles', required: true, col: 'vehicle_id' },
      doneOn: { label: 'التاريخ', type: 'date', required: true, default: today },
      type: { label: 'النوع', type: 'enum', default: 'periodic', values: [['periodic', 'دورية'], ['oil', 'تغيير زيت'], ['tires', 'إطارات'],
        ['repair', 'إصلاح'], ['bodywork', 'سمكرة ودهان'], ['other', 'أخرى']] },
      description: { label: 'الوصف', type: 'text', max: 500 },
      cost: { label: 'التكلفة', type: 'money', default: '0.00' },
      odometer: { label: 'العداد', type: 'int', min: 0 },
      nextDue: { label: 'الصيانة القادمة', type: 'date' }
    },
    afterCreate: async (client, id, v) => bumpOdometer(client, v.vehicleId, v.odometer)
  },
  violations: {
    title: 'المخالفات المرورية', table: 'traffic_violations', audit: 'traffic_violation',
    perms: { read: ['fleet:manage', 'admin_ops:read'], write: 'fleet:manage' },
    dateField: 'violatedOn', order: 't.paid, t.violated_on DESC', label: 't.violation', deletable: true,
    fields: {
      vehicleId: { label: 'المركبة', type: 'ref', ref: 'vehicles', required: true, col: 'vehicle_id' },
      violatedOn: { label: 'التاريخ', type: 'date', required: true },
      driver: { label: 'السائق', type: 'text', max: 160 },
      violation: { label: 'المخالفة', type: 'text', max: 300, required: true },
      amount: { label: 'القيمة', type: 'money', default: '0.00' },
      paid: { label: 'مسددة', type: 'bool', default: false },
      paidOn: { label: 'تاريخ السداد', type: 'date' }
    }
  },

  // ================= 9. Utilities =================
  utilities: {
    title: 'فواتير وقراءات المرافق', table: 'utility_bills', audit: 'utility_bill',
    perms: { read: ['utility:manage', 'admin_ops:read'], write: 'utility:manage' },
    dateField: 'periodMonth', order: 't.period_month DESC, t.utility', label: 't.id::text', deletable: true,
    fields: {
      utility: { label: 'المرفق', type: 'enum', required: true, values: [['electricity', 'كهرباء'], ['water', 'مياه'], ['gas', 'غاز طبيعي'],
        ['telecom', 'اتصالات وإنترنت'], ['diesel', 'سولار المولدات'], ['medical_gas', 'غازات طبية']] },
      meter: { label: 'العداد أو الخط', type: 'text', max: 60 },
      periodMonth: { label: 'الشهر', type: 'date', month: true, required: true },
      reading: { label: 'القراءة', type: 'number' },
      consumption: { label: 'الاستهلاك', type: 'number', required: true },
      amount: { label: 'قيمة الفاتورة', type: 'money', default: '0.00' },
      billNo: { label: 'رقم الفاتورة', type: 'text', max: 60 },
      dueDate: { label: 'آخر موعد للسداد', type: 'date' },
      paid: { label: 'مسددة', type: 'bool', default: false }
    },
    beforeSave: async (client, v, before, user) => {
      const utility = v.utility ?? before?.utility;
      const meter = v.meter !== undefined ? v.meter : before?.meter;
      const month = v.periodMonth ?? before?.periodMonth;
      const { rows } = await client.query(
        `SELECT 1 FROM utility_bills WHERE branch_id = $1 AND utility = $2 AND COALESCE(meter, '') = COALESCE($3, '') AND period_month = $4 AND id <> $5`,
        [user?.branchId || 1, utility, meter, month, before?.id || 0]);
      if (rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'مسجل من قبل لنفس المرفق والعداد والشهر', 409);
    },
    computed: {
      prevConsumption: `(SELECT p.consumption FROM utility_bills p WHERE p.branch_id = t.branch_id AND p.utility = t.utility
        AND COALESCE(p.meter, '') = COALESCE(t.meter, '') AND p.period_month = (t.period_month - interval '1 month')::date)`
    },
    numericComputed: ['prevConsumption']
  },

  // ================= 10. Fixed assets =================
  'fixed-assets': {
    title: 'الأصول الثابتة', table: 'fixed_assets', audit: 'fixed_asset',
    number: { prefix: 'FA', seq: 'fixed_asset_seq' },
    perms: { read: ['asset:manage', 'asset:dispose', 'accounting:manage', 'admin_ops:read'], write: 'asset:manage' },
    order: "CASE t.status WHEN 'in_service' THEN 0 ELSE 1 END, t.number", label: "t.number || ' — ' || t.name",
    optionsWhere: "t.status = 'in_service'",
    status: { values: [['in_service', 'في الخدمة'], ['disposed', 'مستبعد']], open: ['in_service'] },
    closedStatuses: ['disposed'],
    fields: {
      name: { label: 'الأصل', type: 'text', required: true },
      category: { label: 'الفئة', type: 'enum', default: 'other', values: [['building', 'مبانٍ وإنشاءات'], ['medical_equipment', 'أجهزة طبية'],
        ['furniture', 'أثاث ومفروشات'], ['it', 'أجهزة حاسب'], ['vehicle', 'سيارات'], ['electromechanical', 'معدات كهروميكانيكية'], ['other', 'أخرى']] },
      departmentId: { label: 'القسم', type: 'department' },
      location: { label: 'المكان', type: 'text' },
      serialNo: { label: 'الرقم التسلسلي', type: 'text', max: 80 },
      supplier: { label: 'المورد', type: 'text' },
      acquiredOn: { label: 'تاريخ الشراء', type: 'date', required: true },
      cost: { label: 'التكلفة', type: 'money', required: true },
      salvageValue: { label: 'قيمة الخردة', type: 'money', default: '0.00' },
      usefulLifeMonths: { label: 'العمر الإنتاجي (شهور)', type: 'int', min: 1, max: 1200, required: true },
      custodianId: { label: 'صاحب العهدة', type: 'employee', edit: false },
      equipmentId: { label: 'الجهاز المرتبط', type: 'asset' }
    },
    // Once depreciation or the acquisition entry is on the books, the figures it was computed from stay.
    beforeSave: async (client, v, before) => {
      const cost = Number(v.cost ?? before?.cost);
      const salvage = Number(v.salvageValue ?? before?.salvageValue ?? 0);
      if (salvage > cost) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'قيمة الخردة أكبر من التكلفة', 400);
      if (!before) return;
      const touched = ['cost', 'salvageValue', 'usefulLifeMonths', 'acquiredOn'].filter((k) => v[k] !== undefined && String(v[k]) !== String(before[k]));
      if (!touched.length) return;
      if (before.acquisitionJournalId || Number(before.accumulated) > 0) {
        throw new AppError(ErrorCodes.CONFLICT, 'لا تعدل التكلفة أو العمر بعد ترحيل الإهلاك أو قيد الشراء', 409);
      }
    },
    computed: {
      accumulated: '(SELECT COALESCE(SUM(d.amount), 0) FROM asset_depreciation d WHERE d.asset_id = t.id)',
      bookValue: '(t.cost - (SELECT COALESCE(SUM(d.amount), 0) FROM asset_depreciation d WHERE d.asset_id = t.id))',
      monthlyDepreciation: 'ROUND((t.cost - t.salvage_value) / t.useful_life_months, 2)',
      acquisitionJournalId: 't.acquisition_journal_id',
      disposedOn: "to_char(t.disposed_on, 'YYYY-MM-DD')",
      disposalMethod: 't.disposal_method',
      disposalValue: 't.disposal_value'
    },
    actions: {
      transfer: {
        label: 'نقل العهدة', perm: 'asset:manage', from: ['in_service'],
        fields: {
          custodianId: { label: 'صاحب العهدة الجديد', type: 'employee' },
          departmentId: { label: 'القسم الجديد', type: 'department' },
          note: { label: 'ملاحظة', type: 'text', max: 500, virtual: true }
        },
        check: async (client, a, v) => {
          if (v.custodianId == null && v.departmentId == null) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر صاحب العهدة أو القسم', 400);
        },
        handler: async (client, a, v, user) => {
          await client.query(
            `INSERT INTO asset_custody_moves (asset_id, from_employee_id, to_employee_id, from_department_id, to_department_id, note, moved_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [a.id, a.custodianId ?? null, v.custodianId ?? a.custodianId ?? null, a.departmentId ?? null, v.departmentId ?? a.departmentId ?? null,
              v.note || null, user?.id ?? null]);
          await client.query(
            `UPDATE fixed_assets SET custodian_id = COALESCE($2, custodian_id), department_id = COALESCE($3, department_id), updated_at = NOW()
              WHERE id = $1`, [a.id, v.custodianId ?? null, v.departmentId ?? null]);
        }
      }
    }
  },

  // ================= 11. Petty cash funds and supply issues =================
  'petty-cash-funds': {
    title: 'العهد النثرية', table: 'petty_cash_funds', audit: 'petty_cash_fund',
    perms: { read: ['pettycash:manage', 'pettycash:use', 'admin_ops:read'], write: 'pettycash:manage' },
    order: "CASE t.status WHEN 'active' THEN 0 ELSE 1 END, t.name", label: 't.name', optionsWhere: "t.status = 'active'",
    optionsPerms: ['pettycash:use'],
    status: { values: [['active', 'مفتوحة'], ['closed', 'مقفلة']], open: ['active'] },
    closedStatuses: ['closed'],
    fields: {
      name: { label: 'العهدة', type: 'text', max: 160, required: true },
      departmentId: { label: 'القسم', type: 'department' },
      custodianId: { label: 'أمين العهدة', type: 'employee', required: true },
      limitAmount: { label: 'سقف العهدة', type: 'money', required: true }
    },
    computed: {
      issued: "(SELECT COALESCE(SUM(e.amount), 0) FROM petty_cash_entries e WHERE e.fund_id = t.id AND e.kind = 'issue')",
      spentSettled: "(SELECT COALESCE(SUM(e.amount), 0) FROM petty_cash_entries e WHERE e.fund_id = t.id AND e.kind = 'expense' AND e.settled)",
      spentPending: "(SELECT COALESCE(SUM(e.amount), 0) FROM petty_cash_entries e WHERE e.fund_id = t.id AND e.kind = 'expense' AND NOT e.settled)",
      returned: "(SELECT COALESCE(SUM(e.amount), 0) FROM petty_cash_entries e WHERE e.fund_id = t.id AND e.kind = 'return')",
      cashOnHand: `(SELECT COALESCE(SUM(CASE e.kind WHEN 'issue' THEN e.amount ELSE -e.amount END), 0) FROM petty_cash_entries e WHERE e.fund_id = t.id)`
    },
    actions: {
      close: {
        label: 'إقفال العهدة', tone: 'danger', from: ['active'], to: 'closed',
        check: async (client, f) => {
          const { rows: [r] } = await client.query(
            `SELECT COALESCE(SUM(CASE kind WHEN 'issue' THEN amount ELSE -amount END), 0) AS cash,
                    count(*) FILTER (WHERE kind = 'expense' AND NOT settled) AS pending
               FROM petty_cash_entries WHERE fund_id = $1`, [f.id]);
          if (Number(r.pending) > 0) throw new AppError(ErrorCodes.CONFLICT, 'سوِّ المصروفات المعلقة أولاً', 409);
          if (Number(r.cash) !== 0) throw new AppError(ErrorCodes.CONFLICT, 'رد رصيد العهدة للخزنة أولاً', 409);
        }
      }
    }
  },
  'petty-cash-entries': {
    title: 'حركات العهد النثرية', table: 'petty_cash_entries', readOnly: true,
    perms: { read: ['pettycash:manage', 'pettycash:use', 'admin_ops:read'], write: 'pettycash:manage' },
    dateField: 'entryOn', order: 't.entry_on DESC, t.id DESC', label: 't.id::text',
    fields: {
      fundId: { label: 'العهدة', type: 'ref', ref: 'petty-cash-funds', col: 'fund_id' },
      kind: { label: 'الحركة', type: 'enum', values: [['issue', 'صرف للعهدة'], ['expense', 'مصروف'], ['return', 'رد للخزنة']] },
      amount: { label: 'المبلغ', type: 'money' },
      entryOn: { label: 'التاريخ', type: 'date' },
      description: { label: 'البيان', type: 'text' },
      receiptNo: { label: 'رقم الإيصال', type: 'text' },
      expenseAccount: { label: 'حساب المصروف', type: 'text' },
      settled: { label: 'تمت التسوية', type: 'bool' }
    },
    computed: { journalId: 't.journal_id', accountName: '(SELECT name_ar FROM chart_of_accounts c WHERE c.code = COALESCE(t.expense_account, t.cash_account))' }
  },
  'supply-issues': {
    title: 'صرف المستلزمات للأقسام', table: 'department_supply_issues', readOnly: true,
    perms: { read: ['supply:issue', 'admin_ops:read'], write: 'supply:issue' },
    dateField: 'issuedOn', order: 't.issued_on DESC, t.id DESC', label: 't.id::text',
    fields: {
      departmentId: { label: 'القسم', type: 'department' },
      itemId: { label: 'الصنف', type: 'int', col: 'item_id' },
      quantity: { label: 'الكمية', type: 'number' },
      value: { label: 'القيمة', type: 'money' },
      issuedOn: { label: 'التاريخ', type: 'date' },
      note: { label: 'ملاحظة', type: 'text' }
    },
    computed: {
      itemName: '(SELECT name FROM inventory_items i WHERE i.id = t.item_id)',
      itemCategory: '(SELECT category FROM inventory_items i WHERE i.id = t.item_id)'
    }
  },

  // ================= 12. Inter-department transactions =================
  transactions: {
    title: 'المعاملات بين الأقسام', table: 'dept_transactions', audit: 'dept_transaction',
    number: { prefix: 'TR', seq: 'dept_transaction_seq' },
    perms: { read: ['transaction:create', 'admin_ops:read'], create: 'transaction:create', write: 'transaction:create' },
    dateField: 'openedAt', order: "CASE t.status WHEN 'open' THEN 0 ELSE 1 END, t.opened_at DESC", label: "t.number || ' — ' || t.subject",
    status: { values: [['open', 'جارية'], ['completed', 'منجزة'], ['cancelled', 'ملغاة']], open: ['open'] },
    closedStatuses: ['completed', 'cancelled'],
    fields: {
      subject: { label: 'الموضوع', type: 'text', max: 300, required: true },
      type: { label: 'النوع', type: 'enum', default: 'memo', values: [['memo', 'مذكرة'], ['request', 'طلب'], ['approval', 'موافقة'], ['hr', 'شؤون عاملين'],
        ['finance', 'مالية'], ['purchase', 'مشتريات'], ['legal', 'قانونية'], ['other', 'أخرى']] },
      priority: { label: 'الأولوية', type: 'enum', default: 'normal', values: [['urgent', 'عاجلة'], ['high', 'هامة'], ['normal', 'عادية']] },
      details: { label: 'التفاصيل', type: 'textarea' },
      fromDepartmentId: { label: 'من قسم', type: 'department', required: true, edit: false },
      currentDepartmentId: { label: 'إلى قسم', type: 'department', required: true, edit: false },
      dueDate: { label: 'مطلوب قبل', type: 'date' },
      outcome: { label: 'النتيجة', type: 'textarea', create: false, edit: false },
      openedAt: { label: 'تاريخ الفتح', type: 'datetime', create: false, edit: false }
    },
    stamps: ['completed_at'],
    computed: {
      ageHours: hours('COALESCE(t.completed_at, t.cancelled_at, now())', 't.opened_at'),
      overdue: `t.status = 'open' AND t.due_date < ${TODAY}`,
      moves: '(SELECT count(*) FROM dept_transaction_moves m WHERE m.transaction_id = t.id AND m.action = \'forward\')::int',
      sinceMoveHours: hours('now()', "(SELECT max(m.moved_at) FROM dept_transaction_moves m WHERE m.transaction_id = t.id)")
    },
    numericComputed: ['ageHours', 'sinceMoveHours'],
    beforeSave: async (client, v, before) => {
      if (!before && v.fromDepartmentId === v.currentDepartmentId) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر قسماً غير القسم المرسل', 400);
      }
    },
    afterCreate: async (client, id, v, user) => {
      await client.query(
        `INSERT INTO dept_transaction_moves (transaction_id, from_department_id, to_department_id, action, note, moved_by)
         VALUES ($1,$2,$3,'open',NULL,$4)`, [id, v.fromDepartmentId, v.currentDepartmentId, user?.id ?? null]);
    },
    actions: {
      forward: {
        label: 'تحويل لقسم', tone: 'primary', from: ['open'],
        fields: { toDepartmentId: { label: 'إلى قسم', type: 'department', required: true, virtual: true }, note: { label: 'ملاحظة', type: 'text', max: 500, virtual: true } },
        check: async (client, tr, v) => {
          if (v.toDepartmentId === tr.currentDepartmentId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المعاملة في هذا القسم بالفعل', 400);
        },
        handler: async (client, tr, v, user) => {
          await client.query(
            `INSERT INTO dept_transaction_moves (transaction_id, from_department_id, to_department_id, action, note, moved_by)
             VALUES ($1,$2,$3,'forward',$4,$5)`, [tr.id, tr.currentDepartmentId, v.toDepartmentId, v.note || null, user?.id ?? null]);
          await client.query('UPDATE dept_transactions SET current_department_id = $2, updated_at = NOW() WHERE id = $1', [tr.id, v.toDepartmentId]);
        }
      },
      complete: {
        label: 'إنجاز', from: ['open'], to: 'completed', stamps: { completed_at: 'set' }, fields: { outcome: { required: true } },
        after: async (client, tr, v, user) => client.query(
          `INSERT INTO dept_transaction_moves (transaction_id, from_department_id, to_department_id, action, note, moved_by)
           VALUES ($1,$2,$2,'complete',$3,$4)`, [tr.id, tr.currentDepartmentId, String(v.outcome).slice(0, 500), user?.id ?? null])
      },
      cancel: {
        label: 'إلغاء', tone: 'danger', from: ['open'], to: 'cancelled', stamps: { cancelled_at: 'set' },
        fields: { outcome: { label: 'سبب الإلغاء', required: true } }
      }
    }
  }
};

module.exports = { registers, today, TODAY };
