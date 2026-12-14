const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { hasPermission, canGrantRole } = require('../../../../../packages/shared/roles');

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
       VALUES (COALESCE($1::int, nextval(pg_get_serial_sequence('departments', 'id'))),$2,$3,$4,$5,$6,$7)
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
  if (Number(userId) === Number(actor.id)) throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك منح نفسك أدواراً', 403);
  return withTransaction(async (client) => {
    const role = await client.query('SELECT * FROM role_catalog WHERE code=$1 AND is_active=true', [roleCode]);
    if (!role.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الدور غير موجود', 404);
    if (!canGrantRole(actor.roles || [], roleCode)) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكن منح دور يتجاوز صلاحيات مانحه', 403);
    }
    const target = await client.query('SELECT * FROM users WHERE id=$1 AND branch_id=$2 FOR UPDATE', [userId, branchOf(actor)]);
    if (!target.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود في المستشفى', 404);
    const { rows } = await client.query(`INSERT INTO user_role_assignments (user_id,role_id,department_id,starts_at,ends_at,status,assigned_by,approved_by) VALUES ($1,$2,$3,COALESCE($4::date,CURRENT_DATE),$5::date,'active',$6,$6) RETURNING *`, [userId, role.rows[0].id, data.departmentId || null, data.startsAt || null, data.endsAt || null, actor.id]);
    await client.query('UPDATE users SET token_version=token_version+1 WHERE id=$1', [userId]);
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
    // Ending a role follows the rules for granting it: the account is in the actor's hospital, and the
    // actor could grant that role (so nobody takes the system administrator role off its holder but a
    // system administrator).
    const isSuper = (actor.roles || []).includes('super_admin');
    const { rows: [target] } = await client.query('SELECT branch_id FROM users WHERE id = $1', [row.user_id]);
    if (!target || (!isSuper && Number(target.branch_id || 1) !== branchOf(actor))) {
      throw new AppError(ErrorCodes.NOT_FOUND, 'تكليف الدور غير موجود', 404);
    }
    if (!isSuper && (['super_admin', 'it_admin'].includes(row.role_code) || !canGrantRole(actor.roles || [], row.role_code))) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك سحب دور لا تملك منحه', 403);
    }
    await client.query(`UPDATE user_role_assignments SET status='ended', ends_at=GREATEST(starts_at, LEAST(COALESCE(ends_at,CURRENT_DATE),CURRENT_DATE)) WHERE id=$1`, [id]);
    await client.query('UPDATE users SET token_version=token_version+1 WHERE id=$1', [row.user_id]);
    await audit.record(client, { user: actor, action: 'user.role.end', entity: 'user_role_assignment', entityId: id, after: { userId: row.user_id, roleCode: row.role_code } });
    return { id, userId: row.user_id, roleCode: row.role_code, status: 'ended' };
  }, actor);
}

// ---- Temporary permissions -------------------------------------------------
const MAX_TEMP_DAYS = 30;
async function grantTemporaryPermission(data, actor) {
  requireDb();
  const userId = Number(data.userId); const code = String(data.permissionCode || '').trim();
  const endsAt = new Date(data.endsAt); const startsAt = data.startsAt ? new Date(data.startsAt) : new Date();
  const reason = String(data.reason || '').trim();
  if (!userId || !code || !reason || Number.isNaN(endsAt.getTime()) || Number.isNaN(startsAt.getTime())) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المستخدم والصلاحية والسبب وتاريخ الانتهاء مطلوبة', 400);
  if (endsAt <= startsAt) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تاريخ الانتهاء يجب أن يكون بعد البداية', 400);
  if (endsAt - startsAt > MAX_TEMP_DAYS * 86400000) throw new AppError(ErrorCodes.VALIDATION_ERROR, `أقصى مدة للصلاحية المؤقتة ${MAX_TEMP_DAYS} يوماً`, 400);
  if (userId === Number(actor.id)) throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك منح نفسك صلاحية مؤقتة', 403);
  return withTransaction(async (client) => {
    const perm = await client.query('SELECT * FROM permission_catalog WHERE code=$1', [code]);
    if (!perm.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الصلاحية غير موجودة في الكتالوج', 404);
    if (perm.rows[0].is_sensitive) throw new AppError(ErrorCodes.FORBIDDEN, 'الصلاحيات الحساسة لا تُمنح بشكل مؤقت', 403);
    // Least privilege: only something the grantor holds, and only inside a department they manage.
    if (!hasPermission(actor.roles || [], code)) throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكن منح صلاحية لا تملكها', 403);
    const target = await client.query('SELECT id FROM users WHERE id=$1 AND branch_id=$2 AND is_active=true', [userId, branchOf(actor)]);
    if (!target.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود في المستشفى', 404);
    if (data.departmentId) {
      if (!(await canManageDepartment(client, actor, Number(data.departmentId)))) throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا تدير هذا القسم', 403);
    } else if (!(await canManageAny(actor))) {
      throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'حدّد القسم الذي تديره', 403);
    }
    const { rows } = await client.query(`INSERT INTO temporary_permissions (user_id,permission_id,department_id,starts_at,ends_at,reason,granted_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [userId, perm.rows[0].id, data.departmentId || null, startsAt, endsAt, reason, actor.id]);
    await client.query('UPDATE users SET token_version=token_version+1 WHERE id=$1', [userId]);
    await audit.record(client, { user: actor, action: 'permission.temp.grant', entity: 'temporary_permission', entityId: rows[0].id, after: { userId, code, endsAt, reason } });
    return { id: rows[0].id, userId, permissionCode: code, startsAt: rows[0].starts_at, endsAt: rows[0].ends_at, reason };
  }, actor);
}
async function revokeTemporaryPermission(id, actor) {
  requireDb();
  return withTransaction(async (client) => {
    const cur = await client.query('SELECT * FROM temporary_permissions WHERE id=$1 FOR UPDATE', [id]);
    const row = cur.rows[0]; if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'الصلاحية المؤقتة غير موجودة', 404);
    const allowed = row.department_id ? await canManageDepartment(client, actor, row.department_id) : await canManageAny(actor);
    if (!allowed && Number(row.granted_by) !== Number(actor.id)) throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك سحب هذه الصلاحية', 403);
    if (row.revoked_at) throw new AppError(ErrorCodes.CONFLICT, 'الصلاحية مسحوبة بالفعل', 409);
    await client.query('UPDATE temporary_permissions SET revoked_at=NOW(), revoked_by=$2 WHERE id=$1', [id, actor.id]);
    await client.query('UPDATE users SET token_version=token_version+1 WHERE id=$1', [row.user_id]);   // takes effect on the next request
    await audit.record(client, { user: actor, action: 'permission.temp.revoke', entity: 'temporary_permission', entityId: id, after: { userId: row.user_id } });
    return { id, status: 'revoked' };
  }, actor);
}
async function listTemporaryPermissions(user, { userId, activeOnly = true } = {}) {
  requireDb();
  return withUserContext(user, async (client) => {
    const params = [branchOf(user)]; const where = ['u.branch_id=$1'];
    if (userId) { params.push(Number(userId)); where.push(`t.user_id=$${params.length}`); }
    if (activeOnly) where.push('t.revoked_at IS NULL AND t.starts_at<=NOW() AND t.ends_at>NOW()');
    const { rows } = await client.query(`SELECT t.*, p.code permission_code, u.username FROM temporary_permissions t JOIN permission_catalog p ON p.id=t.permission_id JOIN users u ON u.id=t.user_id WHERE ${where.join(' AND ')} ORDER BY t.ends_at LIMIT 300`, params);
    return rows.map((r) => ({ id: r.id, userId: r.user_id, username: r.username, permissionCode: r.permission_code, departmentId: r.department_id, startsAt: r.starts_at, endsAt: r.ends_at, reason: r.reason, grantedBy: r.granted_by, revokedAt: r.revoked_at }));
  });
}

// ---- Automatic expiry of assignments --------------------------------------
// Ends role / department / employee assignments past their end date, refreshes users.roles from
// the assignments, and invalidates the sessions of users who lost a role.
async function expireDueAssignments() {
  requireDb();
  return withTransaction(async (client) => {
    const due = await client.query(`SELECT ura.id, ura.user_id, r.code role_code FROM user_role_assignments ura JOIN role_catalog r ON r.id=ura.role_id
      WHERE ura.status='active' AND ura.ends_at IS NOT NULL AND ura.ends_at < CURRENT_DATE FOR UPDATE OF ura`);
    for (const row of due.rows) {
      await client.query(`UPDATE user_role_assignments SET status='ended' WHERE id=$1`, [row.id]);
      await client.query('UPDATE users SET token_version=token_version+1 WHERE id=$1', [row.user_id]);
      await audit.record(client, { user: null, action: 'user.role.expire', entity: 'user_role_assignment', entityId: row.id, after: { userId: row.user_id, roleCode: row.role_code } });
    }
    const dept = await client.query(`UPDATE user_department_assignments SET status='ended' WHERE status='active' AND ends_at IS NOT NULL AND ends_at < CURRENT_DATE RETURNING id, user_id`);
    for (const d of dept.rows) await audit.record(client, { user: null, action: 'user.department.expire', entity: 'user_department_assignment', entityId: d.id, after: { userId: d.user_id } });
    // Assignments that start today reach users.roles here; sign-in and requests read them directly.
    await client.query('SELECT refresh_user_roles(id) FROM users');
    return { rolesEnded: due.rows.length, departmentsEnded: dept.rows.length };
  }, null);
}

module.exports = { listDepartments, upsertDepartment, listRoles, listAssignments, assignUserDepartment, endAssignment, assignUserRole, endRoleAssignment, grantTemporaryPermission, revokeTemporaryPermission, listTemporaryPermissions, expireDueAssignments };
