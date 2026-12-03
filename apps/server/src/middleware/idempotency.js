/**
 * Idempotency-Key (plan: mandatory on every financial operation), stored in PostgreSQL.
 * - scoped per user (one user's key can never replay another user's response)
 * - same key + same request  -> stored response is replayed
 * - same key + different body -> 422 IDEMPOTENCY_CONFLICT
 * - same key still running    -> 409 (a crashed request is taken over after 2 minutes)
 * - 5xx responses are not kept, so the client can safely retry
 * Must run AFTER authentication.
 */
const crypto = require('crypto');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { getPool } = require('../core/db/pool');

const STALE_SECONDS = 120;

function requireIdempotency(req, res, next) {
  (async () => {
    const key = req.headers['idempotency-key'];
    if (!key || key.length > 100) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR,
        'ترويسة Idempotency-Key مطلوبة لهذه العملية (حتى 100 حرف)', 400);
    }
    const userId = req.user.id;
    const hash = crypto.createHash('sha256')
      .update(`${req.method} ${req.baseUrl}${req.path}\n${JSON.stringify(req.body || {})}`)
      .digest('hex');
    const pool = getPool();

    const ins = await pool.query(
      `INSERT INTO idempotency_keys(user_id, key, request_hash) VALUES ($1,$2,$3)
       ON CONFLICT DO NOTHING RETURNING 1`, [userId, key, hash]);

    if (!ins.rowCount) {
      const { rows } = await pool.query(
        'SELECT * FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key]);
      const row = rows[0];
      if (row.request_hash !== hash) {
        throw new AppError(ErrorCodes.IDEMPOTENCY_CONFLICT,
          'نفس مفتاح Idempotency-Key استُخدم مع طلب مختلف', 422);
      }
      if (row.status_code != null) {
        res.setHeader('Idempotent-Replayed', 'true');
        return res.status(row.status_code).json(row.response);
      }
      const take = await pool.query(
        `UPDATE idempotency_keys SET created_at = NOW()
         WHERE user_id = $1 AND key = $2 AND status_code IS NULL
           AND created_at < NOW() - ($3 || ' seconds')::interval RETURNING 1`,
        [userId, key, String(STALE_SECONDS)]);
      if (!take.rowCount) {
        throw new AppError(ErrorCodes.CONFLICT, 'الطلب نفسه قيد التنفيذ، حاول بعد لحظات', 409);
      }
    }

    const original = res.json.bind(res);
    res.json = (body) => {
      const status = res.statusCode;
      const done = status >= 500
        ? pool.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key])
        : pool.query(
          'UPDATE idempotency_keys SET status_code = $3, response = $4 WHERE user_id = $1 AND key = $2',
          [userId, key, status, JSON.stringify(body)]);
      done.catch(() => {}).then(() => original(body));
      return res;
    };
    next();
  })().catch(next);
}

module.exports = { requireIdempotency };
