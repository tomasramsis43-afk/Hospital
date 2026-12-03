/**
 * Auth Service
 * Phase 0.4 - Authentication & Authorization foundation
 */

const { hasPermission, permissionsFor, Roles } = require('../../../../../packages/shared/roles');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { hashPassword, verifyPassword, needsRehash } = require('../../core/auth/password');
const { signToken } = require('../../core/auth/token');
const { config } = require('../../config');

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
    permissions: permissionsFor(user.roles),
    branchId: user.branchId
  };
}


function mapUser(r) {
  const roles = r.roles || [];
  return {
    id: r.id, username: r.username, fullName: r.full_name, roles,
    permissions: permissionsFor(roles), branchId: r.branch_id || 1, tokenVersion: r.token_version
  };
}

const publicUser = ({ tokenVersion, ...user }) => user;
const normalize = (username) => String(username || '').trim().toLowerCase();

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
let dummyHash;

async function createUser(data, actor) {
  if (isDatabaseMock()) return createUserMem(data);
  const { username, password, fullName, roles = [], branchId = 1 } = data;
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
  try {
    const user = await withTransaction(async (client) => {
      const res = await client.query(
        'INSERT INTO users (username, password_hash, full_name, roles, branch_id) VALUES ($1,$2,$3,$4,$5) RETURNING *',
        [normalize(username), passwordHash, fullName.trim(), roles, branchId]);
      const created = mapUser(res.rows[0]);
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
  const token = signToken({ sub: user.id, username: user.username, fullName: user.fullName, roles: user.roles, branchId: user.branchId, tv: user.tokenVersion });
  return { token, user: publicUser(user) };
}

async function ensureBootstrapAdmin() {
  if (isDatabaseMock()) return;
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return;
  const { rows } = await getPool().query('SELECT COUNT(*)::int AS n FROM users');
  if (rows[0].n > 0) return;
  await createUser({
    username: process.env.ADMIN_USERNAME || 'admin',
    password,
    fullName: process.env.ADMIN_FULL_NAME || 'مدير النظام',
    roles: ['super_admin']
  });
  logger.info('Bootstrap admin created', { username: process.env.ADMIN_USERNAME || 'admin' });
}

function checkPermission(user, permission) {
  if (!hasPermission(user.roles || [], permission)) {
    throw new AppError(
      ErrorCodes.INSUFFICIENT_PERMISSION,
      'ليس لديك صلاحية لتنفيذ هذا الإجراء',
      403
    );
  }
}

module.exports = {
  createUser,
  authenticate,
  login,
  ensureBootstrapAdmin,
  checkPermission,
  Roles
};
