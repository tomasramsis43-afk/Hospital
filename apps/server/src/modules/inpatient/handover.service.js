/**
 * Nursing shift handover. The outgoing nurse leaves a note for each patient on the ward
 * (stable or needs watching) and a short ward summary; the incoming nurse acknowledges it.
 * Patient name, MRN and bed are copied at handover time so the record reads as it was handed over.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const requireDb = () => {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'تسليم الوردية يحتاج قاعدة بيانات', 503);
};

function rowToHandover(r) {
  return {
    id: Number(r.id), shift: r.shift, unit: r.unit, summary: r.summary, items: r.items || [],
    createdBy: r.created_by, createdByName: r.created_by_name || null, createdAt: r.created_at,
    acknowledgedBy: r.acknowledged_by, acknowledgedByName: r.acknowledged_by_name || null, acknowledgedAt: r.acknowledged_at
  };
}

const SELECT = `SELECT h.*, c.full_name AS created_by_name, a.full_name AS acknowledged_by_name
                  FROM shift_handovers h
                  LEFT JOIN users c ON c.id = h.created_by
                  LEFT JOIN users a ON a.id = h.acknowledged_by`;

async function createHandover({ shift, unit, summary, items = [] }, user) {
  requireDb();
  const notes = items.filter((i) => String(i.note || '').trim() || i.status === 'watch');
  if (!notes.length && !String(summary || '').trim()) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اكتب ملخص الوردية أو ملاحظة لمريض واحد على الأقل', 400, { fields: ['summary'] });
  }
  return withTransaction(async (client) => {
    const ids = notes.map((i) => Number(i.admissionId));
    const { rows } = ids.length ? await client.query(
      `SELECT a.id, a.patient_id, p.full_name, p.mrn, b.code AS bed
         FROM admissions a JOIN patients p ON p.id = a.patient_id LEFT JOIN beds b ON b.id = a.bed_id
        WHERE a.id = ANY($1::int[]) AND a.branch_id = $2 AND a.status = 'active'`, [ids, branchOf(user)]) : { rows: [] };
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length) throw new AppError(ErrorCodes.NOT_FOUND, 'إقامة نشطة غير موجودة', 404, { admissionIds: missing });
    const snapshot = notes.map((i) => {
      const a = byId.get(Number(i.admissionId));
      return { admissionId: Number(a.id), patientId: Number(a.patient_id), patientName: a.full_name, mrn: a.mrn, bed: a.bed || null,
        status: i.status === 'watch' ? 'watch' : 'stable', note: String(i.note || '').trim() };
    });
    const ins = await client.query(
      `INSERT INTO shift_handovers (shift, unit, summary, items, created_by, branch_id)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6) RETURNING id`,
      [shift, unit ? String(unit).trim() : null, summary ? String(summary).trim() : null, JSON.stringify(snapshot), userId(user), branchOf(user)]);
    await audit.record(client, { user, action: 'nursing.handover.create', entity: 'shift_handover', entityId: ins.rows[0].id,
      after: { shift, unit: unit || null, patients: snapshot.length, watch: snapshot.filter((s) => s.status === 'watch').length } });
    const { rows: out } = await client.query(`${SELECT} WHERE h.id = $1`, [ins.rows[0].id]);
    return rowToHandover(out[0]);
  }, user);
}

async function listHandovers({ limit } = {}, user) {
  requireDb();
  const max = Math.min(Math.max(Number(limit) || 10, 1), 50);
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(`${SELECT} WHERE h.branch_id = $1 ORDER BY h.created_at DESC LIMIT $2`, [branchOf(user), max]);
    return rows.map(rowToHandover);
  });
}

/** The receiving nurse confirms the handover. The nurse who wrote it cannot receive it. */
async function acknowledgeHandover(id, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM shift_handovers WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    const h = rows[0];
    if (!h) throw new AppError(ErrorCodes.NOT_FOUND, 'التسليم غير موجود', 404);
    if (h.acknowledged_at) throw new AppError(ErrorCodes.CONFLICT, 'تم استلام هذه الوردية من قبل', 409);
    if (h.created_by && h.created_by === userId(user)) throw new AppError(ErrorCodes.CONFLICT, 'يستلم الوردية ممرض آخر غير من سلّمها', 409);
    await client.query('UPDATE shift_handovers SET acknowledged_by = $1, acknowledged_at = NOW() WHERE id = $2', [userId(user), id]);
    await audit.record(client, { user, action: 'nursing.handover.acknowledge', entity: 'shift_handover', entityId: id });
    const { rows: out } = await client.query(`${SELECT} WHERE h.id = $1`, [id]);
    return rowToHandover(out[0]);
  }, user);
}

module.exports = { createHandover, listHandovers, acknowledgeHandover };
