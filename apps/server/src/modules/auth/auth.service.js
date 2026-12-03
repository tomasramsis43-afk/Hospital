/**
 * Auth Service — DB-backed, Argon2id password hashing, JWT sessions,
 * temporary lockout after repeated failures.
 */
const argon2 = require('argon2');
const jwt = require('jsonwebtoken');
const { hasPermission, Roles } = require('../../../../../packages/shared/roles');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { getPool } = require('../../core/db/pool');
const { config } = require('../../config');

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const BAD_CREDS = () => new AppError(ErrorCodes.UNAUTHORIZED, 'بيانات الدخول غير صحيحة', 401);

const publicUser = (r) => ({
  id: r.id, username: r.username, fullName: r.full_name,
  roles: r.roles, branchId: r.branch_id
});

async function createUser({ username, password, fullName, roles = [], branchId = 1 }) {
  if (!username || !password || !fullName) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اسم المستخدم وكلمة المرور والاسم مطلوبة', 400);
  }
  if (password.length < 10) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كلمة المرور لا تقل عن 10 أحرف', 400);
  }
  const known = Object.values(Roles);
  const bad = roles.filter(r => !known.includes(r));
  if (bad.length) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'أدوار غير معروفة', 400, { roles: bad });
  }
  const hash = await argon2.hash(password, { type: argon2.argon2id });
  try {
    const { rows } = await getPool().query(
      `INSERT INTO users(username, password_hash, full_name, roles, branch_id)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [username, hash, fullName, roles, branchId]
    );
    logger.info('User created', { userId: rows[0].id, roles });
    return publicUser(rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      throw new AppError(ErrorCodes.CONFLICT, 'اسم المستخدم موجود مسبقاً', 409);
    }
    throw err;
  }
}

async function authenticate(username, password) {
  const pool = getPool();
  const { rows } = await pool.query('SELECT * FROM users WHERE username = $1', [username || '']);
  const user = rows[0];
  if (!user || !user.is_active) {
    // burn comparable time so unknown users are not distinguishable by timing
    await argon2.hash(String(password || ''), { type: argon2.argon2id }).catch(() => {});
    throw BAD_CREDS();
  }
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'الحساب مقفل مؤقتاً، حاول لاحقاً', 423);
  }
  const ok = await argon2.verify(user.password_hash, String(password || '')).catch(() => false);
  if (!ok) {
    await pool.query(
      `UPDATE users SET failed_logins = failed_logins + 1,
         locked_until = CASE WHEN failed_logins + 1 >= $2
           THEN NOW() + ($3 || ' minutes')::interval ELSE locked_until END
       WHERE id = $1`,
      [user.id, MAX_FAILED, String(LOCK_MINUTES)]
    );
    throw BAD_CREDS();
  }
  await pool.query(
    'UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = NOW() WHERE id = $1',
    [user.id]
  );
  return publicUser(user);
}

function issueToken(user) {
  return jwt.sign(
    { sub: user.id, roles: user.roles, branchId: user.branchId, username: user.username },
    config.security.jwtSecret,
    { expiresIn: config.security.jwtExpiresIn, algorithm: 'HS256' }
  );
}

function verifyToken(token) {
  try {
    const p = jwt.verify(token, config.security.jwtSecret, { algorithms: ['HS256'] });
    return { id: p.sub, roles: p.roles || [], branchId: p.branchId, username: p.username };
  } catch (e) {
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'الجلسة غير صالحة أو منتهية', 401);
  }
}

function checkPermission(user, permission) {
  if (!hasPermission(user.roles || [], permission)) {
    throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION,
      'ليس لديك صلاحية لتنفيذ هذا الإجراء', 403);
  }
}

module.exports = { createUser, authenticate, issueToken, verifyToken, checkPermission, Roles };
