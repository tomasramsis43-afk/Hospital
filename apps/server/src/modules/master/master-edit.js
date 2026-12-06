/**
 * Generic, whitelist-based edit for master data (patients, services, employees,
 * suppliers, inventory items, equipment, contracts) plus appointment rescheduling.
 * Every change runs in a transaction under the caller's RLS context and is audited.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
// column: [bodyKey, type, options]
const ENTITIES = {
  patients: {
    table: 'patients', label: 'المريض', touch: true,
    fields: {
      full_name: ['fullName', 'str', { max: 200, required: true }],
      phone: ['phone', 'phone'],
      national_id: ['nationalId', 'str', { max: 20, nullable: true }],
      date_of_birth: ['dateOfBirth', 'date', { nullable: true }],
      gender: ['gender', 'enum', { values: ['male', 'female'], nullable: true }],
      address: ['address', 'str', { max: 500, nullable: true }],
      blood_type: ['bloodType', 'enum', { values: BLOOD, nullable: true }],
      allergies: ['allergies', 'strarr'],
      is_active: ['isActive', 'bool']
    }
  },
  services: {
    table: 'services', label: 'الخدمة',
    fields: {
      name_ar: ['nameAr', 'str', { max: 160, required: true }],
      name_en: ['nameEn', 'str', { max: 160, nullable: true }],
      category: ['category', 'enum', { values: ['clinic', 'lab', 'radiology', 'procedure', 'pharmacy', 'other'] }],
      specialty: ['specialty', 'str', { max: 50, nullable: true }],
      doctor_id: ['doctorId', 'int', { nullable: true }],
      is_active: ['isActive', 'bool']
    }
  },
  employees: {
    table: 'employees', label: 'الموظف',
    fields: {
      full_name: ['fullName', 'str', { max: 200, required: true }],
      department: ['department', 'str', { max: 80, required: true }],
      job_title: ['jobTitle', 'str', { max: 120, nullable: true }],
      phone: ['phone', 'str', { max: 30, nullable: true }],
      hire_date: ['hireDate', 'date', { nullable: true }],
      is_active: ['isActive', 'bool']
    }
  },
  suppliers: {
    table: 'pharmacy_suppliers', label: 'المورد',
    fields: {
      name: ['name', 'str', { max: 200, required: true }],
      tax_id: ['taxId', 'str', { max: 50, nullable: true }],
      phone: ['phone', 'str', { max: 40, nullable: true }],
      address: ['address', 'str', { max: 500, nullable: true }],
      active: ['active', 'bool']
    }
  },
  inventoryItems: {
    table: 'inventory_items', label: 'الصنف', touch: true,
    fields: {
      name: ['name', 'str', { max: 200, required: true }],
      category: ['category', 'str', { max: 30 }],
      unit: ['unit', 'str', { max: 30, required: true }],
      min_stock: ['minStock', 'num', { min: 0 }],
      unit_cost: ['unitCost', 'num', { min: 0 }],
      is_active: ['isActive', 'bool']
    }
  },
  equipment: {
    table: 'equipment_assets', label: 'الجهاز',
    fields: {
      name: ['name', 'str', { max: 200, required: true }],
      category: ['category', 'str', { max: 40, required: true }],
      location: ['location', 'str', { max: 200, nullable: true }],
      status: ['status', 'enum', { values: ['active', 'maintenance', 'retired'] }],
      next_maintenance_date: ['nextMaintenanceDate', 'date', { nullable: true }]
    }
  },
  departments: {
    table: 'departments', label: 'القسم', touch: true,
    fields: {
      name_ar: ['nameAr', 'str', { max: 160, required: true }],
      name_en: ['nameEn', 'str', { max: 160, nullable: true }],
      is_active: ['isActive', 'bool']
    }
  },
  accounts: {
    table: 'chart_of_accounts', label: 'الحساب', pk: 'code',
    fields: {
      name_ar: ['nameAr', 'str', { max: 200, required: true }],
      name_en: ['nameEn', 'str', { max: 200, nullable: true }],
      active: ['active', 'bool']
    }
  },
  qualityIndicators: {
    table: 'quality_indicators', label: 'المؤشر',
    fields: {
      name: ['name', 'str', { max: 200, required: true }],
      value: ['value', 'num'],
      notes: ['notes', 'str', { max: 1000, nullable: true }]
    }
  },
  qualityIncidents: {
    table: 'quality_incidents', label: 'الحادث', touch: true,
    fields: {
      title: ['title', 'str', { max: 200, required: true }],
      category: ['category', 'enum', { values: ['clinical', 'medication', 'fall', 'infection', 'complaint', 'other'] }],
      severity: ['severity', 'enum', { values: ['minor', 'moderate', 'major', 'sentinel'] }],
      description: ['description', 'str', { max: 2000, nullable: true }],
      resolution_notes: ['resolutionNotes', 'str', { max: 2000, nullable: true }]
    }
  },
  bloodUnits: {
    table: 'blood_units', label: 'وحدة الدم', touch: true,
    guard: (row) => (row.status === 'available' ? null : 'لا يمكن تعديل وحدة دم غير متاحة (صُرفت أو منتهية)'),
    fields: {
      blood_type: ['bloodType', 'enum', { values: BLOOD }],
      donor_id: ['donorId', 'str', { max: 80, nullable: true }],
      expiry_date: ['expiryDate', 'date'],
      volume_ml: ['volumeMl', 'int', { min: 1, max: 600 }]
    }
  },
  radiologyReports: {
    table: 'radiology_reports', label: 'تقرير الأشعة',
    guard: (row) => (row.verified_at ? 'لا يمكن تعديل تقرير تم اعتماده' : null),
    fields: {
      body_part: ['bodyPart', 'str', { max: 80, nullable: true }],
      findings: ['findings', 'str', { max: 5000, nullable: true }],
      impression: ['impression', 'str', { max: 2000, nullable: true }],
      recommendation: ['recommendation', 'str', { max: 2000, nullable: true }]
    }
  },
  emrNotes: {
    table: 'emr_notes', label: 'الملاحظة الطبية',
    guard: (row, actor) => {
      const roles = (actor && actor.roles) || [];
      const lead = roles.includes('super_admin') || roles.includes('medical_director');
      return lead || Number(row.doctor_id) === Number(actor && actor.id) ? null : 'يعدّل الملاحظة كاتبها أو المدير الطبي فقط';
    },
    fields: {
      chief_complaint: ['chiefComplaint', 'str', { max: 2000, nullable: true }],
      history: ['history', 'str', { max: 5000, nullable: true }],
      examination: ['examination', 'str', { max: 5000, nullable: true }],
      diagnosis: ['diagnosis', 'strarr'],
      plan: ['plan', 'str', { max: 5000, nullable: true }]
    }
  },
  admissions: {
    table: 'admissions', label: 'الإقامة',
    guard: (row) => (row.status === 'active' ? null : 'لا يمكن تعديل إقامة منتهية'),
    fields: {
      diagnosis: ['diagnosis', 'str', { max: 1000, nullable: true }],
      ward: ['ward', 'str', { max: 50, nullable: true }]
    }
  },
  contracts: {
    table: 'contracts', label: 'التعاقد', touch: true,
    fields: {
      company_name: ['companyName', 'str', { max: 200, required: true }],
      start_date: ['startDate', 'date'],
      end_date: ['endDate', 'date'],
      coverage_percent: ['coveragePercent', 'int', { min: 0, max: 100 }],
      hospital_share_percent: ['hospitalSharePercent', 'int', { min: 0, max: 100 }],
      max_coverage_amount: ['maxCoverageAmount', 'num', { min: 0, nullable: true }],
      requires_approval_above: ['requiresApprovalAbove', 'num', { min: 0 }],
      active: ['active', 'bool']
    }
  }
};

const bad = (msg) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400);

function coerce(key, type, opts = {}, v) {
  if (v === null || v === '' ) {
    if (opts.nullable) return null;
    throw bad(`الحقل ${key} مطلوب`);
  }
  switch (type) {
    case 'str': {
      const s = String(v).trim();
      if (!s && opts.required) throw bad(`الحقل ${key} مطلوب`);
      if (s.length > (opts.max || 500)) throw bad(`الحقل ${key} أطول من المسموح`);
      return s || null;
    }
    case 'phone': {
      const s = String(v).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[\s-]/g, '');
      if (!/^\+?[0-9]{7,19}$/.test(s)) throw bad('رقم الهاتف غير صحيح');
      return s;
    }
    case 'date':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw bad(`التاريخ غير صحيح (${key})`);
      return String(v);
    case 'enum':
      if (!opts.values.includes(v)) throw bad(`قيمة غير مسموحة (${key})`);
      return v;
    case 'strarr':
      if (!Array.isArray(v) || v.length > 50) throw bad(`قائمة غير صحيحة (${key})`);
      return v.map((x) => String(x).trim().slice(0, 100)).filter(Boolean);
    case 'bool':
      return v === true || v === 'true' || v === 1;
    case 'int':
    case 'num': {
      const n = Number(v);
      if (!Number.isFinite(n) || (type === 'int' && !Number.isInteger(n))) throw bad(`رقم غير صحيح (${key})`);
      if (opts.min != null && n < opts.min) throw bad(`القيمة أقل من المسموح (${key})`);
      if (opts.max != null && n > opts.max) throw bad(`القيمة أكبر من المسموح (${key})`);
      return n;
    }
    default:
      throw bad('نوع غير معروف');
  }
}

function toCamel(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] = v;
  return out;
}

async function updateEntity(key, id, body, actor) {
  const spec = ENTITIES[key];
  if (!spec) throw new AppError(ErrorCodes.NOT_FOUND, 'نوع غير معروف', 404);
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التعديل يحتاج قاعدة بيانات', 503);
  const sets = [];
  const params = [];
  for (const [col, [bodyKey, type, opts]] of Object.entries(spec.fields)) {
    if (body?.[bodyKey] === undefined) continue;
    params.push(coerce(bodyKey, type, opts, body[bodyKey]));
    sets.push(`${col} = $${params.length}`);
  }
  if (!sets.length) throw bad('لا يوجد ما يُحدَّث');
  if (spec.touch) sets.push('updated_at = NOW()');
  return withTransaction(async (client) => {
    const pk = spec.pk || 'id';
    const { rows: before } = await client.query(`SELECT * FROM ${spec.table} WHERE ${pk} = $1 FOR UPDATE`, [id]);
    if (!before[0]) throw new AppError(ErrorCodes.NOT_FOUND, `${spec.label} غير موجود`, 404);
    const blocked = spec.guard && spec.guard(before[0], actor);
    if (blocked) throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, blocked, 403);
    params.push(id);
    let rows;
    try {
      ({ rows } = await client.query(
        `UPDATE ${spec.table} SET ${sets.join(', ')} WHERE ${pk} = $${params.length} RETURNING *`, params));
    } catch (e) {
      if (e.code === '23514') throw bad('القيم المدخلة تخالف قواعد النظام (مثلاً مجموع النسب أكبر من 100)');
      if (e.code === '23505') throw new AppError(ErrorCodes.CONFLICT || ErrorCodes.VALIDATION_ERROR, 'القيمة مستخدمة من قبل', 409);
      throw e;
    }
    const pick = (r) => Object.fromEntries(Object.keys(spec.fields).map((c) => [c, r[c]]));
    await audit.record(client, { user: actor, action: `${key}.update`, entity: key, entityId: String(id),
      before: pick(before[0]), after: pick(rows[0]) });
    return toCamel(rows[0]);
  }, actor);
}

async function rescheduleAppointment(id, body, actor) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التعديل يحتاج قاعدة بيانات', 503);
  return withTransaction(async (client) => {
    const { rows: ex } = await client.query('SELECT * FROM appointments WHERE id = $1 FOR UPDATE', [id]);
    const a = ex[0];
    if (!a) throw new AppError(ErrorCodes.NOT_FOUND, 'الموعد غير موجود', 404);
    if (a.status !== 'booked') throw bad('يمكن تعديل المواعيد المحجوزة فقط');
    const sets = [];
    const params = [];
    const add = (col, val) => { params.push(val); sets.push(`${col} = $${params.length}`); };
    if (body.scheduledAt !== undefined) {
      const start = new Date(body.scheduledAt);
      if (Number.isNaN(start.getTime())) throw bad('وقت الموعد غير صحيح');
      const dur = new Date(a.ends_at) - new Date(a.scheduled_at);
      add('scheduled_at', start.toISOString());
      add('ends_at', new Date(start.getTime() + dur).toISOString());
    }
    if (body.specialty !== undefined) add('specialty', coerce('specialty', 'str', { max: 50, required: true }, body.specialty));
    if (body.doctorId !== undefined) add('doctor_id', coerce('doctorId', 'int', { nullable: true }, body.doctorId));
    if (body.notes !== undefined) add('notes', coerce('notes', 'str', { max: 500, nullable: true }, body.notes));
    if (!sets.length) throw bad('لا يوجد ما يُحدَّث');
    sets.push('updated_at = NOW()');
    params.push(id);
    let rows;
    try {
      ({ rows } = await client.query(`UPDATE appointments SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`, params));
    } catch (e) {
      if (e.code === '23P01') throw new AppError(ErrorCodes.CONFLICT || ErrorCodes.VALIDATION_ERROR, 'الطبيب لديه موعد في هذا الوقت', 409);
      throw e;
    }
    await audit.record(client, { user: actor, action: 'appointment.reschedule', entity: 'appointment', entityId: id,
      before: { scheduledAt: a.scheduled_at, doctorId: a.doctor_id, specialty: a.specialty },
      after: { scheduledAt: rows[0].scheduled_at, doctorId: rows[0].doctor_id, specialty: rows[0].specialty } });
    return toCamel(rows[0]);
  }, actor);
}

module.exports = { updateEntity, rescheduleAppointment, ENTITIES };
