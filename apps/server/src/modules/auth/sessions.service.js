/**
 * Sign-in sessions and passwords.
 *
 * Every access token carries a session id (sid). The session row lets an administrator see who is
 * signed in and end any session at once; the authenticate middleware refuses a token whose session
 * has ended. A user changes their own password here; an administrator's reset makes them choose a
 * new one at their next sign-in.
 */
const crypto = require('crypto');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { hashPassword, verifyPassword } = require('../../core/auth/password');
const { signToken } = require('../../core/auth/token');
const { config } = require('../../config');
const { hasPermission } = require('../../../../../packages/shared/roles');

const HISTORY = 5;
const MIN_LENGTH = 12;
// last_seen_at is written at most once a minute per session.
const SEEN_EVERY_MS = 60000;

function expirySeconds() {
  const m = /^(\d+)([smhd])$/.exec(config.security.jwtExpiresIn || '8h');
  return m ? Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2]] : 8 * 3600;
}

const clip = (v, n) => (v == null ? null : String(v).slice(0, n));

/** Starts a session and returns an access token bound to it. */
async function issueToken(user, { mfa = false, ip = null, userAgent = null } = {}, db = null) {
  const claims = { sub: user.id, username: user.username, fullName: user.fullName,
    roles: user.roles, branchId: user.branchId, tv: user.tokenVersion, mfa };
  if (isDatabaseMock()) return { token: signToken(claims), sessionId: null };
  const sid = crypto.randomUUID();
  await (db || getPool()).query(
    `INSERT INTO user_sessions (id, user_id, branch_id, ip, user_agent, mfa, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW() + make_interval(secs => $7))`,
    [sid, user.id, user.branchId || 1, clip(ip, 64), clip(userAgent, 300), mfa, expirySeconds()]);
  return { token: signToken({ ...claims, sid }), sessionId: sid };
}

/** True while the session is open. Touches last_seen_at now and then. */
async function checkSession(sid, userId) {
  const { rows } = await getPool().query(
    `SELECT user_id, ended_at, expires_at > NOW() AS live, last_seen_at FROM user_sessions WHERE id = $1`, [sid]);
  const s = rows[0];
  if (!s || Number(s.user_id) !== Number(userId) || s.ended_at || !s.live) return false;
  if (Date.now() - new Date(s.last_seen_at).getTime() > SEEN_EVERY_MS) {
    await getPool().query('UPDATE user_sessions SET last_seen_at = NOW() WHERE id = $1', [sid]);
  }
  return true;
}

async function endUserSessions(db, userId, { reason, by = null, except = null } = {}) {
  const { rowCount } = await db.query(
    `UPDATE user_sessions SET ended_at = NOW(), end_reason = $2, ended_by = $3
      WHERE user_id = $1 AND ended_at IS NULL AND ($4::uuid IS NULL OR id <> $4::uuid)`,
    [userId, reason, by, except]);
  return rowCount;
}

async function logout(user) {
  if (isDatabaseMock() || !user.sessionId) return { ok: true };
  await getPool().query(
    `UPDATE user_sessions SET ended_at = NOW(), end_reason = 'logout', ended_by = $2
      WHERE id = $1 AND ended_at IS NULL`, [user.sessionId, user.id]);
  return { ok: true };
}

const mapSession = (r, currentSid) => ({
  id: r.id, userId: r.user_id, username: r.username, fullName: r.full_name, roles: r.roles || [],
  ip: r.ip, userAgent: r.user_agent, mfa: r.mfa, createdAt: r.created_at, lastSeenAt: r.last_seen_at,
  expiresAt: r.expires_at, current: r.id === currentSid
});

/** Open sessions in the administrator's branch (every branch for a super admin). */
async function listSessions(actor, { userId = null } = {}) {
  if (isDatabaseMock()) return [];
  const all = (actor.roles || []).includes('super_admin');
  const params = [];
  let where = 's.ended_at IS NULL AND s.expires_at > NOW()';
  if (!all) { params.push(actor.branchId || 1); where += ` AND s.branch_id = $${params.length}`; }
  if (userId) { params.push(userId); where += ` AND s.user_id = $${params.length}`; }
  const { rows } = await getPool().query(
    `SELECT s.*, u.username, u.full_name, u.roles FROM user_sessions s JOIN users u ON u.id = s.user_id
      WHERE ${where} ORDER BY s.last_seen_at DESC LIMIT 500`, params);
  return rows.map((r) => mapSession(r, actor.sessionId));
}

async function mySessions(user) {
  if (isDatabaseMock()) return [];
  const { rows } = await getPool().query(
    `SELECT s.*, u.username, u.full_name, u.roles FROM user_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.user_id = $1 AND s.ended_at IS NULL AND s.expires_at > NOW() ORDER BY s.last_seen_at DESC`, [user.id]);
  return rows.map((r) => mapSession(r, user.sessionId));
}

async function lockSessionInBranch(client, id, actor) {
  const { rows } = await client.query('SELECT * FROM user_sessions WHERE id = $1 FOR UPDATE', [id]);
  const s = rows[0];
  const all = (actor.roles || []).includes('super_admin');
  if (!s || (!all && Number(s.branch_id) !== Number(actor.branchId || 1))) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الجلسة غير موجودة', 404);
  }
  return s;
}

/** An administrator ends one session. */
async function endSession(id, actor) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الجلسات تحتاج قاعدة بيانات', 503);
  return withTransaction(async (client) => {
    const s = await lockSessionInBranch(client, id, actor);
    if (s.ended_at) throw new AppError(ErrorCodes.CONFLICT, 'الجلسة منتهية بالفعل', 409);
    if (s.id === actor.sessionId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'هذه جلستك الحالية، استخدم زر الخروج', 400);
    await client.query(`UPDATE user_sessions SET ended_at = NOW(), end_reason = 'admin', ended_by = $2 WHERE id = $1`, [id, actor.id]);
    await audit.record(client, { user: actor, action: 'auth.session_ended', entity: 'user', entityId: s.user_id,
      after: { sessionId: id, ip: s.ip } });
    return { ok: true };
  }, actor);
}

/** An administrator ends every session of one user. */
async function endAllForUser(userId, actor) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الجلسات تحتاج قاعدة بيانات', 503);
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT id, branch_id FROM users WHERE id = $1', [userId]);
    const all = (actor.roles || []).includes('super_admin');
    if (!rows[0] || (!all && Number(rows[0].branch_id || 1) !== Number(actor.branchId || 1))) {
      throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
    }
    const ended = await endUserSessions(client, userId, { reason: 'admin', by: actor.id, except: actor.sessionId || null });
    await audit.record(client, { user: actor, action: 'auth.sessions_ended', entity: 'user', entityId: userId, after: { ended } });
    return { ended };
  }, actor);
}

/** A user ends their other sessions (another device, a shared computer left signed in). */
async function endMyOtherSessions(user) {
  if (isDatabaseMock()) return { ended: 0 };
  const ended = await endUserSessions(getPool(), user.id, { reason: 'self', by: user.id, except: user.sessionId || null });
  await audit.record(getPool(), { user, action: 'auth.sessions_ended', entity: 'user', entityId: user.id, after: { ended, self: true } });
  return { ended };
}

/**
 * Password rules: 12+ characters, letters and digits, not the username, not one of the last five.
 * Returns the list of rules the password breaks (empty when it passes).
 */
function passwordProblems(password, username) {
  const p = String(password || '');
  const out = [];
  if (p.length < MIN_LENGTH) out.push(`كلمة المرور ${MIN_LENGTH} حرفاً على الأقل`);
  if (!/[A-Za-z؀-ۿ]/.test(p) || !/\d/.test(p)) out.push('كلمة المرور تحتوي على حروف وأرقام');
  if (username && p.toLowerCase().includes(String(username).toLowerCase())) out.push('كلمة المرور لا تحتوي على اسم المستخدم');
  if (/^(.)\1+$/.test(p)) out.push('كلمة المرور ليست حرفاً واحداً مكرراً');
  return out;
}

function assertPassword(password, username) {
  const problems = passwordProblems(password, username);
  if (problems.length) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, problems[0], 400, { fields: ['newPassword'], problems });
  }
}

async function usedBefore(row, password) {
  const old = [row.password_hash, ...(Array.isArray(row.password_history) ? row.password_history : [])];
  for (const h of old.slice(0, HISTORY + 1)) {
    if (h && await verifyPassword(password, h)) return true;
  }
  return false;
}

/** New hash plus the history kept for it. */
async function nextPassword(row, password) {
  const hash = await hashPassword(password);
  const history = [row.password_hash, ...(Array.isArray(row.password_history) ? row.password_history : [])]
    .filter(Boolean).slice(0, HISTORY);
  return { hash, history };
}

/**
 * The user changes their own password. Every other session ends; this one continues with a
 * fresh token, since the token version moves on.
 */
async function changePassword(user, { currentPassword, newPassword }, ctx = {}) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'تغيير كلمة المرور يحتاج قاعدة بيانات', 503);
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [user.id]);
    const row = rows[0];
    if (!row || !row.is_active) throw new AppError(ErrorCodes.UNAUTHORIZED, 'الجلسة غير صالحة أو منتهية', 401);
    if (!await verifyPassword(String(currentPassword || ''), row.password_hash)) {
      await audit.record(client, { user, action: 'auth.password_change_failed', entity: 'user', entityId: user.id });
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كلمة المرور الحالية غير صحيحة', 400, { fields: ['currentPassword'] });
    }
    assertPassword(newPassword, row.username);
    if (await usedBefore(row, newPassword)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, `اختر كلمة مرور لم تستخدمها في آخر ${HISTORY} مرات`, 400, { fields: ['newPassword'] });
    }
    const { hash, history } = await nextPassword(row, newPassword);
    const { rows: [upd] } = await client.query(
      `UPDATE users SET password_hash = $2, password_history = $3::jsonb, password_changed_at = NOW(),
              must_change_password = false, token_version = token_version + 1, failed_attempts = 0, locked_until = NULL
        WHERE id = $1 RETURNING *`, [user.id, hash, JSON.stringify(history)]);
    const ended = await endUserSessions(client, user.id, { reason: 'password', by: user.id });
    await audit.record(client, { user, action: 'auth.password_changed', entity: 'user', entityId: user.id, after: { sessionsEnded: ended } });
    const fresh = { id: upd.id, username: upd.username, fullName: upd.full_name, roles: upd.roles || [],
      branchId: upd.branch_id || 1, tokenVersion: upd.token_version };
    const { token } = await issueToken(fresh, { mfa: Boolean(upd.totp_enabled), ip: ctx.ip, userAgent: ctx.userAgent }, client);
    return { token, user: { ...fresh, tokenVersion: undefined, twoFactorEnabled: Boolean(upd.totp_enabled), mustChangePassword: false } };
  }, user);
}

/**
 * An administrator resets a user's password to a temporary one, shown once. The user is signed out
 * everywhere and must choose a new password at the next sign-in.
 */
async function resetPassword(userId, actor, assertCanManageTarget) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'إعادة التعيين تحتاج قاعدة بيانات', 503);
  if (Number(userId) === Number(actor.id)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'غيّر كلمة مرورك من صفحة حسابي', 400);
  }
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [userId]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المستخدم غير موجود', 404);
    assertCanManageTarget(actor, rows[0]);
    const temporary = temporaryPassword();
    const { hash, history } = await nextPassword(rows[0], temporary);
    await client.query(
      `UPDATE users SET password_hash = $2, password_history = $3::jsonb, password_changed_at = NOW(),
              must_change_password = true, token_version = token_version + 1, failed_attempts = 0, locked_until = NULL
        WHERE id = $1`, [userId, hash, JSON.stringify(history)]);
    const ended = await endUserSessions(client, userId, { reason: 'reset', by: actor.id });
    await audit.record(client, { user: actor, action: 'auth.password_reset', entity: 'user', entityId: userId, after: { sessionsEnded: ended } });
    return { temporaryPassword: temporary, username: rows[0].username, sessionsEnded: ended };
  }, actor);
}

// Easy to read aloud or copy: no 0/O or 1/l/I.
function temporaryPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const pick = (set, n) => Array.from({ length: n }, () => set[crypto.randomInt(set.length)]).join('');
  return `${pick(letters, 4)}-${pick(digits, 4)}-${pick(letters, 4)}`;
}

const canManageSessions = (user) => hasPermission(user?.roles || [], 'user:manage');

module.exports = {
  issueToken, checkSession, endUserSessions, logout, listSessions, mySessions, endSession, endAllForUser,
  endMyOtherSessions, changePassword, resetPassword, passwordProblems, temporaryPassword, canManageSessions,
  HISTORY, MIN_LENGTH
};
