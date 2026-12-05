/**
 * Auth Service
 * Phase 0.4 - Authentication & Authorization foundation
 */

const { hasPermission, Roles } = require('../../../../../packages/shared/roles');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { hashPassword, verifyPassword, needsRehash } = require('../../core/auth/password');
const { signToken, verifyToken } = require('../../core/auth/token');
const { config } = require('../../config');
const totp = require('../../core/auth/totp');
const { encrypt, decrypt } = require('../../core/crypto/fieldCrypto');

// Temporary in-memory users for foundation stage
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

  // In real version: hash with Argon2id
  user.passwordHash = `hashed:${password}`;

  users.set(username, user);
  logger.info('User created', { userId: user.id, roles });
  return { id: user.id, username, fullName, roles, branchId };
}

async function authenticateMem(username, password) {
  const user = users.get(username);
  if (!user || !user.isActive) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'بيانات الدخول غير صحيحة', 401);
  }

  // Simple check for foundation (replace with Argon2id verify)
  if (user.passwordHash !== `hashed:${password}`) {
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
    twoFactorEnabled: Boolean(r.totp_enabled), mfaRequired: Boolean(r.mfa_required)
  };
}

const publicUser = ({ tokenVersion, ...user }) => user;
const normalize = (username) => String(username || '').trim().toLowerCase();

// Roles that must protect the account with a second factor.
const MFA_ROLES = new Set(['super_admin', 'general_manager', 'financial_director', 'accountant',
  'cashier', 'cashier_supervisor', 'data_protection_officer', 'it_admin']);
const requiresMfa = (roles = []) => roles.some((r) => MFA_ROLES.has(r));

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
let dummyHash;

async function createUser(data, actor) {
  if (isDatabaseMock()) return createUserMem(data);
  const { username, password, fullName, roles = [], branchId = 1, specialties = [] } = data;
  if (!username || !fullName || !password || String(password).length < 12) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اسم المستخدم والاسم الكامل وكلمة مرور (12 حرفاً على الأقل) مطلوبة', 400);
  }
  if (roles.some((r) => !Object.values(Roles).includes(r))) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'دور غير معروف', 400);
  }
  if (actor && roles.includes(Roles.SUPER_ADMIN) && !actor.roles.includes(Roles.SUPER_ADMIN)) {
    throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك منح هذا الدور', 403);
  }
  const passwordHash = await hashPassword(password);
  const specs = Array.isArray(specialties) ? specialties.filter(Boolean) : [];
  try {
    const user = await withTransaction(async (client) => {
      const res = await client.query(
        `INSERT INTO users (username, password_hash, full_name, roles, branch_id, specialties)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [normalize(username), passwordHash, fullName.trim(), roles, branchId, specs]);
      const created = mapUser(res.rows[0]);
      created.specialties = res.rows[0].specialties || [];
      await audit.record(client, { user: actor, action: 'user.create', entity: 'user', entityId: created.id, after: { username: created.username, roles } });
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
  if (role) {
    params.push(role);
    where.push(`$${params.length} = ANY(roles)`);
  }
  if (q) {
    params.push(`%${String(q).trim()}%`);
    where.push(`(username ILIKE $${params.length} OR full_name ILIKE $${params.length})`);
  }
  if (active === true || active === 'true') where.push('is_active = true');
  if (active === false || active === 'false') where.push('is_active = false');
  params.push(Math.min(Number(limit) || 100, 300));
  const { rows } = await getPool().query(
    `SELECT id, username, full_name, roles, branch_id, is_active, specialties, mfa_required, last_login_at, created_at
       FROM users WHERE ${where.join(' AND ')}
       ORDER BY full_name ASC LIMIT $${params.length}`, params);
  return rows.map((r) => ({
    id: r.id, username: r.username, fullName: r.full_name, roles: r.roles || [],
    branchId: r.branch_id, isActive: r.is_active, specialties: r.specialties || [],
    mfaRequired: r.mfa_required, lastLoginAt: r.last_login_at, createdAt: r.created_at
  }));
}

async function updateUser(id, data, actor) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'تعديل المستخدمين يحتاج قاعدة بيانات', 503);
  const { fullName, roles, specialties, password, branchId } = data;
  if (roles && roles.some((r) => !Object.values(Roles).includes(r))) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'دور غير معروف', 400);
  }
  if (roles && roles.includes(Roles.SUPER_ADMIN) && actor && !actor.roles.includes(Roles.SUPER_ADMIN)) {
    throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'لا يمكنك منح هذا الدور', 403);
  }
  return withTransaction(async (client) => {
    const { rows: existing } = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id]);
    if (!existing[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
    const sets = [];
    const params = [];
    if (fullName != null) { params.push(String(fullName).trim()); sets.push(`full_name = $${params.length}`); }
    if (roles != null) { params.push(roles); sets.push(`roles = $${params.length}`); }
    if (specialties != null) { params.push(specialties); sets.push(`specialties = $${params.length}`); }
    if (branchId != null) { params.push(branchId); sets.push(`branch_id = $${params.length}`); }
    if (password) {
      if (String(password).length < 12) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كلمة المرور 12 حرفاً على الأقل', 400);
      params.push(await hashPassword(password));
      sets.push(`password_hash = $${params.length}`);
      sets.push('token_version = token_version + 1');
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
    return publicUser(u);
  }, actor);
}

async function setUserActive(id, isActive, actor) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'تعديل المستخدمين يحتاج قاعدة بيانات', 503);
  if (actor && Number(actor.id) === Number(id) && !isActive) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يمكنك تعطيل حسابك الحالي', 400);
  }
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE users SET is_active = $2, token_version = CASE WHEN $2 = false THEN token_version + 1 ELSE token_version END
       WHERE id = $1 RETURNING *`, [id, !!isActive]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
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
  return mapUser(row);
}

async function login(username, password, requestId) {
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
  const token = signToken({ sub: user.id, username: user.username, fullName: user.fullName,
    roles: user.roles, branchId: user.branchId, tv: user.tokenVersion, mfa: false });
  return { token, user: publicUser(user) };
}

async function verify2fa(challengeToken, code, requestId) {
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
  let ok = totp.verify(secret, code);
  let remainingCodes = null;
  if (!ok) {
    const left = totp.consumeBackupCode(row.totp_backup_codes, code);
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

  await pool.query(
    `UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = NOW()
       ${remainingCodes ? ', totp_backup_codes = $2::jsonb' : ''} WHERE id = $1`,
    remainingCodes ? [row.id, JSON.stringify(remainingCodes)] : [row.id]);
  const user = mapUser(row);
  await audit.record(pool, { user: { id: row.id, branchId: row.branch_id }, entity: 'user', entityId: row.id,
    action: 'auth.login_2fa', requestId });
  const token = signToken({ sub: user.id, username: user.username, fullName: user.fullName,
    roles: user.roles, branchId: user.branchId, tv: user.tokenVersion, mfa: true });
  return { token, user: publicUser({ ...user, mfaRequired: row.mfa_required }), backupCodesRemaining: remainingCodes?.length };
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
  if (!totp.verify(secret, code)) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'رمز التحقق غير صحيح', 401);
  }
  const backupCodes = totp.generateBackupCodes();
  await pool.query(
    `UPDATE users SET totp_enabled = true, totp_confirmed_at = NOW(),
       totp_backup_codes = $2::jsonb, token_version = token_version + 1
     WHERE id = $1`, [user.id, JSON.stringify(backupCodes.map(totp.hashCode))]);
  await audit.record(pool, { user, action: 'auth.2fa_enabled', entity: 'user', entityId: user.id });
  const updated = { ...user, tokenVersion: (user.tokenVersion || 0) + 1 };
  const token = signToken({ sub: updated.id, username: updated.username, fullName: updated.fullName,
    roles: updated.roles, branchId: updated.branchId, tv: updated.tokenVersion, mfa: true });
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
  const okCode = totp.verify(secret, code) || Boolean(totp.consumeBackupCode(row.totp_backup_codes, code));
  if (!okPassword || !okCode) throw new AppError(ErrorCodes.UNAUTHORIZED, 'كلمة المرور أو الرمز غير صحيح', 401);
  if (config.security.require2fa && requiresMfa(row.roles)) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'هذا الدور يتطلب التحقق بخطوتين ولا يمكن تعطيله', 403);
  }
  await pool.query(
    `UPDATE users SET totp_enabled = false, totp_secret_enc = NULL, totp_confirmed_at = NULL,
       totp_backup_codes = '[]'::jsonb, token_version = token_version + 1 WHERE id = $1`, [user.id]);
  await audit.record(pool, { user, action: 'auth.2fa_disabled', entity: 'user', entityId: user.id });
  return { enabled: false };
}

async function regenerateBackupCodes(user, code) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التحقق بخطوتين يحتاج قاعدة بيانات', 503);
  const pool = getPool();
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [user.id]);
  const row = rows[0];
  if (!row || !row.totp_enabled) throw new AppError(ErrorCodes.CONFLICT, 'التحقق بخطوتين غير مفعّل', 409);
  if (!totp.verify(decrypt(row.totp_secret_enc), code)) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'رمز التحقق غير صحيح', 401);
  }
  const codes = totp.generateBackupCodes();
  await pool.query('UPDATE users SET totp_backup_codes = $2::jsonb WHERE id = $1',
    [user.id, JSON.stringify(codes.map(totp.hashCode))]);
  await audit.record(pool, { user, action: 'auth.2fa_backup_codes', entity: 'user', entityId: user.id });
  return { backupCodes: codes };
}

/**
 * Re-authenticate another user for a sensitive action (discount approval).
 * Does not issue a session and does not touch login lockout counters.
 */
async function verifyCredentials(username, password, permission) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الاعتماد يحتاج قاعدة بيانات', 503);
  const pool = getPool();
  const { rows } = await pool.query('SELECT * FROM users WHERE username = $1', [normalize(username)]);
  const row = rows[0];
  dummyHash = dummyHash || await hashPassword('not-a-real-password');
  const ok = await verifyPassword(String(password || ''), row ? row.password_hash : dummyHash);
  if (!row || !row.is_active || !ok) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'بيانات اعتماد المشرف غير صحيحة', 401);
  }
  if (permission && !hasPermission(row.roles || [], permission)) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'هذا المستخدم لا يملك صلاحية الاعتماد', 403);
  }
  return mapUser(row);
}

async function setMfaRequired(userId, required, actor) {  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التحقق بخطوتين يحتاج قاعدة بيانات', 503);
  const { rows } = await getPool().query(
    'UPDATE users SET mfa_required = $2 WHERE id = $1 RETURNING id, username, roles, mfa_required', [userId, Boolean(required)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
  await audit.record(getPool(), { user: actor, action: 'auth.2fa_policy', entity: 'user', entityId: userId,
    after: { mfaRequired: Boolean(required) } });
  return { id: rows[0].id, username: rows[0].username, mfaRequired: rows[0].mfa_required };
}

async function ensureBootstrapAdmin() {
  const password = process.env.ADMIN_PASSWORD || (isDatabaseMock() ? 'Admin12345678' : '');
  const username = process.env.ADMIN_USERNAME || 'admin';
  if (isDatabaseMock()) {
    if (!users.has(username)) {
      await createUserMem({
        username,
        password: password || 'Admin12345678',
        fullName: process.env.ADMIN_FULL_NAME || 'مدير النظام',
        roles: ['super_admin']
      });
      // Operational demo users (memory only)
      for (const u of [
        { username: 'reception', password: 'Reception1234', fullName: 'موظف استقبال', roles: ['reception'] },
        { username: 'cashier', password: 'Cashier123456', fullName: 'موظف خزنة', roles: ['cashier'] },
        { username: 'doctor', password: 'Doctor1234567', fullName: 'طبيب', roles: ['doctor'] }
      ]) {
        if (!users.has(u.username)) await createUserMem(u);
      }
      logger.info('Mock admin + demo users ready', { username, hint: 'password from ADMIN_PASSWORD or Admin12345678' });
    }
    return;
  }
  const { rows } = await getPool().query('SELECT COUNT(*)::int AS n FROM users');
  if (rows[0].n > 0) return;
  if (!password) {
    throw new Error('ADMIN_PASSWORD is required to initialize the first administrator on an empty database');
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
