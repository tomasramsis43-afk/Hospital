/**
 * A small engine for the administrative registers (work orders, complaints, visitors, licenses, kitchen,
 * fleet, ...). Each register is declared once in registers.js: its table, fields, permissions and the
 * actions that move a record between statuses. The engine validates every value against that
 * declaration, keeps each branch to its own rows, stamps the action times and writes the audit log.
 * Screens read the same declaration through schema() so labels and choices live in one place.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const { Money } = require('../../core/money/Money');
const audit = require('../../core/audit/audit');
const { hasPermission } = require('../../../../../packages/shared/roles');

const TZ = 'Africa/Cairo';
const branchOf = (user) => user?.branchId || 1;
const snake = (s) => s.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
const bad = (msg, field) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400, field ? { fields: [field] } : undefined);

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'العمليات الإدارية تحتاج قاعدة بيانات', 503);
}

/** The user may act when they hold any of the permissions (super_admin holds all). */
const allowed = (user, perms) => [].concat(perms).some((p) => hasPermission(user?.roles || [], p));
/** A register with perms.readAll shows a user without those permissions only the rows they created. */
function ownRowsOnly(reg, user) {
  return !!reg.perms.readAll && !allowed(user, reg.perms.readAll);
}

function guard(user, perms) {
  if (!allowed(user, perms)) throw new AppError(ErrorCodes.FORBIDDEN, 'ليس لديك صلاحية لهذا الإجراء', 403);
}

/** Fill in defaults so registers.js stays short. */
function prepare(reg) {
  for (const [key, f] of Object.entries(reg.fields)) {
    f.key = key;
    f.col = f.col || snake(key);
    if (f.create === undefined) f.create = true;
    if (f.edit === undefined) f.edit = f.create;
    if (f.list === undefined) f.list = f.type !== 'textarea';
  }
  reg.actions = reg.actions || {};
  for (const [name, a] of Object.entries(reg.actions)) {
    a.name = name;
    for (const [key, f] of Object.entries(a.fields || {})) {
      f.key = key;
      f.col = f.col || reg.fields[key]?.col || snake(key);
      f.type = f.type || reg.fields[key]?.type;
      f.values = f.values || reg.fields[key]?.values;
      f.label = f.label || reg.fields[key]?.label;
      f.max = f.max ?? reg.fields[key]?.max;
      f.min = f.min ?? reg.fields[key]?.min;
      f.ref = f.ref || reg.fields[key]?.ref;
    }
  }
  reg.perms.create = reg.perms.create || reg.perms.write;
  return reg;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
function validDate(s) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** One value checked and converted for SQL; undefined means "not given". */
function coerce(f, raw) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') {
    if (f.required) throw bad(`${f.label} مطلوب`, f.key);
    return f.type === 'bool' ? false : null;
  }
  switch (f.type) {
    case 'text': case 'textarea': {
      const s = String(raw).trim();
      if (!s) { if (f.required) throw bad(`${f.label} مطلوب`, f.key); return null; }
      const max = f.max || (f.type === 'textarea' ? 4000 : 200);
      if (s.length > max) throw bad(`${f.label}: الحد الأقصى ${max} حرفاً`, f.key);
      return s;
    }
    case 'int': case 'department': case 'employee': case 'asset': case 'ref': {
      const n = Number(raw);
      if (!Number.isInteger(n)) throw bad(`${f.label}: رقم صحيح مطلوب`, f.key);
      const min = f.min ?? (f.type === 'int' ? 0 : 1);
      if (n < min) throw bad(`${f.label}: أقل قيمة ${min}`, f.key);
      if (f.max != null && n > f.max) throw bad(`${f.label}: أكبر قيمة ${f.max}`, f.key);
      if (n > 2147483647) throw bad(`${f.label}: رقم كبير جداً`, f.key);
      return n;
    }
    case 'number': case 'money': {
      const n = Number(raw);
      if (!Number.isFinite(n)) throw bad(`${f.label}: رقم مطلوب`, f.key);
      if (n < (f.min ?? 0)) throw bad(`${f.label}: لا يقبل قيمة سالبة`, f.key);
      if (n >= 1e12) throw bad(`${f.label}: رقم كبير جداً`, f.key);
      if (f.type === 'money') return Money.normalize(String(raw));
      return String(Math.round(n * 100) / 100);
    }
    case 'date': {
      const s = String(raw).slice(0, 10);
      if (!validDate(s)) throw bad(`${f.label}: تاريخ غير صحيح`, f.key);
      return f.month ? s.slice(0, 8) + '01' : s;
    }
    case 'datetime': {
      const s = String(raw);
      if (LOCAL_DT_RE.test(s)) { if (!validDate(s.slice(0, 10))) throw bad(`${f.label}: وقت غير صحيح`, f.key); return s; }
      const d = new Date(s);
      if (Number.isNaN(d.getTime())) throw bad(`${f.label}: وقت غير صحيح`, f.key);
      return d.toISOString();
    }
    case 'bool':
      if (raw === true || raw === 'true' || raw === 1 || raw === '1') return true;
      if (raw === false || raw === 'false' || raw === 0 || raw === '0') return false;
      throw bad(`${f.label}: نعم أو لا`, f.key);
    case 'enum': {
      const s = String(raw);
      if (!f.values.some(([v]) => v === s)) throw bad(`${f.label}: قيمة غير مسموحة`, f.key);
      return s;
    }
    default:
      throw new Error(`unknown field type ${f.type}`);
  }
}

/** A datetime-local value is Cairo wall time. */
const placeholder = (f, i) => (f.type === 'datetime'
  ? `(CASE WHEN $${i}::text ~ '[0-9]T[0-9:]+$' THEN ($${i}::timestamp AT TIME ZONE '${TZ}') ELSE $${i}::timestamptz END)`
  : `$${i}`);

/** Linked records must belong to the same branch. */
async function checkLinks(client, fields, values, user, registers) {
  for (const f of fields) {
    const v = values[f.key];
    if (v == null) continue;
    let sql;
    if (f.type === 'department') sql = 'SELECT 1 FROM departments WHERE id = $1 AND branch_id = $2';
    else if (f.type === 'employee') sql = 'SELECT 1 FROM employees WHERE id = $1 AND branch_id = $2';
    else if (f.type === 'asset') sql = 'SELECT 1 FROM equipment_assets WHERE id = $1 AND branch_id = $2';
    else if (f.type === 'ref') sql = `SELECT 1 FROM ${registers[f.ref].table} WHERE id = $1 AND branch_id = $2`;
    else continue;
    const { rows } = await client.query(sql, [v, branchOf(user)]);
    if (!rows[0]) throw bad(`${f.label}: غير موجود`, f.key);
  }
}

function selectSql(reg, registers) {
  const cols = ['t.id', 't.created_at', '(SELECT full_name FROM users u WHERE u.id = t.created_by) AS created_by_name'];
  if (reg.number) cols.push('t.number');
  if (reg.status) cols.push(`t.${reg.status.col || 'status'} AS status`);
  const all = { ...reg.fields };
  for (const a of Object.values(reg.actions)) for (const f of Object.values(a.fields || {})) if (!all[f.key]) all[f.key] = f;
  for (const f of Object.values(all)) {
    if (f.virtual) continue;
    if (f.type === 'date') cols.push(`to_char(t.${f.col}, 'YYYY-MM-DD') AS "${f.key}"`);
    else cols.push(`t.${f.col} AS "${f.key}"`);
    if (f.type === 'department') cols.push(`(SELECT name_ar FROM departments d WHERE d.id = t.${f.col}) AS "${f.key}Name"`);
    if (f.type === 'employee') cols.push(`(SELECT full_name FROM employees e WHERE e.id = t.${f.col}) AS "${f.key}Name"`);
    if (f.type === 'asset') cols.push(`(SELECT code || ' — ' || name FROM equipment_assets a WHERE a.id = t.${f.col}) AS "${f.key}Name"`);
    if (f.type === 'ref') cols.push(`(SELECT ${registers[f.ref].label.replace(/\bt\./g, 'r.')} FROM ${registers[f.ref].table} r WHERE r.id = t.${f.col}) AS "${f.key}Name"`);
  }
  for (const s of reg.stamps || []) cols.push(`t.${s} AS "${s.replace(/_([a-z])/g, (_, c) => c.toUpperCase())}"`);
  for (const [k, expr] of Object.entries(reg.computed || {})) cols.push(`(${expr}) AS "${k}"`);
  return `SELECT ${cols.join(', ')} FROM ${reg.table} t`;
}

function shape(reg, row) {
  const out = {};
  const ints = new Set(['int', 'department', 'employee', 'asset', 'ref']);
  const all = { ...reg.fields };
  for (const a of Object.values(reg.actions)) for (const f of Object.values(a.fields || {})) if (!all[f.key]) all[f.key] = f;
  for (const [k, v] of Object.entries(row)) {
    const f = all[k];
    if (k === 'id') out.id = Number(v);
    else if (k === 'created_at') out.createdAt = v;
    else if (k === 'created_by_name') out.createdBy = v;
    else if (f && ints.has(f.type) && v != null) out[k] = Number(v);
    else if (f && f.type === 'number' && v != null) out[k] = Number(v);
    else if (!f && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && reg.numericComputed?.includes(k)) out[k] = Number(v);
    else out[k] = v;
  }
  return out;
}

async function nextNumber(client, reg) {
  const { rows } = await client.query(`SELECT nextval('${reg.number.seq}') AS n`);
  return reg.number.prefix + String(rows[0].n).padStart(6, '0');
}

function makeEngine(registers) {
  for (const reg of Object.values(registers)) prepare(reg);
  const regOf = (key) => {
    const reg = Object.prototype.hasOwnProperty.call(registers, key) ? registers[key] : null;
    if (!reg) throw new AppError(ErrorCodes.NOT_FOUND, 'السجل غير موجود', 404);
    return reg;
  };

  async function getRow(q, reg, id, user, lock = false) {
    const { rows } = await q.query(
      `${selectSql(reg, registers)} WHERE t.id = $1 AND t.branch_id = $2${lock ? ' FOR UPDATE OF t' : ''}`, [id, branchOf(user)]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'السجل غير موجود', 404);
    return shape(reg, rows[0]);
  }

  async function list(key, query, user) {
    requireDb();
    const reg = regOf(key);
    guard(user, reg.perms.read);
    const where = ['t.branch_id = $1'];
    const params = [branchOf(user)];
    const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
    if (reg.dateField && (query.from || query.to)) {
      const f = reg.fields[reg.dateField] || { col: snake(reg.dateField), type: 'datetime' };
      const expr = f.type === 'date' ? `t.${f.col}` : `(t.${f.col} AT TIME ZONE '${TZ}')::date`;
      if (query.from) { if (!validDate(String(query.from))) throw bad('تاريخ البداية غير صحيح'); add(`${expr} >= ?::date`, query.from); }
      if (query.to) { if (!validDate(String(query.to))) throw bad('تاريخ النهاية غير صحيح'); add(`${expr} <= ?::date`, query.to); }
    }
    if (reg.status && query.status) {
      const wanted = String(query.status).split(',').filter((s) => reg.status.values.some(([v]) => v === s));
      if (wanted.length) add(`t.${reg.status.col || 'status'} = ANY(?::text[])`, wanted);
    }
    for (const f of Object.values(reg.fields)) {
      if (['ref', 'department', 'employee', 'asset', 'enum'].includes(f.type) && query[f.key] != null && query[f.key] !== '') {
        add(`t.${f.col}::text = ?`, String(query[f.key]));
      }
    }
    if (query.q && String(query.q).trim()) {
      const texts = Object.values(reg.fields).filter((f) => f.type === 'text' || f.type === 'textarea').map((f) => `t.${f.col}`);
      if (reg.number) texts.push('t.number');
      if (texts.length) add(`concat_ws(' ', ${texts.join(', ')}) ILIKE ?`, `%${String(query.q).trim().slice(0, 100)}%`);
    }
    if (reg.listWhere) where.push(reg.listWhere);
    if (ownRowsOnly(reg, user)) add('t.created_by = ?', user.id);
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 300, 1), 1000);
    const { rows } = await getPool().query(
      `${selectSql(reg, registers)} WHERE ${where.join(' AND ')} ORDER BY ${reg.order || 't.id DESC'} LIMIT ${limit}`, params);
    return rows.map((r) => shape(reg, r));
  }

  async function get(key, id, user) {
    requireDb();
    const reg = regOf(key);
    guard(user, reg.perms.read);
    if (ownRowsOnly(reg, user)) {
      const { rows: [own] } = await getPool().query(
        `SELECT created_by FROM ${reg.table} WHERE id = $1 AND branch_id = $2`, [id, branchOf(user)]);
      if (!own || Number(own.created_by) !== Number(user.id)) throw new AppError(ErrorCodes.NOT_FOUND, 'السجل غير موجود', 404);
    }
    return getRow(getPool(), reg, id, user);
  }

  async function create(key, body, user) {
    requireDb();
    const reg = regOf(key);
    if (reg.readOnly) throw new AppError(ErrorCodes.FORBIDDEN, 'يُنشأ هذا السجل من شاشته فقط', 403);
    guard(user, reg.perms.create);
    const values = {};
    const fields = Object.values(reg.fields).filter((f) => f.create && !f.virtual);
    for (const f of fields) {
      let v = coerce(f, body?.[f.key]);
      if (v === undefined || v === null) {
        if (f.default !== undefined) v = typeof f.default === 'function' ? f.default() : f.default;
        else if (f.required) throw bad(`${f.label} مطلوب`, f.key);
      }
      if (v !== undefined) values[f.key] = v;
    }
    return withTransaction(async (client) => {
      await checkLinks(client, fields, values, user, registers);
      if (reg.beforeSave) await reg.beforeSave(client, values, null, user);
      const cols = ['branch_id', 'created_by'];
      const ph = ['$1', '$2'];
      const params = [branchOf(user), user?.id ?? null];
      if (reg.number) { params.push(await nextNumber(client, reg)); cols.push('number'); ph.push(`$${params.length}`); }
      for (const f of fields) {
        if (values[f.key] === undefined) continue;
        params.push(values[f.key]);
        cols.push(f.col);
        ph.push(placeholder(f, params.length));
      }
      for (const [col, v] of Object.entries(reg.insertSet || {})) { params.push(v); cols.push(col); ph.push(`$${params.length}`); }
      const { rows } = await client.query(
        `INSERT INTO ${reg.table} (${cols.join(', ')}) VALUES (${ph.join(', ')}) RETURNING id`, params);
      const id = rows[0].id;
      if (reg.afterCreate) await reg.afterCreate(client, id, values, user);
      await audit.record(client, { user, action: `${reg.audit || key}.create`, entity: reg.table, entityId: id, after: values });
      return getRow(client, reg, id, user);
    }, user);
  }

  async function update(key, id, body, user) {
    requireDb();
    const reg = regOf(key);
    if (reg.readOnly) throw new AppError(ErrorCodes.FORBIDDEN, 'لا يعدل هذا السجل مباشرة', 403);
    guard(user, reg.perms.write);
    const fields = Object.values(reg.fields).filter((f) => f.edit && !f.virtual && Object.prototype.hasOwnProperty.call(body || {}, f.key));
    if (!fields.length) throw bad('لا توجد بيانات للتعديل');
    const values = {};
    for (const f of fields) {
      const v = coerce(f, body[f.key]);
      if ((v === null) && f.required) throw bad(`${f.label} مطلوب`, f.key);
      values[f.key] = v;
    }
    return withTransaction(async (client) => {
      const before = await getRow(client, reg, id, user, true);
      if (reg.closedStatuses?.includes(before.status)) throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن تعديل سجل مغلق', 409);
      await checkLinks(client, fields, values, user, registers);
      if (reg.beforeSave) await reg.beforeSave(client, values, before, user);
      const sets = [];
      const params = [id, branchOf(user)];
      for (const f of fields) { params.push(values[f.key]); sets.push(`${f.col} = ${placeholder(f, params.length)}`); }
      await client.query(`UPDATE ${reg.table} SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 AND branch_id = $2`, params);
      await audit.record(client, { user, action: `${reg.audit || key}.update`, entity: reg.table, entityId: id,
        before: Object.fromEntries(fields.map((f) => [f.key, before[f.key]])), after: values });
      return getRow(client, reg, id, user);
    }, user);
  }

  async function remove(key, id, user) {
    requireDb();
    const reg = regOf(key);
    if (!reg.deletable) throw new AppError(ErrorCodes.FORBIDDEN, 'لا يحذف هذا السجل؛ استخدم الإلغاء', 403);
    guard(user, reg.perms.write);
    return withTransaction(async (client) => {
      const before = await getRow(client, reg, id, user, true);
      await client.query(`DELETE FROM ${reg.table} WHERE id = $1 AND branch_id = $2`, [id, branchOf(user)]);
      await audit.record(client, { user, action: `${reg.audit || key}.delete`, entity: reg.table, entityId: id, before });
      return { id };
    }, user);
  }

  /** Run a named action: check the current status, the action's fields, stamp its time and audit. */
  async function act(key, id, name, body, user) {
    requireDb();
    const reg = regOf(key);
    const a = Object.prototype.hasOwnProperty.call(reg.actions, name) ? reg.actions[name] : null;
    if (!a) throw new AppError(ErrorCodes.NOT_FOUND, 'الإجراء غير موجود', 404);
    guard(user, a.perm || reg.perms.write);
    const fields = Object.values(a.fields || {});
    const values = {};
    for (const f of fields) {
      let v = coerce(f, body?.[f.key]);
      if ((v === undefined || v === null) && f.default !== undefined) v = typeof f.default === 'function' ? f.default() : f.default;
      if ((v === undefined || v === null) && f.required) throw bad(`${f.label} مطلوب`, f.key);
      if (v !== undefined) values[f.key] = v;
    }
    return withTransaction(async (client) => {
      const before = await getRow(client, reg, id, user, true);
      if (a.from && !a.from.includes(before.status)) {
        throw new AppError(ErrorCodes.CONFLICT, `لا يمكن تنفيذ "${a.label}" والحالة الحالية ${labelOf(reg, before.status)}`, 409);
      }
      await checkLinks(client, fields, values, user, registers);
      if (a.check) await a.check(client, before, values, user);
      if (a.handler) {
        await a.handler(client, before, values, user);
      } else {
        const sets = [];
        const params = [id, branchOf(user)];
        if (a.to) { params.push(a.to); sets.push(`${reg.status.col || 'status'} = $${params.length}`); }
        for (const f of fields) {
          if (f.virtual || values[f.key] === undefined) continue;
          params.push(values[f.key]); sets.push(`${f.col} = ${placeholder(f, params.length)}`);
        }
        for (const [col, mode] of Object.entries(a.stamps || {})) sets.push(mode === 'keep' ? `${col} = COALESCE(${col}, NOW())` : `${col} = NOW()`);
        for (const [col, v] of Object.entries(a.set || {})) { params.push(v); sets.push(`${col} = $${params.length}`); }
        await client.query(`UPDATE ${reg.table} SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 AND branch_id = $2`, params);
        if (a.after) await a.after(client, before, values, user);
      }
      await audit.record(client, { user, action: `${reg.audit || key}.${name}`, entity: reg.table, entityId: id,
        before: { status: before.status }, after: { ...values, status: a.to || before.status } });
      return getRow(client, reg, id, user);
    }, user);
  }

  /** Choices for a select that links to this register. */
  async function options(key, user) {
    requireDb();
    const reg = regOf(key);
    guard(user, [].concat(reg.perms.read, reg.perms.create, reg.optionsPerms || []));
    const { rows } = await getPool().query(
      `SELECT t.id, ${reg.label} AS label FROM ${reg.table} t WHERE t.branch_id = $1${reg.optionsWhere ? ' AND ' + reg.optionsWhere : ''}
        ORDER BY 2 LIMIT 1000`, [branchOf(user)]);
    return rows.map((r) => ({ id: Number(r.id), label: r.label }));
  }

  /** What a screen needs to draw a register for this user. */
  function schema(key, user) {
    const reg = regOf(key);
    guard(user, [].concat(reg.perms.read, reg.perms.create));
    const pub = (f) => ({
      key: f.key, label: f.label, type: f.type, required: !!f.required, values: f.values, ref: f.ref, max: f.max, min: f.min,
      month: !!f.month, create: !!f.create && !f.virtual, edit: !!f.edit && !f.virtual, list: !!f.list, hint: f.hint
    });
    return {
      key, title: reg.title, number: !!reg.number, dateField: reg.dateField || null,
      status: reg.status ? { values: reg.status.values, open: reg.status.open || [] } : null,
      fields: Object.values(reg.fields).map(pub),
      columns: reg.columns || null,
      actions: Object.values(reg.actions).filter((a) => allowed(user, a.perm || reg.perms.write)).map((a) => ({
        name: a.name, label: a.label, from: a.from || null, tone: a.tone || null, fields: Object.values(a.fields || {}).map(pub)
      })),
      canCreate: !reg.readOnly && allowed(user, reg.perms.create),
      canEdit: !reg.readOnly && allowed(user, reg.perms.write) && Object.values(reg.fields).some((f) => f.edit),
      canDelete: !!reg.deletable && allowed(user, reg.perms.write)
    };
  }

  const labelOf = (reg, status) => reg.status?.values.find(([v]) => v === status)?.[1] || status;

  return { list, get, create, update, remove, act, options, schema, registers, regOf };
}

module.exports = { makeEngine, guard, allowed, branchOf, requireDb, coerce, validDate, TZ, bad };
