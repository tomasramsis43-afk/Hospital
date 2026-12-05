/**
 * Surgery Service — Phase 7.
 * Room and surgeon overlaps are rejected by the database. Team fees come from settings, not from
 * the person scheduling. The three checklist stages gate start and completion.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
const cssd = require('../cssd/cssd.service');
const ledger = require('../ledger/ledger.service');

const CHECKLIST = {
  sign_in: ['identity', 'site', 'consent', 'anesthesia', 'allergies'],
  time_out: ['team', 'procedure', 'antibiotic', 'imaging'],
  sign_out: ['counts', 'specimens', 'equipment']
};
const STAGES = Object.keys(CHECKLIST);
const TEAM_ROLES = ['surgeon', 'assistant', 'anesthetist', 'nurse'];
const branchOf = (user) => user?.branchId || 1;

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'العمليات تحتاج قاعدة بيانات', 503);
}

const conflict = (message) => new AppError(ErrorCodes.CONFLICT, message, 409);
const notFound = (message) => new AppError(ErrorCodes.NOT_FOUND, message, 404);

const rowToSurgery = (r) => ({
  id: r.id, patientId: r.patient_id, patientName: r.patient_name, mrn: r.mrn, allergies: r.allergies || [],
  roomId: r.room_id, roomCode: r.room_code, surgeonId: r.surgeon_id, surgeonName: r.surgeon_name,
  procedureName: r.procedure_name, anesthesiaType: r.anesthesia_type,
  scheduledAt: r.scheduled_at, endsAt: r.ends_at, status: r.status,
  checklist: r.checklist || {}, cancelReason: r.cancel_reason
});

const SELECT = `SELECT s.*, p.full_name AS patient_name, p.mrn, p.allergies, r.code AS room_code, u.full_name AS surgeon_name
  FROM surgeries s
  JOIN patients p ON p.id = s.patient_id
  JOIN operating_rooms r ON r.id = s.room_id
  JOIN users u ON u.id = s.surgeon_id`;

async function listRooms(user) {
  requireDb();
  const branchId = user?.branchId || 1;
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      'SELECT id, code, status FROM operating_rooms WHERE branch_id = $1 ORDER BY code', [branchId]);
    return rows;
  });
}

async function listStaff(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT id, full_name AS "fullName", roles FROM users
      WHERE is_active AND branch_id = $1 AND roles && ARRAY['doctor', 'nurse', 'medical_director'] ORDER BY full_name`,
    [branchOf(user)]);
  return rows;
}

async function listSurgeries(user, { date } = {}) {
  requireDb();
  const { rows } = await getPool().query(
    `${SELECT} WHERE s.branch_id = $1
       AND (($2::date IS NULL AND s.status IN ('scheduled', 'in_progress'))
         OR (s.scheduled_at AT TIME ZONE 'Africa/Cairo')::date = $2::date)
     ORDER BY s.scheduled_at LIMIT 200`, [branchOf(user), date || null]);
  await audit.recordAccess(user, [...new Set(rows.map((r) => r.patient_id))], 'surgery.list');
  return rows.map(rowToSurgery);
}

async function getSurgery(surgeryId, user) {
  requireDb();
  const pool = getPool();
  const { rows } = await pool.query(`${SELECT} WHERE s.id = $1 AND s.branch_id = $2`, [surgeryId, branchOf(user)]);
  if (!rows[0]) throw notFound('العملية غير موجودة');
  const team = await pool.query(
    `SELECT t.user_id AS "userId", u.full_name AS "fullName", t.role, t.fee::text AS fee
       FROM surgery_team t JOIN users u ON u.id = t.user_id WHERE t.surgery_id = $1 ORDER BY t.role`, [surgeryId]);
  const trays = await pool.query(
    `SELECT t.id, t.code, t.name, c.expires_at AS "expiresAt"
       FROM surgery_trays st JOIN sterile_trays t ON t.id = st.tray_id
       JOIN sterilization_cycles c ON c.id = st.cycle_id WHERE st.surgery_id = $1 ORDER BY t.code`, [surgeryId]);
  await audit.recordAccess(user, [rows[0].patient_id], 'surgery.view');
  return { ...rowToSurgery(rows[0]), team: team.rows, trays: trays.rows };
}

async function schedule(data, user) {
  requireDb();
  const { patientId, roomId, surgeonId, procedureName, scheduledAt, durationMin, anesthesiaType, team } = data;
  const start = new Date(scheduledAt);
  const end = new Date(start.getTime() + durationMin * 60000);
  const members = [{ userId: surgeonId, role: 'surgeon' }, ...team];
  const ids = [...new Set(members.map((m) => m.userId))];
  if (ids.length !== members.length) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يمكن تكرار عضو في الفريق', 400, { fields: ['team'] });
  }

  let id;
  try {
    id = await withTransaction(async (client) => {
      const patient = await client.query(
        'SELECT 1 FROM patients WHERE id = $1 AND is_active AND branch_id = $2', [patientId, branchOf(user)]);
      if (!patient.rows[0]) throw notFound('المريض غير موجود');
      const room = await client.query(
        'SELECT status FROM operating_rooms WHERE id = $1 AND branch_id = $2', [roomId, branchOf(user)]);
      if (!room.rows[0]) throw notFound('غرفة العمليات غير موجودة');
      if (room.rows[0].status !== 'available') throw conflict('الغرفة تحت الصيانة');
      const staff = await client.query(
        'SELECT id, roles FROM users WHERE id = ANY($1::int[]) AND is_active AND branch_id = $2', [ids, branchOf(user)]);
      if (staff.rows.length !== ids.length) throw notFound('أحد أعضاء الفريق غير موجود');
      const surgeon = staff.rows.find((s) => s.id === surgeonId);
      if (!surgeon.roles.some((r) => r === 'doctor' || r === 'medical_director')) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الجراح يجب أن يكون طبيباً', 400, { fields: ['surgeonId'] });
      }

      const { rows } = await client.query(
        `INSERT INTO surgeries (patient_id, room_id, surgeon_id, procedure_name, anesthesia_type,
           scheduled_at, ends_at, created_by, branch_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [patientId, roomId, surgeonId, procedureName, anesthesiaType, start, end, user.id, branchOf(user)]);
      const fees = (await client.query("SELECT value FROM settings WHERE key = 'surgery_fees'")).rows[0]?.value || {};
      for (const member of members) {
        await client.query('INSERT INTO surgery_team (surgery_id, user_id, role, fee) VALUES ($1,$2,$3,$4)',
          [rows[0].id, member.userId, member.role, fees[member.role] || '0']);
      }
      await audit.record(client, {
        user, action: 'surgery.schedule', entity: 'surgery', entityId: rows[0].id,
        after: { patientId, roomId, surgeonId, procedureName, scheduledAt: start }
      });
      await outbox.enqueue(client, DomainEvents.SURGERY_SCHEDULED, { surgeryId: rows[0].id, patientId, scheduledAt: start });
      return rows[0].id;
    }, user);
  } catch (err) {
    if (err.constraint === 'surgery_room_overlap') throw conflict('الغرفة محجوزة في هذا الوقت');
    if (err.constraint === 'surgery_surgeon_overlap') throw conflict('الجراح لديه عملية في هذا الوقت');
    throw err;
  }
  outbox.notify();
  return getSurgery(id, user);
}

// Locks the surgery so checklist, tray and status changes cannot interleave
async function change(surgeryId, user, action, apply) {
  requireDb();
  try {
    await withTransaction(async (client) => {
      const { rows } = await client.query(
        'SELECT * FROM surgeries WHERE id = $1 AND branch_id = $2 FOR UPDATE', [surgeryId, branchOf(user)]);
      if (!rows[0]) throw notFound('العملية غير موجودة');
      const after = await apply(client, rows[0]);
      await audit.record(client, {
        user, action, entity: 'surgery', entityId: surgeryId, before: { status: rows[0].status }, after
      });
    }, user);
  } catch (err) {
    if (err.constraint === 'uq_room_in_progress') throw conflict('توجد عملية جارية في هذه الغرفة');
    throw err;
  }
  return getSurgery(surgeryId, user);
}

function signStage(surgeryId, { stage, items }, user) {
  return change(surgeryId, user, 'surgery.checklist', async (client, surgery) => {
    const expected = stage === 'sign_out' ? 'in_progress' : 'scheduled';
    if (surgery.status !== expected) throw conflict('حالة العملية لا تسمح بهذه المرحلة');
    if (surgery.checklist[stage]) throw conflict('تم توقيع هذه المرحلة');
    if (stage === 'time_out' && !surgery.checklist.sign_in) throw conflict('أكمل مرحلة ما قبل التخدير أولاً');
    const missing = CHECKLIST[stage].filter((item) => !items.includes(item));
    if (missing.length) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كل بنود المرحلة مطلوبة', 400, { fields: missing });
    }
    const entry = { [stage]: { by: user.id, at: new Date().toISOString() } };
    await client.query('UPDATE surgeries SET checklist = checklist || $2::jsonb WHERE id = $1',
      [surgeryId, JSON.stringify(entry)]);
    return { stage };
  });
}

function attachTray(surgeryId, trayId, user) {
  return change(surgeryId, user, 'surgery.tray', async (client, surgery) => {
    if (surgery.status !== 'scheduled') throw conflict('لا يمكن إضافة أطقم بعد بدء العملية');
    const cycle = await cssd.usableCycle(client, trayId, surgery, user);
    await client.query(
      `INSERT INTO surgery_trays (surgery_id, tray_id, cycle_id) VALUES ($1,$2,$3)
       ON CONFLICT (surgery_id, tray_id) DO UPDATE SET cycle_id = EXCLUDED.cycle_id`,
      [surgeryId, trayId, cycle.id]);
    return { trayId, cycleId: cycle.id };
  });
}

function start(surgeryId, user) {
  return change(surgeryId, user, 'surgery.start', async (client, surgery) => {
    if (surgery.status !== 'scheduled') throw conflict('العملية ليست مجدولة');
    if (!surgery.checklist.sign_in || !surgery.checklist.time_out) throw conflict('قائمة التحقق قبل الشق غير مكتملة');
    const trays = await client.query(
      'SELECT tray_id FROM surgery_trays WHERE surgery_id = $1 ORDER BY tray_id', [surgeryId]);
    for (const { tray_id: trayId } of trays.rows) await cssd.usableCycle(client, trayId, surgery, user);
    await client.query("UPDATE surgeries SET status = 'in_progress', started_at = NOW() WHERE id = $1", [surgeryId]);
    return { status: 'in_progress' };
  });
}

function complete(surgeryId, user) {
  return change(surgeryId, user, 'surgery.complete', async (client, surgery) => {
    if (surgery.status !== 'in_progress') throw conflict('العملية لم تبدأ');
    if (!surgery.checklist.sign_out) throw conflict('وقّع مرحلة ما قبل مغادرة الغرفة أولاً');
    await client.query("UPDATE surgeries SET status = 'completed', completed_at = NOW() WHERE id = $1", [surgeryId]);
    // Team fees become an expense owed to the staff. Only completed surgeries are posted, once
    // (the status check above stops a second completion).
    const { rows: [sum] } = await client.query(
      'SELECT COALESCE(SUM(fee), 0)::text AS total FROM surgery_team WHERE surgery_id = $1', [surgeryId]);
    const journal = await ledger.postBalancedJournal(client, {
      description: `أتعاب فريق عملية رقم ${surgeryId}`,
      lines: [
        { accountCode: '5500', debit: sum.total, memo: 'أتعاب فريق العمليات' },
        { accountCode: '2400', credit: sum.total, memo: 'مستحقات الفريق الطبي' }
      ],
      branchId: user.branchId, createdBy: user.id, referenceType: 'surgery', referenceId: surgeryId
    });
    return { status: 'completed', feesTotal: sum.total, journal: journal?.entryNumber || null };
  });
}

function cancel(surgeryId, reason, user) {
  return change(surgeryId, user, 'surgery.cancel', async (client, surgery) => {
    if (surgery.status !== 'scheduled') throw conflict('يمكن إلغاء العمليات المجدولة فقط');
    await client.query("UPDATE surgeries SET status = 'cancelled', cancel_reason = $2 WHERE id = $1", [surgeryId, reason]);
    return { status: 'cancelled', reason };
  });
}

async function getFees() {
  requireDb();
  const { rows } = await getPool().query("SELECT value FROM settings WHERE key = 'surgery_fees'");
  return rows[0]?.value || {};
}

async function setFees(fees, user) {
  requireDb();
  await withTransaction(async (client) => {
    const before = (await client.query("SELECT value FROM settings WHERE key = 'surgery_fees' FOR UPDATE")).rows[0]?.value;
    await client.query(
      `UPDATE settings SET value = $1, version = version + 1, updated_by = $2, updated_at = NOW()
        WHERE key = 'surgery_fees'`, [JSON.stringify(fees), user.id]);
    await audit.record(client, { user, action: 'settings.surgery_fees', entity: 'settings', entityId: 'surgery_fees', before, after: fees });
  }, user);
  return fees;
}

module.exports = {
  CHECKLIST, STAGES, TEAM_ROLES,
  listRooms, listStaff, listSurgeries, getSurgery, schedule, signStage, attachTray, start, complete, cancel, getFees, setFees
};
