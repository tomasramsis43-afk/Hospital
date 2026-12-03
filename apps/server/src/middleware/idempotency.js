/**
 * Idempotency-Key (required on every money operation).
 * - First request claims the key and runs; its response is stored with the key
 * - Same key + same request: the stored response is replayed, nothing runs twice
 * - Same key + different request: 422
 * - Same key while the first is still running: 409
 * - Failed requests release the key so the client can fix and retry
 */
const crypto = require('crypto');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { getPool } = require('../core/db/pool');

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const STALE_CLAIM = "interval '2 minutes'";

function idempotent(req, res, next) {
  const key = req.headers['idempotency-key'];
  if (!key || !KEY_PATTERN.test(key)) {
    return next(new AppError(ErrorCodes.VALIDATION_ERROR,
      'مطلوب Idempotency-Key (8 إلى 128 حرفاً أو رقماً)', 400, { fields: ['Idempotency-Key'] }));
  }
  run(req, res, next, key).catch(next);
}

async function run(req, res, next, key) {
  const pool = getPool();
  const userId = req.user.id;
  const path = req.baseUrl + req.path;
  const hash = crypto.createHash('sha256')
    .update(`${req.method} ${path}\n${JSON.stringify(req.body ?? {})}`).digest('hex');

  const claim = () => pool.query(
    `INSERT INTO idempotency_keys (user_id, key, request_hash, method, path) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT DO NOTHING RETURNING 1`, [userId, key, hash, req.method, path]);

  let claimed = (await claim()).rowCount === 1;
  if (!claimed) {
    const { rows } = await pool.query(
      'SELECT request_hash, status_code, response FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key]);
    const prior = rows[0];
    if (prior && prior.request_hash !== hash) {
      throw new AppError(ErrorCodes.IDEMPOTENCY_CONFLICT, 'نفس مفتاح التكرار استُخدم لطلب مختلف', 422);
    }
    if (prior && prior.status_code !== null) {
      res.setHeader('Idempotent-Replay', 'true');
      return res.status(prior.status_code).json(prior.response);
    }
    // First request crashed before answering: free the claim and take it
    const freed = await pool.query(
      `DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2 AND status_code IS NULL
       AND created_at < NOW() - ${STALE_CLAIM}`, [userId, key]);
    if (freed.rowCount) claimed = (await claim()).rowCount === 1;
    if (!claimed) throw new AppError(ErrorCodes.CONFLICT, 'الطلب الأول ما زال قيد التنفيذ', 409);
  }

  const send = res.json.bind(res);
  res.json = (body) => {
    const status = res.statusCode;
    const done = status < 400
      ? pool.query('UPDATE idempotency_keys SET status_code = $3, response = $4 WHERE user_id = $1 AND key = $2',
        [userId, key, status, JSON.stringify(body)])
      : pool.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key]);
    done.catch(() => {}).then(() => send(body));
    return res;
  };
  next();
}

module.exports = { idempotent };
