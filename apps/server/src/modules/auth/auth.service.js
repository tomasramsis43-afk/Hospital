/**
 * Auth Service
 * Phase 0.4 - Authentication & Authorization foundation
 * Uses Argon2id later (as per plan)
 */

const { hasPermission, Roles } = require('../../../../packages/shared/roles');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');

// Temporary in-memory users for foundation stage
const users = new Map();

async function createUser({ username, password, fullName, roles = [], branchId = 1 }) {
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

async function authenticate(username, password) {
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
  checkPermission,
  Roles
};
