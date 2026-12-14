/**
 * Licensed modules: which departments the hospital has contracted for.
 *
 * The system owner (the vendor) turns modules on and off from /screens/owner/. The owner is not a user
 * of the hospital: the account lives only in the server's environment (OWNER_USERNAME, OWNER_PASSWORD),
 * so nobody inside the hospital, a super_admin included, can see it, sign in as it, or change it.
 *
 * A disabled module disappears from the hospital's menus and its API answers 403 MODULE_DISABLED.
 * Shared APIs that other departments also need (patients, visits, invoices, orders, HR doctor list)
 * are not part of any module. With no row stored a module is enabled, so existing installations keep
 * everything until the owner changes it.
 */
const crypto = require('crypto');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { getPool, isDatabaseMock } = require('../../core/db/pool');
const { hashPassword, verifyPassword } = require('../../core/auth/password');
const { signToken, verifyToken } = require('../../core/auth/token');
const { logger } = require('../../core/logger/logger');

/** [code, Arabic, English, screens, API prefixes, API paths left open] */
const MODULES = [
  ['clinics', 'العيادات الخارجية', 'Outpatient clinics', ['doctor', 'clinic-schedules'], [], []],
  ['lab', 'المعمل', 'Laboratory', ['lab', 'lab-verify'], ['/lab'], []],
  ['radiology', 'الأشعة', 'Radiology', ['radiology'], ['/radiology'], []],
  ['pharmacy', 'الصيدلية', 'Pharmacy', ['pharmacy'], ['/pharmacy'], []],
  ['blood-bank', 'بنك الدم', 'Blood bank', ['blood-bank'], ['/blood'], []],
  ['er', 'الطوارئ', 'Emergency', ['er'], ['/er'], []],
  ['inpatient', 'الأقسام الداخلية', 'Inpatient', ['ward'], ['/admissions', '/beds', '/handovers'], []],
  ['or', 'العمليات والتعقيم', 'Operating rooms & CSSD', ['or'], ['/or', '/surgeries', '/cssd'], []],
  ['accounting', 'الحسابات العامة', 'General accounting', ['accounting'], ['/accounting'], []],
  ['doctor-statement', 'كشف حساب الأطباء', 'Doctor statements', ['doctor-statement'], ['/doctor-statement'], []],
  ['contracts', 'العقود والتأمين', 'Contracts & insurance', ['contracts'], ['/contracts'], []],
  ['inventory', 'المخازن', 'Inventory', ['inventory'], ['/inventory'], []],
  ['suppliers', 'الموردون والمشتريات', 'Suppliers & procurement', ['suppliers', 'supplier-reports'],
    ['/suppliers', '/procurement', '/supplier-invoices', '/supplier-payables', '/supplier-payments', '/supplier-reports'], []],
  ['hr', 'الموارد البشرية والرواتب', 'HR & payroll', ['hr'], ['/hr'], ['/hr/doctors']],
  ['quality', 'الجودة', 'Quality', ['quality'], ['/quality'], []],
  ['equipment', 'الأجهزة الطبية', 'Medical equipment', ['equipment'], ['/equipment'], []],
  ['admin-affairs', 'الشؤون الإدارية', 'Administrative affairs',
    ['admin-daily', 'admin-kpis', 'maintenance', 'complaints', 'security', 'compliance', 'hotel-services', 'fleet', 'fixed-assets', 'admin-purchasing', 'transactions'],
    ['/admin-ops'], []],
  ['analytics', 'لوحات القيادة والتقارير', 'Dashboards & reports', ['dashboard', 'management', 'reports'], [], []]
].map(([code, nameAr, nameEn, screens, api, open]) => ({ code, nameAr, nameEn, screens, api, open }));

const CODES = new Set(MODULES.map((m) => m.code));
const CACHE_MS = 15000;
let cache = { at: 0, disabled: new Set() };

async function loadDisabled() {
  if (isDatabaseMock()) return new Set();
  if (Date.now() - cache.at < CACHE_MS) return cache.disabled;
  const { rows } = await getPool().query('SELECT code FROM hospital_modules WHERE enabled = false');
  cache = { at: Date.now(), disabled: new Set(rows.map((r) => r.code)) };
  return cache.disabled;
}

const under = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

/**
 * The path as Express routes it: routing ignores letter case and an encoded letter reaches the same
 * route, so /api/ER/tickets and /api/%65r/tickets are the ER API too.
 */
function routePath(path) {
  let p = String(path || '');
  try { p = decodeURIComponent(p); } catch { /* keep it as sent */ }
  return p.toLowerCase().replace(/\/{2,}/g, '/');
}

/** The module whose API owns this path (relative to /api), if any. */
function moduleForPath(path) {
  const p = routePath(path);
  return MODULES.find((m) => m.api.some((x) => under(p, x)) && !m.open.some((x) => under(p, x))) || null;
}

/** Express middleware for /api and /api/v1: a disabled module's API is refused. */
async function moduleGate(req, res, next) {
  try {
    // /api/v1/... reaches this router through the /api mount too, as /v1/...
    const mod = moduleForPath(req.path.replace(/^\/v1(?=\/)/, ''));
    if (!mod) return next();
    const disabled = await loadDisabled();
    if (!disabled.has(mod.code)) return next();
    return next(new AppError(ErrorCodes.MODULE_DISABLED, 'هذا القسم غير مفعّل في تعاقد المستشفى', 403, { module: mod.code }));
  } catch (err) {
    return next(err);
  }
}

/** For the hospital's own screens: which screens to hide. */
async function hospitalView() {
  const disabled = await loadDisabled();
  return {
    disabledModules: [...disabled],
    disabledScreens: MODULES.filter((m) => disabled.has(m.code)).flatMap((m) => m.screens)
  };
}

/** For the owner: every module and whether it is on. */
async function ownerList() {
  const disabled = await loadDisabled();
  const { rows } = isDatabaseMock() ? { rows: [] }
    : await getPool().query('SELECT code, updated_at, updated_by FROM hospital_modules');
  const byCode = new Map(rows.map((r) => [r.code, r]));
  return MODULES.map(({ code, nameAr, nameEn, screens }) => ({
    code, nameAr, nameEn, screens, enabled: !disabled.has(code),
    updatedAt: byCode.get(code)?.updated_at || null
  }));
}

/** Save the owner's choice for every module at once. */
async function ownerSave(enabled, owner) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'التحكم في الأقسام يحتاج قاعدة بيانات', 503);
  const unknown = Object.keys(enabled).filter((c) => !CODES.has(c));
  if (unknown.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'قسم غير معروف', 400, { fields: unknown });
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [code, on] of Object.entries(enabled)) {
      await client.query(
        `INSERT INTO hospital_modules (code, enabled, updated_at, updated_by) VALUES ($1, $2, NOW(), $3)
         ON CONFLICT (code) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW(), updated_by = EXCLUDED.updated_by
         WHERE hospital_modules.enabled IS DISTINCT FROM EXCLUDED.enabled`,
        [code, Boolean(on), owner.username]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  cache = { at: 0, disabled: new Set() };
  logger.info('Licensed modules changed by owner', { owner: owner.username, disabled: Object.keys(enabled).filter((c) => !enabled[c]) });
  return ownerList();
}

// ---------- Owner sign-in (environment only, not a hospital user) ----------

const OWNER_TOKEN_TTL = '2h';
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
let ownerHash = null;
let fails = { n: 0, until: 0 };

const ownerConfigured = () => Boolean(process.env.OWNER_PASSWORD && process.env.OWNER_PASSWORD.length >= 12);
const ownerUsername = () => String(process.env.OWNER_USERNAME || 'owner').trim().toLowerCase();

async function ownerLogin(username, password) {
  if (!ownerConfigured()) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'حساب المالك غير مُعدّ على هذا الخادم', 403);
  }
  if (Date.now() < fails.until) {
    throw new AppError(ErrorCodes.TOO_MANY_ATTEMPTS, 'محاولات كثيرة خاطئة. حاول بعد 15 دقيقة', 429);
  }
  ownerHash = ownerHash || await hashPassword(process.env.OWNER_PASSWORD);
  const nameOk = crypto.timingSafeEqual(
    crypto.createHash('sha256').update(String(username || '').trim().toLowerCase()).digest(),
    crypto.createHash('sha256').update(ownerUsername()).digest());
  const passOk = await verifyPassword(String(password || ''), ownerHash);
  if (!nameOk || !passOk) {
    fails.n += 1;
    if (fails.n >= MAX_FAILS) fails = { n: 0, until: Date.now() + LOCK_MS };
    logger.warn('Owner sign-in failed');
    throw new AppError(ErrorCodes.UNAUTHORIZED, 'بيانات الدخول غير صحيحة', 401);
  }
  fails = { n: 0, until: 0 };
  logger.info('Owner signed in');
  return { token: signToken({ type: 'owner', sub: 0, username: ownerUsername() }, OWNER_TOKEN_TTL), username: ownerUsername() };
}

/** Middleware: only an owner token passes; hospital tokens (type access) are refused. */
function authenticateOwner(req, res, next) {
  const m = /^Bearer (.+)$/i.exec(req.headers.authorization || '');
  try {
    const p = m && verifyToken(m[1]);
    if (!p || p.type !== 'owner' || !ownerConfigured() || p.username !== ownerUsername()) throw new Error('not owner');
    req.owner = { username: p.username };
    return next();
  } catch (e) {
    return next(new AppError(ErrorCodes.UNAUTHORIZED, 'دخول المالك مطلوب', 401));
  }
}

module.exports = {
  MODULES, moduleForPath, moduleGate, hospitalView, ownerList, ownerSave, ownerLogin, authenticateOwner,
  _resetForTests: () => { cache = { at: 0, disabled: new Set() }; fails = { n: 0, until: 0 }; ownerHash = null; }
};
