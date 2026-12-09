/**
 * Idempotency-Key (required on every money operation).
 * - First request claims the key and runs; its response is stored with the key
 * - Same key + same request: the stored response is replayed, nothing runs twice
 * - Same key + different request: 422
 * - Same key while the first is still running: 409
 * - Failed requests (4xx/5xx) release the key so the client can fix and retry
 * - A claim whose outcome was never recorded (process crash, or the response
 *   could not be stored) is never taken over: the money may already have moved,
 *   so running it again could charge or pay twice. The client gets 409 and a
 *   person checks the record before retrying with a new key.
 */
const crypto = require('crypto');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { getPool } = require('../core/db/pool');
const { logger } = require('../core/logger/logger');

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const STALE_CLAIM_MINUTES = 2;

function idempotent(req, res, next) {
  const key = req.headers['idempotency-key'];
  if (!key || !KEY_PATTERN.test(key)) {
    return next(new AppError(ErrorCodes.VALIDATION_ERROR,
      'مطلوب Idempotency-Key (8 إلى 128 حرفاً أو رقماً)', 400, { fields: ['Idempotency-Key'] }));
  }
  run(req, res, next, key).catch(next);
}

/** Retry a small write a few times: losing the stored outcome is what makes a retry unsafe. */
async function persist(query, attempts = 3) {
  for (let i = 1; ; i++) {
    try { return await query(); } catch (err) {
      if (i >= attempts) throw err;
      await new Promise((r) => setTimeout(r, 50 * i));
    }
  }
}

async function run(req, res, next, key) {
  const pool = getPool();
  const userId = req.user.id;
  const path = req.baseUrl + req.path;
  const hash = crypto.createHash('sha256')
    .update(`${req.method} ${path}\n${JSON.stringify(req.body ?? {})}`).digest('hex');

  const { rowCount } = await pool.query(
    `INSERT INTO idempotency_keys (user_id, key, request_hash, method, path) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT DO NOTHING RETURNING 1`, [userId, key, hash, req.method, path]);

  if (rowCount !== 1) {
    const { rows } = await pool.query(
      `SELECT request_hash, status_code, response,
              created_at < NOW() - make_interval(mins => $3) AS stale
         FROM idempotency_keys WHERE user_id = $1 AND key = $2`, [userId, key, STALE_CLAIM_MINUTES]);
    const prior = rows[0];
    if (prior && prior.request_hash !== hash) {
      throw new AppError(ErrorCodes.IDEMPOTENCY_CONFLICT, 'نفس مفتاح التكرار استُخدم لطلب مختلف', 422);
    }
    if (prior && prior.status_code !== null) {
      res.setHeader('Idempotent-Replay', 'true');
      return res.status(prior.status_code).json(prior.response);
    }
    if (prior && prior.stale) {
      throw new AppError(ErrorCodes.CONFLICT,
        'نتيجة الطلب الأول غير معروفة: راجع السجل أولاً للتأكد أنه لم يُنفَّذ، ثم أعد المحاولة كعملية جديدة', 409,
        { unknownOutcome: true });
    }
    throw new AppError(ErrorCodes.CONFLICT, 'الطلب الأول ما زال قيد التنفيذ', 409);
  }

  let recorded = false;
  const record = (status, body) => {
    recorded = true;
    const write = status < 400
      ? () => pool.query('UPDATE idempotency_keys SET status_code = $3, response = $4 WHERE user_id = $1 AND key = $2',
        [userId, key, status, JSON.stringify(body ?? null)])
      : () => pool.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2', [userId, key]);
    return persist(write).catch((err) => {
      // The operation itself is committed; only the replay record is missing. The claim stays,
      // so a retry gets 409 "unknown outcome" instead of running twice.
      logger.error('Idempotency record not stored', { key, path, status, error: err.message, requestId: req.requestId });
    });
  };

  const send = res.json.bind(res);
  res.json = (body) => {
    record(res.statusCode, body).then(() => send(body));
    return res;
  };
  // Handlers that answer with send/end (files, empty bodies) still settle the key.
  res.on('finish', () => { if (!recorded) record(res.statusCode, null); });
  next();
}

module.exports = { idempotent };
