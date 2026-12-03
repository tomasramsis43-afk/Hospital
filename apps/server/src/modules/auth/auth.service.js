/**
 * Auth Service
 * Phase 0.4 - Authentication & Authorization foundation
 * Uses Argon2id later (as per plan)
 */

const { hasPermission, Roles } = require('../../../../../packages/shared/roles');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { isDatabaseMock, getPool } = require('../../core/db/pool');
const { hashPassword, verifyPassword } = require('../../core/auth/password');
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
    branchId: user.branchId
  };
}


function mapUser(r) {
  return { id: r.id, username: r.username, fullName: r.full_name, roles: r.roles || [], branchId: r.branch_id || 1 };
}

async function createUser(data) {
  if (isDatabaseMock()) return createUserMem(data);
  const { username, password, fullName, roles = [], branchId = 1 } = data;
  if (!username || !fullName || !password || String(password).length < 8) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اسم المستخدم والاسم الكامل وكلمة مرور (8 أحرف على الأقل) مطلوبة', 400);
  }
  try {
    const res = await getPool().query(
      'INSERT INTO users (username, password_hash, full_name, roles, branch_id) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [String(username).trim().toLowerCase(), hashPassword(password), fullName.trim(), roles, branchId]
    );
    logger.info('User created', { userId: res.rows[0].id, roles });
    return mapUser(res.rows[0]);
  } catch (err) {
    if (err.code === '23505') throw new AppError(ErrorCodes.CONFLICT, 'اسم المستخدم موجود مسبقاً', 409);
    throw err;
  }
}

async function authenticate(username, password) {
  if (isDatabaseMock()) return authenticateMem(username, password);
  const res = await getPool().query('SELECT * FROM users WHERE username = $1', [String(username || '').trim().toLowerCase()]);
  const row = res.rows[0];
  // Always run a hash verification to keep timing similar
  const ok = row ? verifyPassword(String(password || ''), row.password_hash) : verifyPassword('x', 'scrypt$16384$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==');
  if (!row || !row.is_active || !ok) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'بيانات الدخول غير صحيحة', 401);
  }
  return mapUser(row);
}

async function login(username, password) {
  const user = await authenticate(username, password);
  const token = signToken({ sub: user.id, username: user.username, fullName: user.fullName, roles: user.roles, branchId: user.branchId });
  return { token, user };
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
