/** Management-owned service catalogue and discount policy.
 * Prices and discount rules are read from PostgreSQL; client-supplied amounts are never accepted.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { getPool, isDatabaseMock, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'دليل الخدمات يحتاج قاعدة بيانات', 503);
}
const branchOf = (user) => user?.branchId || 1;

async function listServices({ department, includeInactive = false } = {}, user) {
  requireDb();
  const params = [branchOf(user)];
  const where = ['(branch_id IS NULL OR branch_id = $1)'];
  if (!includeInactive) where.push('is_active = true');
  if (department) { params.push(department); where.push(`department = $${params.length}`); }
  const { rows } = await getPool().query(
    `SELECT id, code, name_ar AS "nameAr", name_en AS "nameEn", department, price,
            is_active AS "isActive"
     FROM service_catalog WHERE ${where.join(' AND ')} ORDER BY department, name_ar`, params);
  return rows;
}

async function createService(data, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO service_catalog (code, name_ar, name_en, department, price, created_by, updated_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$6,$7)
       RETURNING id, code, name_ar AS "nameAr", name_en AS "nameEn", department, price, is_active AS "isActive"`,
      [data.code, data.nameAr, data.nameEn || null, data.department, data.price, user.id, branchOf(user)]);
    await audit.record(client, { user, action: 'service.create', entity: 'service', entityId: rows[0].id,
      after: { code: rows[0].code, department: rows[0].department, price: rows[0].price } });
    return rows[0];
  });
}

async function updateService(id, data, user) {
  requireDb();
  return withTransaction(async (client) => {
    const current = await client.query(
      'SELECT * FROM service_catalog WHERE id=$1 AND (branch_id IS NULL OR branch_id=$2) FOR UPDATE', [id, branchOf(user)]);
    if (!current.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الخدمة غير موجودة', 404);
    const row = current.rows[0];
    const next = {
      nameAr: data.nameAr ?? row.name_ar,
      nameEn: data.nameEn ?? row.name_en,
      department: data.department ?? row.department,
      price: data.price ?? row.price,
      isActive: data.isActive ?? row.is_active
    };
    const { rows } = await client.query(
      `UPDATE service_catalog SET name_ar=$2, name_en=$3, department=$4, price=$5,
        is_active=$6, updated_by=$7, updated_at=NOW()
       WHERE id=$1 RETURNING id, code, name_ar AS "nameAr", name_en AS "nameEn",
         department, price, is_active AS "isActive"`,
      [id, next.nameAr, next.nameEn, next.department, next.price, next.isActive, user.id]);
    await audit.record(client, { user, action: 'service.update', entity: 'service', entityId: id,
      before: { price: row.price, isActive: row.is_active },
      after: { price: rows[0].price, isActive: rows[0].isActive } });
    return rows[0];
  });
}

async function listDiscountPolicies(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT id, code, name_ar AS "nameAr", name_en AS "nameEn",
       discount_type AS "discountType", discount_value AS "discountValue",
       max_discount_amount AS "maxDiscountAmount", starts_at AS "startsAt",
       ends_at AS "endsAt"
     FROM discount_policies
     WHERE is_active = true AND (starts_at IS NULL OR starts_at <= NOW())
       AND (ends_at IS NULL OR ends_at > NOW())
     ORDER BY name_ar`);
  return rows;
}

async function createDiscountPolicy(data, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO discount_policies
       (code, name_ar, name_en, discount_type, discount_value, max_discount_amount, starts_at, ends_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING id, code, name_ar AS "nameAr", discount_type AS "discountType",
         discount_value AS "discountValue", max_discount_amount AS "maxDiscountAmount"`,
      [data.code, data.nameAr, data.nameEn || null, data.discountType, data.discountValue,
        data.maxDiscountAmount || null, data.startsAt || null, data.endsAt || null, user.id]);
    await audit.record(client, { user, action: 'discount_policy.create', entity: 'discount_policy',
      entityId: rows[0].id, after: rows[0] });
    return rows[0];
  });
}

module.exports = { listServices, createService, updateService, listDiscountPolicies, createDiscountPolicy };
