/**
 * Generic, whitelist-based edit for master data (services, employees, suppliers,
 * inventory items, equipment, contracts, departments, accounts, quality, blood units,
 * radiology reports, clinical notes, admissions).
 * Every change runs in a transaction under the caller's RLS context and is audited.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { hasPermission } = require('../../../../../packages/shared/roles');

const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const can = (user, perm) => hasPermission(user?.roles || [], perm) || (user?.tempPermissions || []).includes(perm);
// A DATE column as the YYYY-MM-DD the user typed (pg reads DATE as local midnight).
const isoDay = (d) => (d instanceof Date
  ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  : (d == null ? null : String(d).slice(0, 10)));

/**
 * A registered blood unit keeps its ABO/Rh group and may not have its expiry pushed later: both decide
 * who may receive it. Correcting either needs blood:override and a reason (kept in the audit entry).
 * Shortening the expiry stays open to blood:manage.
 */
function bloodUnitChange(row, actor, values, body) {
  const groupChange = values.blood_type !== undefined && values.blood_type !== row.blood_type;
  const before = isoDay(row.expiry_date);
  const laterExpiry = values.expiry_date !== undefined && before && values.expiry_date > before;
  if (!groupChange && !laterExpiry) return null;
  const what = groupChange ? 'تغيير فصيلة وحدة دم مسجلة' : 'مد صلاحية وحدة دم';
  if (!can(actor, 'blood:override')) return new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, `${what} يحتاج صلاحية تجاوز بنك الدم`, 403);
  if (String(body?.reason || '').trim().length < 5) return bad(`اكتب سبب ${what}`);
  return null;
}
// column: [bodyKey, type, options]
const ENTITIES = {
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
      eda_code: ['edaCode', 'str', { max: 40, nullable: true }],
      barcode: ['barcode', 'str', { max: 64, nullable: true }],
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
    table: 'chart_of_accounts', label: 'الحساب', pk: 'code', scope: 'hospital',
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
    change: bloodUnitChange,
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
    table: 'emr_notes', label: 'الملاحظة الطبية', scope: 'visit',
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
      cap_basis: ['capBasis', 'enum', { values: ['company_share', 'covered_amount'] }],
      cap_scope: ['capScope', 'enum', { values: ['invoice', 'visit', 'year'] }],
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

/**
 * Which rows of the entity the user may edit. Records carry their branch (branch_id) unless the spec says
 * otherwise: clinical notes belong to their visit's branch, and the chart of accounts is hospital-wide.
 * super_admin edits every branch. Returns SQL for the row lookup; $2 and $3 are the super_admin flag and branch.
 */
function branchCondition(spec) {
  if (spec.scope === 'hospital') return '';
  if (spec.scope === 'visit') {
    return ` AND ($2::boolean OR EXISTS (SELECT 1 FROM visits v WHERE v.id = ${spec.table}.visit_id AND v.branch_id = $3))`;
  }
  return ' AND ($2::boolean OR branch_id = $3)';
}

async function updateEntity(key, id, body, actor) {
  const spec = ENTITIES[key];
  if (!spec) throw new AppError(ErrorCodes.NOT_FOUND, 'نوع غير معروف', 404);
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التعديل يحتاج قاعدة بيانات', 503);
  const sets = [];
  const params = [];
  const values = {};
  for (const [col, [bodyKey, type, opts]] of Object.entries(spec.fields)) {
    if (body?.[bodyKey] === undefined) continue;
    values[col] = coerce(bodyKey, type, opts, body[bodyKey]);
    params.push(values[col]);
    sets.push(`${col} = $${params.length}`);
  }
  if (!sets.length) throw bad('لا يوجد ما يُحدَّث');
  if (spec.touch) sets.push('updated_at = NOW()');
  return withTransaction(async (client) => {
    const pk = spec.pk || 'id';
    const scoped = branchCondition(spec);
    const { rows: before } = await client.query(
      `SELECT * FROM ${spec.table} WHERE ${pk} = $1${scoped} FOR UPDATE`,
      scoped ? [id, (actor?.roles || []).includes('super_admin'), Number(actor?.branchId) || 1] : [id]);
    if (!before[0]) throw new AppError(ErrorCodes.NOT_FOUND, `${spec.label} غير موجود`, 404);
    const blocked = spec.guard && spec.guard(before[0], actor);
    if (blocked) throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, blocked, 403);
    // A change to a sensitive field that needs an extra permission and a reason (spec.change).
    const refused = spec.change && spec.change(before[0], actor, values, body);
    if (refused) throw refused;
    const reason = spec.change && body?.reason ? String(body.reason).trim().slice(0, 500) : null;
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
      before: pick(before[0]), after: { ...pick(rows[0]), ...(reason && { reason }) } });
    return toCamel(rows[0]);
  }, actor);
}

module.exports = { updateEntity, ENTITIES };
