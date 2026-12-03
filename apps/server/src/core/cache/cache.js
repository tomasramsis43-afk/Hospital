/**
 * Tiny cache facade: Redis when REDIS_URL is configured, in-process Map otherwise.
 * Values are JSON; TTL is in seconds. Redis failures never break a request.
 */
const { logger } = require('../logger/logger');

let redis = null;
let redisReady = false;
const memory = new Map();

function redisUrl() {
  return process.env.REDIS_URL || null;
}

async function initCache() {
  const url = redisUrl();
  if (!url) return null;
  try {
    const Redis = require('ioredis');
    redis = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: (times) => Math.min(times * 500, 5000)
    });
    redis.on('error', (err) => logger.warn('Redis error', { message: err.message }));
    redis.on('ready', () => { redisReady = true; });
    redis.on('end', () => { redisReady = false; });
    await redis.connect();
    redisReady = true;
    logger.info('Redis cache connected');
    return redis;
  } catch (err) {
    logger.warn('Redis unavailable, using in-memory cache', { message: err.message });
    redis = null;
    return null;
  }
}

function getRedis() {
  return redis;
}

async function get(key) {
  if (redis && redisReady) {
    try {
      const raw = await redis.get(key);
      return raw === null ? null : JSON.parse(raw);
    } catch (e) { /* fall through to memory */ }
  }
  const hit = memory.get(key);
  if (!hit) return null;
  if (hit.expires < Date.now()) { memory.delete(key); return null; }
  return hit.value;
}

async function set(key, value, ttlSeconds = 60) {
  if (redis && redisReady) {
    try {
      await redis.set(key, JSON.stringify(value), 'EX', Math.max(1, ttlSeconds));
      return;
    } catch (e) { /* fall through */ }
  }
  memory.set(key, { value, expires: Date.now() + ttlSeconds * 1000 });
}

async function del(key) {
  if (redis && redisReady) {
    try { await redis.del(key); } catch (e) { /* ignore */ }
  }
  memory.delete(key);
}

async function delPrefix(prefix) {
  for (const k of [...memory.keys()]) if (k.startsWith(prefix)) memory.delete(k);
  if (redis && redisReady) {
    try {
      const stream = redis.scanStream({ match: `${prefix}*`, count: 100 });
      for await (const keys of stream) if (keys.length) await redis.del(...keys);
    } catch (e) { /* ignore */ }
  }
}

async function remember(key, ttlSeconds, producer) {
  const hit = await get(key);
  if (hit !== null) return hit;
  const value = await producer();
  await set(key, value, ttlSeconds);
  return value;
}

async function closeCache() {
  if (redis) {
    try { await redis.quit(); } catch (e) { /* ignore */ }
    redis = null;
    redisReady = false;
  }
}

module.exports = { initCache, getRedis, get, set, del, delPrefix, remember, closeCache };
