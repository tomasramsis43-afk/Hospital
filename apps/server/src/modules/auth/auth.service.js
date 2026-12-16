/**
 * Auth Service
 * Phase 0.4 - Authentication & Authorization foundation
 */

const { hasPermission, canGrantRole, permissionsFor, Roles, RolePermissions } = require('../../../../../packages/shared/roles');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { hashPassword, verifyPassword, needsRehash } = require('../../core/auth/password');
const { signToken, verifyToken } = require('../../core/auth/token');
const { config } = require('../../config');
const totp = require('../../core/auth/totp');
const { encrypt, decrypt } = require('../../core/crypto/fieldCrypto');
const sessions = require('./sessions.service');

// Accounts kept in memory when the server runs without a database (ALLOW_MOCK_DB=true, never in production).
const users = new Map();

async function createUserMem({ username, password, fullName, roles = [], branchId = 1 }) {
  if (users.has(username)) {
    throw new AppError(ErrorCodes.CONFLICT, 'اسم المستخدم موجود مسبقاً', 409);
  }

  const user = {
    id: `usr_${Date.now()}`,
    username,
    fullName,
    roles,
    branchId,
    isActive: true,
    createdAt: new Date().toISOString()
  };

  user.passwordHash = await hashPassword(password);

  users.set(username, user);
  logger.info('User created', { userId: user.id, roles });
  return { id: user.id, username, fullName, roles, branchId };
}

async function authenticateMem(username, password) {
  const user = users.get(username);
  if (!user || !user.isActive) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'بيانات الدخول غير صحيحة', 401);
  }

  if (!await verifyPassword(String(password || ''), user.passwordHash)) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'بيانات الدخول غير صحيحة', 401);
  }

  return {
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    roles: user.roles,
    branchId: user.branchId,
    twoFactorEnabled: false,
    mfaRequired: false
  };
}


function mapUser(r) {
  return {
    id: r.id, username: r.username, fullName: r.full_name, roles: r.roles || [],
    branchId: r.branch_id || 1, tokenVersion: r.token_version,
    twoFactorEnabled: Boolean(r.totp_enabled), mfaRequired: Boolean(r.mfa_required),
    mustChangePassword: Boolean(r.must_change_password)
  };
}

const publicUser = ({ tokenVersion, ...user }) => ({ ...user, permissions: permissionsFor(user.roles) });
/** Replaces the cached users.roles on a loaded row with the assignments in force now. */
async function withEffectiveRoles(db, row) {
  const { rows } = await db.query('SELECT effective_user_roles($1) AS roles', [row.id]);
  return { ...row, roles: rows[0].roles };
}
const normalize = (username) => String(username || '').trim().toLowerCase();

// Roles that must protect the account with a second factor.
const MFA_ROLES = new Set(['super_admin', 'general_manager', 'financial_director', 'accountant',
  'cashier', 'cashier_supervisor', 'data_protection_officer', 'it_admin', 'admin_director', 'hr_manager']);
const requiresMfa = (roles = []) => roles.some((r) => MFA_ROLES.has(r));

/**
 * An authenticator code is accepted once. Its time step is claimed with a conditional update, so a replayed
 * code, or the same code sent twice at once, finds the step already taken.
 */
async function claimTotpStep(db, userId, secret, code) {
  const step = totp.matchStep(secret, code);
  if (step === null) return false;
  const { rowCount } = await db.query(
    'UPDATE users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)', [userId, step]);
  return rowCount === 1;
}

/** Spends one backup code. Only the request whose update still sees the old list wins; returns the codes left, or null. */
async function claimBackupCode(db, row, code) {
  const left = totp.consumeBackupCode(row.totp_backup_codes, code);
  if (!left) return null;
  const { rowCount } = await db.query(
    'UPDATE users SET totp_backup_codes = $2::jsonb WHERE id = $1 AND totp_backup_codes = $3::jsonb',
    [row.id, JSON.stringify(left), JSON.stringify(row.totp_backup_codes || [])]);
  return rowCount === 1 ? left : null;
}

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
let dummyHash;

/**
 * When a user has the doctor role, ensure a matching HR employee exists and
 * specialties are synced into employee_specialty_assignments (catalog).
 * Safe to call repeatedly. Does not create employees for non-doctors.
 */
async function ensureDoctorEmployee(client, userRow, specialties, actor) {
  const roles = userRow.roles || [];
  const isDoctor = roles.includes('doctor') || roles.includes(Roles.DOCTOR) || roles.includes('طبيب');
  const specs = Array.isArray(specialties)
    ? [...new Set(specialties.map((x) => String(x).trim()).filter(Boolean))].slice(0, 20)
    : (userRow.specialties || []);
  const branchId = userRow.branch_id || userRow.branchId || 1;
  const fullName = userRow.full_name || userRow.fullName;
  const userId = userRow.id;

  // Find existing employee linked to this user
  const { rows: existing } = await client.query(
    'SELECT * FROM employees WHERE user_id = $1 AND branch_id = $2 LIMIT 1',
    [userId, branchId]
  );

  // An HR-managed employee (imported or created in HR) is never rewritten from the user side.
  // Only the record this function itself created (DOC-<userId>) follows the user's role and specialties.
  if (existing[0] && existing[0].employee_code !== `DOC-${userId}`) return;

  if (!isDoctor) {
    // If they lost the doctor role, mark employee as not doctor (keep the record)
    if (existing[0]) {
      await client.query(
        'UPDATE employees SET is_doctor = false WHERE id = $1',
        [existing[0].id]
      );
    }
    return;
  }

  let emp;
  if (existing[0]) {
    const { rows } = await client.query(
      `UPDATE employees SET
         full_name = $2, is_doctor = true, specialties = $3, is_active = true,
         job_title = COALESCE(NULLIF(job_title, ''), 'طبيب')
       WHERE id = $1 RETURNING *`,
      [existing[0].id, fullName, specs]
    );
    emp = rows[0];
  } else {
    // Generate a unique employee code based on user id
    const code = `DOC-${userId}`;
    const { rows } = await client.query(
      `INSERT INTO employees
         (employee_code, full_name, department, job_title, user_id, is_active, branch_id, is_doctor, specialties)
       VALUES ($1, $2, 'عام', 'طبيب', $3, true, $4, true, $5)
       ON CONFLICT (branch_id, employee_code) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         user_id = EXCLUDED.user_id,
         is_doctor = true,
         specialties = EXCLUDED.specialties,
         is_active = true
       RETURNING *`,
      [code, fullName, userId, branchId, specs]
    );
    emp = rows[0];
  }

  // Sync to specialty catalog assignments (same logic as HR)
  await client.query('DELETE FROM employee_specialty_assignments WHERE employee_id = $1', [emp.id]);
  for (const label of specs) {
    if (!label) continue;
    const { rows: matched } = await client.query(
      `SELECT m.code
         FROM medical_specialties m
        WHERE m.is_active
          AND (LOWER(BTRIM(m.name_ar)) = LOWER($1)
            OR EXISTS (SELECT 1 FROM medical_specialty_aliases a
                        WHERE a.specialty_code = m.code AND LOWER(BTRIM(a.alias_text)) = LOWER($1)))
        ORDER BY (LOWER(BTRIM(m.name_ar)) = LOWER($1)) DESC, m.sort_order, m.code
        LIMIT 1`,
      [label]
    );
    if (!matched[0]) continue;
    await client.query(
      `INSERT INTO employee_specialty_assignments
         (employee_id, specialty_code, source_column, source_value, is_primary)
       VALUES ($1, $2, 'specialties', $3, false)
       ON CONFLICT (employee_id, specialty_code, source_column)
       DO UPDATE SET source_value = EXCLUDED.source_value`,
      [emp.id, matched[0].code, label]
    );
  }
  await audit.record(client, {
    user: actor,
    action: 'hr.doctor_link_from_user',
    entity: 'employee',
    entityId: emp.id,
    after: { userId, specialties: specs }
  });
}

const isSuperAdmin = (actor) => (actor?.roles || []).includes(Roles.SUPER_ADMIN);
const PRIVILEGED_ROLES = [Roles.SUPER_ADMIN, 'it_admin'];

/**
 * The same grant rules as organization.assignUserRole, for every path that
 * writes users.roles: no self-grant, no system-admin roles unless super_admin,
 * and only roles canGrantRole allows the grantor. Only roles
 * being added are checked, so editing a user's name keeps their roles.
 * actor null = internal/bootstrap call.
 */
function assertCanGrantRoles(actor, newRoles = [], currentRoles = [], targetId = null) {
  if (!actor || isSuperAdmin(actor)) return;
  const added = newRoles.filter((r) => !currentRoles.includes(r));
  if (!added.length) return;
  if (targetId != null && Number(targetId) === Number(actor.id)) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك منح نفسك أدواراً', 403);
  }
  if (added.some((r) => PRIVILEGED_ROLES.includes(r))) {
    throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك منح دور مسؤول النظام', 403);
  }
  if (added.some((r) => !canGrantRole(actor.roles || [], r))) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكن منح دور يتجاوز صلاحيات مانحه', 403);
  }
}

/** A non-super_admin may only manage accounts in their own branch that are not super_admin accounts. */
function assertCanManageTarget(actor, targetRow) {
  if (!actor || isSuperAdmin(actor)) return;
  if (Number(targetRow.branch_id || 1) !== Number(actor.branchId || 1)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
  }
  if ((targetRow.roles || []).some((r) => PRIVILEGED_ROLES.includes(r)) && Number(targetRow.id) !== Number(actor.id)) {
    throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك تعديل حساب مسؤول النظام', 403);
  }
  // Resetting a password, changing roles or the 2FA policy of an account is the same power as holding its
  // roles, so an actor may only manage accounts whose every role he could grant himself (an IT admin
  // cannot take over a general manager or an accountant).
  if (Number(targetRow.id) !== Number(actor.id)
      && (targetRow.roles || []).some((r) => !canGrantRole(actor.roles || [], r))) {
    throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك إدارة حساب دوره يتجاوز صلاحياتك', 403);
  }
}

/**
 * Setting or resetting someone else's password hands the caller that account. assertCanManageTarget
 * already limits it to accounts whose roles the caller could grant; on top of that, no account
 * administrator (user:manage) takes over another one, so a peer general manager or IT admin is not
 * reset by another. The account's own password and super_admin are exempt.
 */
function assertCanSetPassword(actor, targetRow) {
  if (!actor || isSuperAdmin(actor)) return;
  if (Number(targetRow.id) === Number(actor.id)) return;
  const targetRoles = targetRow.roles || [];
  const mine = actor.roles || [];
  // A role is "below" the caller when the caller holds all its permissions or may grant it.
  const below = (role) => (RolePermissions[role] || []).every((perm) => hasPermission(mine, perm))
    || canGrantRole(mine, role);
  if (!targetRoles.every(below) || hasPermission(targetRoles, 'user:manage')) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك تغيير كلمة مرور حساب صلاحياته مساوية لصلاحياتك أو أعلى منها', 403);
  }
}

/** Everything an administrator's password reset of another account must pass. */
function assertCanResetPassword(actor, targetRow) {
  assertCanManageTarget(actor, targetRow);
  assertCanSetPassword(actor, targetRow);
}

async function createUser(data, actor, { skipDoctorEmployee = false } = {}) {
  if (isDatabaseMock()) return createUserMem(data);
  const { username, password, fullName, roles = [], branchId = 1, specialties = [] } = data;
  if (!username || !fullName || !password || String(password).length < 12) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اسم المستخدم والاسم الكامل وكلمة مرور (12 حرفاً على الأقل) مطلوبة', 400);
  }
  if (roles.some((r) => !Object.values(Roles).includes(r))) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'دور غير معروف', 400);
  }
  assertCanGrantRoles(actor, roles);
  if (actor && !isSuperAdmin(actor) && Number(branchId) !== Number(actor.branchId || 1)) {
    throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك إنشاء مستخدم في فرع آخر', 403);
  }
  const passwordHash = await hashPassword(password);
  const specs = Array.isArray(specialties) ? specialties.filter(Boolean) : [];
  try {
    const user = await withTransaction(async (client) => {
      const res = await client.query(
        // An account someone else opens starts with a password they chose: the new user picks their
        // own at the first sign-in, as after a reset. Accounts made by setup scripts (no actor) do not.
        `INSERT INTO users (username, password_hash, full_name, roles, branch_id, specialties, must_change_password)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [normalize(username), passwordHash, fullName.trim(), roles, branchId, specs, Boolean(actor)]);
      const created = mapUser(res.rows[0]);
      created.specialties = res.rows[0].specialties || [];
      await audit.record(client, { user: actor, action: 'user.create', entity: 'user', entityId: created.id, after: { username: created.username, roles } });
      // Link doctor role users to HR employees + specialty catalog
      if (!skipDoctorEmployee) await ensureDoctorEmployee(client, res.rows[0], specs, actor);
      return created;
    });
    logger.info('User created', { userId: user.id, roles });
    return publicUser(user);
  } catch (err) {
    if (err.code === '23505') throw new AppError(ErrorCodes.CONFLICT, 'اسم المستخدم موجود مسبقاً', 409);
    throw err;
  }
}

async function listUsers({ role, q, active, limit = 100 } = {}, actor) {
  if (isDatabaseMock()) {
    return [...users.values()].map((u) => ({
      id: u.id, username: u.username, fullName: u.fullName, roles: u.roles,
      branchId: u.branchId, isActive: u.isActive, specialties: []
    }));
  }
  const params = [];
  const where = ['1=1'];
  // Accounts of the actor's own hospital; the system administrator sees every branch.
  if (actor && !isSuperAdmin(actor)) {
    params.push(Number(actor.branchId || 1));
    where.push(`u.branch_id = $${params.length}`);
  }
  if (role) {
    params.push(role);
    where.push(`$${params.length} = ANY(u.roles)`);
  }
  if (q) {
    params.push(`%${String(q).trim()}%`);
    where.push(`(u.username ILIKE $${params.length} OR u.full_name ILIKE $${params.length})`);
  }
  if (active === true || active === 'true') where.push('u.is_active = true');
  if (active === false || active === 'false') where.push('u.is_active = false');
  params.push(Math.min(Number(limit) || 100, 300));
  const { rows } = await getPool().query(
    `SELECT u.id, u.username, u.full_name, u.roles, u.branch_id, u.is_active, u.specialties, u.mfa_required, u.last_login_at, u.created_at,
            emp.id AS employee_id, emp.employee_code, emp.job_title, emp.department AS employee_department, emp.is_doctor AS employee_is_doctor
       FROM users u
       LEFT JOIN employees emp ON emp.user_id = u.id
      WHERE ${where.join(' AND ')}
      ORDER BY u.full_name ASC LIMIT $${params.length}`, params);
  return rows.map((r) => ({
    id: r.id, username: r.username, fullName: r.full_name, roles: r.roles || [],
    branchId: r.branch_id, isActive: r.is_active, specialties: r.specialties || [],
    mfaRequired: r.mfa_required, lastLoginAt: r.last_login_at, createdAt: r.created_at,
    employee: r.employee_id ? { id: r.employee_id, code: r.employee_code, jobTitle: r.job_title,
      department: r.employee_department, isDoctor: !!r.employee_is_doctor } : null
  }));
}

async function updateUser(id, data, actor) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'تعديل المستخدمين يحتاج قاعدة بيانات', 503);
  const { fullName, roles, specialties, password, branchId } = data;
  if (roles && roles.some((r) => !Object.values(Roles).includes(r))) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'دور غير معروف', 400);
  }
  return withTransaction(async (client) => {
    const { rows: existing } = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id]);
    if (!existing[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
    assertCanManageTarget(actor, existing[0]);
    if (roles) assertCanGrantRoles(actor, roles, existing[0].roles || [], id);
    if (branchId != null && actor && !isSuperAdmin(actor) && Number(branchId) !== Number(actor.branchId || 1)) {
      throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك نقل المستخدم لفرع آخر', 403);
    }
    const sets = [];
    const params = [];
    if (fullName != null) { params.push(String(fullName).trim()); sets.push(`full_name = $${params.length}`); }
    if (roles != null) { params.push(roles); sets.push(`roles = $${params.length}`); }
    if (specialties != null) {
      const { rows: linked } = await client.query('SELECT 1 FROM employees WHERE user_id = $1 LIMIT 1', [id]);
      if (!linked[0]) { params.push(specialties); sets.push(`specialties = $${params.length}`); }
    }
    if (branchId != null) { params.push(branchId); sets.push(`branch_id = $${params.length}`); }
    if (password) {
      assertCanSetPassword(actor, existing[0]);
      if (String(password).length < 12) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كلمة المرور 12 حرفاً على الأقل', 400);
      params.push(await hashPassword(password));
      sets.push(`password_hash = $${params.length}`);
      sets.push('token_version = token_version + 1', 'password_changed_at = NOW()');
      // Set by someone else: the user picks their own at the next sign-in.
      params.push(!actor || Number(actor.id) !== Number(id));
      sets.push(`must_change_password = $${params.length}`);
      await sessions.endUserSessions(client, id, { reason: 'reset', by: actor?.id ?? null });
    }
    if (!sets.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يوجد ما يُحدَّث', 400);
    params.push(id);
    const { rows } = await client.query(
      `UPDATE users SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`, params);
    const u = mapUser(rows[0]);
    u.specialties = rows[0].specialties || [];
    u.isActive = rows[0].is_active;
    await audit.record(client, { user: actor, action: 'user.update', entity: 'user', entityId: id,
      after: { fullName: u.fullName, roles: u.roles } });
    // Keep HR employee + specialty catalog in sync when doctor role or specialties change
    const { rows: linkedNow } = await client.query('SELECT 1 FROM employees WHERE user_id = $1 LIMIT 1', [id]);
    const finalSpecs = linkedNow[0] ? (rows[0].specialties || []) : (specialties != null ? specialties : (rows[0].specialties || []));
    await ensureDoctorEmployee(client, rows[0], finalSpecs, actor);
    return publicUser(u);
  }, actor);
}

async function setUserActive(id, isActive, actor) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'تعديل المستخدمين يحتاج قاعدة بيانات', 503);
  if (actor && Number(actor.id) === Number(id) && !isActive) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يمكنك تعطيل حسابك الحالي', 400);
  }
  return withTransaction(async (client) => {
    const { rows: target } = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id]);
    if (!target[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
    assertCanManageTarget(actor, target[0]);
    const { rows } = await client.query(
      `UPDATE users SET is_active = $2, token_version = CASE WHEN $2 = false THEN token_version + 1 ELSE token_version END
       WHERE id = $1 RETURNING *`, [id, !!isActive]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
    if (!isActive) await sessions.endUserSessions(client, id, { reason: 'deactivated', by: actor?.id ?? null });
    await audit.record(client, { user: actor, action: isActive ? 'user.activate' : 'user.deactivate',
      entity: 'user', entityId: id });
    const u = mapUser(rows[0]);
    u.isActive = rows[0].is_active;
    u.specialties = rows[0].specialties || [];
    return publicUser(u);
  }, actor);
}

async function authenticate(username, password, requestId) {
  if (isDatabaseMock()) return authenticateMem(username, password);
  const invalid = new AppError(ErrorCodes.UNAUTHORIZED, 'بيانات الدخول غير صحيحة', 401);
  const pool = getPool();
  const res = await pool.query(
    'SELECT *, locked_until > NOW() AS locked FROM users WHERE username = $1', [normalize(username)]);
  const row = res.rows[0];
  // Unknown users cost the same hash check as known ones
  dummyHash = dummyHash || await hashPassword('not-a-real-password');
  const ok = await verifyPassword(String(password || ''), row ? row.password_hash : dummyHash);
  if (!row || !row.is_active || row.locked) throw invalid;

  const entry = { user: { id: row.id, branchId: row.branch_id }, entity: 'user', entityId: row.id, requestId };
  if (!ok) {
    await pool.query(
      `UPDATE users SET
         locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN NOW() + make_interval(mins => $3) ELSE locked_until END,
         failed_attempts = CASE WHEN failed_attempts + 1 >= $2 THEN 0 ELSE failed_attempts + 1 END
       WHERE id = $1`, [row.id, MAX_FAILED, LOCK_MINUTES]);
    await audit.record(pool, { ...entry, action: 'auth.login_failed' });
    throw invalid;
  }
  const upgraded = needsRehash(row.password_hash) ? await hashPassword(password) : row.password_hash;
  await pool.query('UPDATE users SET failed_attempts = 0, locked_until = NULL, password_hash = $2 WHERE id = $1', [row.id, upgraded]);
  await audit.record(pool, { ...entry, action: 'auth.login' });
  return mapUser(await withEffectiveRoles(pool, row));
}

/** When this user last signed in before now, then records this sign-in. */
async function stampLogin(userId) {
  if (isDatabaseMock()) return null;
  const { rows } = await getPool().query(
    `UPDATE users u SET last_login_at = NOW() FROM (SELECT last_login_at FROM users WHERE id = $1) prev
      WHERE u.id = $1 RETURNING prev.last_login_at`, [userId]);
  return rows[0]?.last_login_at || null;
}

async function login(username, password, requestId, ctx = {}) {
  const user = await authenticate(username, password, requestId);
  if (user.twoFactorEnabled) {
    // Password accepted. No access token is issued until the second factor arrives.
    const challengeToken = signToken(
      { sub: user.id, type: '2fa', tv: user.tokenVersion, username: user.username },
      config.security.mfaChallengeExpiresIn);
    return {
      requires2fa: true,
      challengeToken,
      user: { username: user.username, fullName: user.fullName }
    };
  }
  const { token } = await sessions.issueToken(user, { mfa: false, ip: ctx.ip, userAgent: ctx.userAgent });
  const previousLoginAt = await stampLogin(user.id);
  return { token, user: publicUser(user), previousLoginAt };
}

async function verify2fa(challengeToken, code, requestId, ctx = {}) {
  let payload;
  try {
    payload = verifyToken(challengeToken);
  } catch (e) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'انتهت جلسة التحقق، سجّل الدخول مرة أخرى', 401);
  }
  if (payload.type !== '2fa') {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'رمز تحقق غير صالح', 401);
  }
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التحقق بخطوتين يحتاج قاعدة بيانات', 503);

  const pool = getPool();
  const { rows } = await pool.query(
    'SELECT *, locked_until > NOW() AS locked FROM users WHERE id = $1', [payload.sub]);
  const row = rows[0];
  const invalid = new AppError(ErrorCodes.UNAUTHORIZED, 'رمز التحقق غير صحيح', 401);
  if (!row || !row.is_active || row.locked || !row.totp_enabled || row.totp_secret_enc == null) throw invalid;
  if (payload.tv !== row.token_version) throw invalid;

  const secret = decrypt(row.totp_secret_enc);
  let ok = await claimTotpStep(pool, row.id, secret, code);
  let remainingCodes = null;
  if (!ok) {
    const left = await claimBackupCode(pool, row, code);
    if (left) { ok = true; remainingCodes = left; }
  }
  if (!ok) {
    await pool.query(
      `UPDATE users SET
         locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN NOW() + make_interval(mins => $3) ELSE locked_until END,
         failed_attempts = CASE WHEN failed_attempts + 1 >= $2 THEN 0 ELSE failed_attempts + 1 END
       WHERE id = $1`, [row.id, MAX_FAILED, LOCK_MINUTES]);
    await audit.record(pool, { user: { id: row.id, branchId: row.branch_id }, entity: 'user', entityId: row.id,
      action: 'auth.2fa_failed', requestId });
    throw invalid;
  }

  await pool.query('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1', [row.id]);
  const user = mapUser(await withEffectiveRoles(pool, row));
  await audit.record(pool, { user: { id: row.id, branchId: row.branch_id }, entity: 'user', entityId: row.id,
    action: 'auth.login_2fa', requestId });
  const { token } = await sessions.issueToken(user, { mfa: true, ip: ctx.ip, userAgent: ctx.userAgent });
  const previousLoginAt = await stampLogin(user.id);
  return { token, user: publicUser({ ...user, mfaRequired: row.mfa_required }), backupCodesRemaining: remainingCodes?.length, previousLoginAt };
}

async function setup2fa(user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التحقق بخطوتين يحتاج قاعدة بيانات', 503);
  const pool = getPool();
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [user.id]);
  const row = rows[0];
  if (!row || !row.is_active) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
  if (row.totp_enabled) throw new AppError(ErrorCodes.CONFLICT, 'التحقق بخطوتين مفعّل بالفعل', 409);
  const secret = totp.generateSecret();
  await pool.query('UPDATE users SET totp_secret_enc = $2 WHERE id = $1', [user.id, encrypt(secret)]);
  await audit.record(pool, { user, action: 'auth.2fa_setup_started', entity: 'user', entityId: user.id });
  return {
    secret,
    otpauthUrl: totp.otpauthUrl({ secret, account: row.username }),
    hint: 'امسح رمز QR بتطبيق المصادقة ثم أدخل الرمز لتأكيد التفعيل'
  };
}

async function enable2fa(user, code) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التحقق بخطوتين يحتاج قاعدة بيانات', 503);
  const pool = getPool();
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [user.id]);
  const row = rows[0];
  if (!row || !row.is_active) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
  if (row.totp_enabled) throw new AppError(ErrorCodes.CONFLICT, 'التحقق بخطوتين مفعّل بالفعل', 409);
  if (!row.totp_secret_enc) throw new AppError(ErrorCodes.CONFLICT, 'ابدأ إعداد التحقق بخطوتين أولاً', 409);
  const secret = decrypt(row.totp_secret_enc);
  if (!await claimTotpStep(pool, user.id, secret, code)) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'رمز التحقق غير صحيح', 401);
  }
  const backupCodes = totp.generateBackupCodes();
  const { rows: [upd] } = await pool.query(
    `UPDATE users SET totp_enabled = true, totp_confirmed_at = NOW(),
       totp_backup_codes = $2::jsonb, token_version = token_version + 1
     WHERE id = $1 RETURNING *`, [user.id, JSON.stringify(backupCodes.map(totp.hashCode))]);
  // Password-only sessions end; this one continues on a new token.
  await sessions.endUserSessions(pool, user.id, { reason: '2fa', by: user.id });
  await audit.record(pool, { user, action: 'auth.2fa_enabled', entity: 'user', entityId: user.id });
  const { token } = await sessions.issueToken(mapUser(upd), { mfa: true });
  return { enabled: true, backupCodes, token };
}

async function disable2fa(user, { password, code }) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التحقق بخطوتين يحتاج قاعدة بيانات', 503);
  const pool = getPool();
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [user.id]);
  const row = rows[0];
  if (!row || !row.is_active) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
  if (!row.totp_enabled) throw new AppError(ErrorCodes.CONFLICT, 'التحقق بخطوتين غير مفعّل', 409);
  const okPassword = await verifyPassword(String(password || ''), row.password_hash);
  const secret = decrypt(row.totp_secret_enc);
  const okCode = okPassword && (await claimTotpStep(pool, row.id, secret, code) || Boolean(await claimBackupCode(pool, row, code)));
  if (!okPassword || !okCode) throw new AppError(ErrorCodes.UNAUTHORIZED, 'كلمة المرور أو الرمز غير صحيح', 401);
  if (config.security.require2fa && requiresMfa(row.roles)) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'هذا الدور يتطلب التحقق بخطوتين ولا يمكن تعطيله', 403);
  }
  await pool.query(
    `UPDATE users SET totp_enabled = false, totp_secret_enc = NULL, totp_confirmed_at = NULL,
       totp_backup_codes = '[]'::jsonb, token_version = token_version + 1 WHERE id = $1`, [user.id]);
  await sessions.endUserSessions(pool, user.id, { reason: '2fa', by: user.id });
  await audit.record(pool, { user, action: 'auth.2fa_disabled', entity: 'user', entityId: user.id });
  return { enabled: false };
}

async function regenerateBackupCodes(user, code) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التحقق بخطوتين يحتاج قاعدة بيانات', 503);
  const pool = getPool();
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [user.id]);
  const row = rows[0];
  if (!row || !row.totp_enabled) throw new AppError(ErrorCodes.CONFLICT, 'التحقق بخطوتين غير مفعّل', 409);
  if (!await claimTotpStep(pool, row.id, decrypt(row.totp_secret_enc), code)) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'رمز التحقق غير صحيح', 401);
  }
  const codes = totp.generateBackupCodes();
  await pool.query('UPDATE users SET totp_backup_codes = $2::jsonb WHERE id = $1',
    [user.id, JSON.stringify(codes.map(totp.hashCode))]);
  await audit.record(pool, { user, action: 'auth.2fa_backup_codes', entity: 'user', entityId: user.id });
  return { backupCodes: codes };
}

/**
 * Re-authenticate another user for a sensitive action (discount/price approval).
 * Does not issue a session. It shares the login lockout: wrong passwords count
 * toward MAX_FAILED and a locked account cannot approve. A wrong password and a
 * user without the permission get the same 401, so this cannot be used to test
 * whether a password is right.
 *
 * An approver with two-step verification on approves as they sign in: the password and a code
 * from their app (or a backup code). Without the code the answer says one is needed
 * (approvalCodeRequired); a wrong code counts toward the lockout like a wrong password.
 */
async function verifyCredentials(username, password, permission, code = null) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الاعتماد يحتاج قاعدة بيانات', 503);
  const denied = new AppError(ErrorCodes.UNAUTHORIZED,
    'بيانات اعتماد المشرف غير صحيحة أو لا يملك صلاحية الاعتماد', 401);
  const pool = getPool();
  const { rows } = await pool.query(
    'SELECT *, locked_until > NOW() AS locked FROM users WHERE username = $1', [normalize(username)]);
  const row = rows[0];
  dummyHash = dummyHash || await hashPassword('not-a-real-password');
  const ok = await verifyPassword(String(password || ''), row ? row.password_hash : dummyHash);
  if (!row || !row.is_active || row.locked) throw denied;
  if (!ok) {
    await pool.query(
      `UPDATE users SET
         locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN NOW() + make_interval(mins => $3) ELSE locked_until END,
         failed_attempts = CASE WHEN failed_attempts + 1 >= $2 THEN 0 ELSE failed_attempts + 1 END
       WHERE id = $1`, [row.id, MAX_FAILED, LOCK_MINUTES]);
    await audit.record(pool, { user: { id: row.id, branchId: row.branch_id }, action: 'auth.approval_failed',
      entity: 'user', entityId: row.id });
    throw denied;
  }
  const current = await withEffectiveRoles(pool, row);
  if (permission && !hasPermission(current.roles, permission)) throw denied;
  if (row.totp_enabled && row.totp_secret_enc != null) {
    const given = String(code || '').trim();
    if (!given) {
      throw new AppError(ErrorCodes.UNAUTHORIZED, 'المشرف مفعّل عنده التحقق بخطوتين: اكتب الرمز من تطبيقه', 401,
        { approvalCodeRequired: true });
    }
    let ok2 = await claimTotpStep(pool, row.id, decrypt(row.totp_secret_enc), given);
    if (!ok2) ok2 = !!(await claimBackupCode(pool, row, given));
    if (!ok2) {
      await pool.query(
        `UPDATE users SET
           locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN NOW() + make_interval(mins => $3) ELSE locked_until END,
           failed_attempts = CASE WHEN failed_attempts + 1 >= $2 THEN 0 ELSE failed_attempts + 1 END
         WHERE id = $1`, [row.id, MAX_FAILED, LOCK_MINUTES]);
      await audit.record(pool, { user: { id: row.id, branchId: row.branch_id }, action: 'auth.approval_2fa_failed',
        entity: 'user', entityId: row.id });
      throw new AppError(ErrorCodes.UNAUTHORIZED, 'رمز التحقق بخطوتين للمشرف غير صحيح', 401, { approvalCodeRequired: true });
    }
  }
  if (row.failed_attempts) await pool.query('UPDATE users SET failed_attempts = 0 WHERE id = $1', [row.id]);
  return mapUser(current);
}

async function setMfaRequired(userId, required, actor) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التحقق بخطوتين يحتاج قاعدة بيانات', 503);
  const { rows: target } = await getPool().query('SELECT id, roles, branch_id FROM users WHERE id = $1', [userId]);
  if (!target[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
  assertCanManageTarget(actor, target[0]);
  const { rows } = await getPool().query(
    'UPDATE users SET mfa_required = $2 WHERE id = $1 RETURNING id, username, roles, mfa_required', [userId, Boolean(required)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
  await audit.record(getPool(), { user: actor, action: 'auth.2fa_policy', entity: 'user', entityId: userId,
    after: { mfaRequired: Boolean(required) } });
  return { id: rows[0].id, username: rows[0].username, mfaRequired: rows[0].mfa_required };
}

async function ensureBootstrapAdmin() {
  const password = process.env.ADMIN_PASSWORD;
  const username = process.env.ADMIN_USERNAME || 'admin';
  if (!password) {
    throw new Error('ADMIN_PASSWORD is required to initialize the first administrator. No default or demo credentials are allowed.');
  }
  if (isDatabaseMock()) {
    if (users.has(normalize(username))) return;
  } else {
    const { rows } = await getPool().query('SELECT COUNT(*)::int AS n FROM users');
    if (rows[0].n > 0) return;
  }
  await createUser({
    username,
    password,
    fullName: process.env.ADMIN_FULL_NAME || 'مدير النظام',
    roles: ['super_admin']
  });
  logger.info('Bootstrap admin created', { username });
}

function checkPermission(user, permission) {
  if (!hasPermission(user.roles || [], permission) && !(user.tempPermissions || []).includes(permission)) {
    throw new AppError(
      ErrorCodes.INSUFFICIENT_PERMISSION,
      'ليس لديك صلاحية لتنفيذ هذا الإجراء',
      403
    );
  }
}

module.exports = {
  assertCanManageTarget,
  assertCanSetPassword,
  assertCanResetPassword,
  assertCanGrantRoles,
  createUser,
  listUsers,
  updateUser,
  setUserActive,
  authenticate,
  login,
  verify2fa,
  setup2fa,
  enable2fa,
  disable2fa,
  regenerateBackupCodes,
  setMfaRequired,
  verifyCredentials,
  ensureBootstrapAdmin,
  checkPermission,
  requiresMfa,
  MFA_ROLES,
  Roles
};
