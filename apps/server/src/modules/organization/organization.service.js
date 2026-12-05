const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => Number(user?.branchId || user?.branch_id || 1);
const allScopeRoles = new Set(['super_admin', 'general_manager', 'it_admin']);
const managerRoles = new Set([
  'reception_supervisor', 'medical_director', 'financial_director', 'cashier_supervisor'
]);

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'إدارة الهيكل تحتاج قاعدة بيانات', 503);
}
function mapDepartment(r) {
  return { id: r.id, code: r.code, nameAr: r.name_ar, nameEn: r.name_en, parentId: r.parent_id,
    branchId: r.branch_id, isActive: r.is_active, createdAt: r.created_at, updatedAt: r.updated_at };
}
function mapRole(r) {
  return { id: r.id, code: r.code, nameAr: r.name_ar, nameEn: r.name_en, description: r.description,
    isSystem: r.is_system, isActive: r.is_active };
}
function activeDateClause(alias = '') {
  const p = alias ? `${alias}.` : '';
  return `${p}status = 'active' AND ${p}starts_at <= CURRENT_DATE AND (${p}ends_at IS NULL OR ${p}ends_at >= CURRENT_DATE)`;
}
async function canManageDepartment(client, actor, departmentId) {
  if (!actor) return false;
  if ((actor.roles || []).some((r) => allScopeRoles.has(r))) return true;
  if (!(actor.roles || []).some((r) => managerRoles.has(r))) return false;
  const { rows } = await client.query(
    `SELECT 1 FROM user_department_assignments uda
      JOIN departments d ON d.id = uda.department_id
     WHERE uda.user_id = $1 AND uda.department_id = $2 AND d.branch_id = $3
       AND ${activeDateClause('uda')} LIMIT 1`, [actor.id, departmentId, branchOf(actor)]);
  return Boolean(rows[0]);
}
async function canManageAny(actor) {
  return Boolean(actor && (actor.roles || []).some((r) => allScopeRoles.has(r)));
}

async function listDepartments(user, { includeInactive = false } = {}) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT d.*, COUNT(uda.id)::int AS assigned_users
         FROM departments d
         LEFT JOIN user_department_assignments uda ON uda.department_id = d.id AND ${activeDateClause('uda')}
        WHERE d.branch_id = $1 AND ($2::boolean OR d.is_active = true)
        GROUP BY d.id ORDER BY d.name_ar`, [branchOf(user), includeInactive]);
    return rows.map((r) => ({ ...mapDepartment(r), assignedUsers: r.assigned_users }));
  });
}
async function upsertDepartment(data, actor) {
  requireDb();
  const code = String(data.code || '').trim().toUpperCase();
  const nameAr = String(data.nameAr || '').trim();
  if (!/^[A-Z0-9_-]{2,40}$/.test(code) || !nameAr) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كود واسم القسم مطلوبان', 400);
  return withTransaction(async (client) => {
    if (!(await canManageAny(actor))) {
      if (!data.id) throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'إنشاء الأقسام متاح للإدارة العليا فقط', 403);
      const allowed = await canManageDepartment(client, actor, Number(data.id));
      if (!allowed) throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك إدارة هذا القسم', 403);
    }
    const { rows } = await client.query(
      `INSERT INTO departments (id, branch_id, parent_id, code, name_ar, name_en, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET parent_id=EXCLUDED.parent_id, code=EXCLUDED.code,
         name_ar=EXCLUDED.name_ar, name_en=EXCLUDED.name_en, is_active=EXCLUDED.is_active, updated_at=NOW()
       RETURNING *`, [data.id || null, branchOf(actor), data.parentId || null, code, nameAr, data.nameEn || null, data.isActive !== false]);
    await audit.record(client, { user: actor, action: data.id ? 'department.update' : 'department.create', entity: 'department', entityId: rows[0].id,
      after: { code, nameAr, isActive: rows[0].is_active } });
    return mapDepartment(rows[0]);
  }, actor);
}
async function listRoles(user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT r.*, COALESCE(json_agg(json_build_object('code', p.code, 'nameAr', p.name_ar, 'scope', rp.scope)
          ORDER BY p.code) FILTER (WHERE p.id IS NOT NULL), '[]') AS permissions
         FROM role_catalog r LEFT JOIN role_permissions rp ON rp.role_id = r.id
         LEFT JOIN permission_catalog p ON p.id = rp.permission_id
        GROUP BY r.id ORDER BY r.name_ar`);
    return rows.map((r) => ({ ...mapRole(r), permissions: r.permissions }));
  });
}
async function listAssignments(user, { departmentId, userId } = {}) {
  requireDb();
  return withUserContext(user, async (client) => {
    const params = [branchOf(user)]; const filters = ['d.branch_id = $1', activeDateClause('uda')];
    if (departmentId) { params.push(Number(departmentId)); filters.push(`uda.department_id = $${params.length}`); }
    if (userId) { params.push(Number(userId)); filters.push(`uda.user_id = $${params.length}`); }
    const { rows } = await client.query(
      `SELECT uda.*, u.username, u.full_name, d.code department_code, d.name_ar department_name
         FROM user_department_assignments uda JOIN users u ON u.id = uda.user_id
         JOIN departments d ON d.id = uda.department_id WHERE ${filters.join(' AND ')}
        ORDER BY d.name_ar, u.full_name`, params);
    return rows.map((r) => ({ id: r.id, userId: r.user_id, username: r.username, fullName: r.full_name,
      departmentId: r.department_id, departmentCode: r.department_code, departmentName: r.department_name,
      isPrimary: r.is_primary, startsAt: r.starts_at, endsAt: r.ends_at, status: r.status }));
  });
}
async function assignUserDepartment(data, actor) {
  requireDb();
  const userId = Number(data.userId); const departmentId = Number(data.departmentId);
  if (!userId || !departmentId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المستخدم والقسم مطلوبان', 400);
  return withTransaction(async (client) => {
    if (!(await canManageDepartment(client, actor, departmentId))) {
      throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك منح تكليف خارج نطاقك', 403);
    }
    const target = await client.query('SELECT id FROM users WHERE id = $1 AND branch_id = $2', [userId, branchOf(actor)]);
    if (!target.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود في المستشفى', 404);
    const { rows } = await client.query(
      `INSERT INTO user_department_assignments
        (user_id, department_id, is_primary, starts_at, ends_at, status, assigned_by, approved_by)
       VALUES ($1,$2,$3,COALESCE($4::date,CURRENT_DATE),$5::date,'active',$6,$6) RETURNING *`,
      [userId, departmentId, data.isPrimary === true, data.startsAt || null, data.endsAt || null, actor.id]);
    await audit.record(client, { user: actor, action: 'user.department_assign', entity: 'user_department_assignment', entityId: rows[0].id,
      after: { userId, departmentId, startsAt: rows[0].starts_at, endsAt: rows[0].ends_at } });
    return rows[0];
  }, actor);
}
async function endAssignment(id, actor) {
  requireDb();
  return withTransaction(async (client) => {
    const current = await client.query(`SELECT * FROM user_department_assignments WHERE id = $1 FOR UPDATE`, [id]);
    if (!current.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'التكليف غير موجود', 404);
    if (!(await canManageDepartment(client, actor, current.rows[0].department_id))) throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك إنهاء هذا التكليف', 403);
    const { rows } = await client.query(
      `UPDATE user_department_assignments SET status='ended', ends_at=LEAST(COALESCE(ends_at,CURRENT_DATE),CURRENT_DATE)
        WHERE id=$1 RETURNING *`, [id]);
    await audit.record(client, { user: actor, action: 'user.department.end', entity: 'user_department_assignment', entityId: id });
    return rows[0];
  }, actor);
}
async function assignUserRole(data, actor) {
  requireDb();
  if (!await canManageAny(actor)) throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'منح الأدوار متاح للإدارة المخولة فقط', 403);
  const userId = Number(data.userId); const roleCode = String(data.roleCode || '').trim();
  if (!userId || !roleCode) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المستخدم والدور مطلوبان', 400);
  if (['super_admin', 'it_admin'].includes(roleCode) && !(actor.roles || []).includes('super_admin')) {
    throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك منح دور مسؤول النظام', 403);
  }
  return withTransaction(async (client) => {
    const role = await client.query('SELECT * FROM role_catalog WHERE code=$1 AND is_active=true', [roleCode]);
    if (!role.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الدور غير موجود', 404);
    const target = await client.query('SELECT * FROM users WHERE id=$1 AND branch_id=$2 FOR UPDATE', [userId, branchOf(actor)]);
    if (!target.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود في المستشفى', 404);
    const { rows } = await client.query(`INSERT INTO user_role_assignments (user_id,role_id,department_id,starts_at,ends_at,status,assigned_by,approved_by) VALUES ($1,$2,$3,COALESCE($4::date,CURRENT_DATE),$5::date,'active',$6,$6) RETURNING *`, [userId, role.rows[0].id, data.departmentId || null, data.startsAt || null, data.endsAt || null, actor.id]);
    await client.query(`UPDATE users SET roles = CASE WHEN $2 = ANY(roles) THEN roles ELSE array_append(roles,$2) END, token_version=token_version+1 WHERE id=$1`, [userId, roleCode]);
    await audit.record(client, { user: actor, action: 'user.role.assign', entity: 'user_role_assignment', entityId: rows[0].id, after: { userId, roleCode, departmentId: data.departmentId || null } });
    return { id: rows[0].id, userId, roleCode, departmentId: rows[0].department_id, startsAt: rows[0].starts_at, endsAt: rows[0].ends_at, status: rows[0].status };
  }, actor);
}
async function endRoleAssignment(id, actor) {
  requireDb(); if (!await canManageAny(actor)) throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'سحب الأدوار متاح للإدارة المخولة فقط', 403);
  return withTransaction(async (client) => {
    const current = await client.query(`SELECT ura.*, r.code role_code FROM user_role_assignments ura JOIN role_catalog r ON r.id=ura.role_id WHERE ura.id=$1 FOR UPDATE`, [id]);
    if (!current.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'تكليف الدور غير موجود', 404);
    const row = current.rows[0];
    await client.query(`UPDATE user_role_assignments SET status='ended', ends_at=LEAST(COALESCE(ends_at,CURRENT_DATE),CURRENT_DATE) WHERE id=$1`, [id]);
    const active = await client.query(`SELECT 1 FROM user_role_assignments ura JOIN role_catalog r ON r.id=ura.role_id WHERE ura.user_id=$1 AND r.code=$2 AND ${activeDateClause('ura')} AND ura.id<>$3 LIMIT 1`, [row.user_id, row.role_code, id]);
    if (!active.rows[0]) await client.query(`UPDATE users SET roles=array_remove(roles,$2), token_version=token_version+1 WHERE id=$1`, [row.user_id, row.role_code]);
    await audit.record(client, { user: actor, action: 'user.role.end', entity: 'user_role_assignment', entityId: id, after: { userId: row.user_id, roleCode: row.role_code } });
    return { id, userId: row.user_id, roleCode: row.role_code, status: 'ended' };
  }, actor);
}
module.exports = { listDepartments, upsertDepartment, listRoles, listAssignments, assignUserDepartment, endAssignment, assignUserRole, endRoleAssignment };
