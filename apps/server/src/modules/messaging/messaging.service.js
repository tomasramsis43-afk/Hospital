/**
 * Messages to patients by SMS or WhatsApp.
 *
 * Domain events (appointment booked / rescheduled / cancelled / checked in, lab result ready) queue
 * rows in patient_messages; the dispatcher sends due rows through the configured provider
 * (core/messaging/providers) and retries a failure a few times. Nothing is queued while both
 * channels are off in the 'features' setting, which is how a hospital without a gateway runs.
 * Critical lab results are never texted: those need a phone call from the doctor.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { getPool, isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const { DomainEvents } = require('../../core/events/EventBus');
const { logger } = require('../../core/logger/logger');
const audit = require('../../core/audit/audit');
const { provider } = require('../../core/messaging/providers');

const MAX_ATTEMPTS = 3;
const RETRY_MINUTES = 5;
const BATCH = 20;

const requireDb = () => {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'هذه الخدمة تحتاج قاعدة بيانات', 503);
};
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);

/** Egyptian mobiles in international form (+201xxxxxxxxx); other numbers only when already international. */
function normalizePhone(raw) {
  const s = String(raw || '').replace(/[\s\-()]/g, '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  if (/^01[0125]\d{8}$/.test(s)) return `+2${s}`;
  if (/^(?:\+|00)?201[0125]\d{8}$/.test(s)) return `+${s.replace(/^\+|^00/, '')}`;
  if (/^(?:\+|00)[1-9]\d{7,14}$/.test(s)) return `+${s.replace(/^\+|^00/, '')}`;
  return null;
}

async function readSettings(q) {
  const { rows } = await q.query("SELECT key, value FROM settings WHERE key IN ('features', 'messaging', 'hospital_profile')");
  const by = Object.fromEntries(rows.map((r) => [r.key, r.value || {}]));
  const features = by.features || {};
  const m = { appointmentConfirmation: true, reminderHoursBefore: 24, labReady: true, ...(by.messaging || {}) };
  // WhatsApp first when both are on: it is what Egyptian patients read, and it costs less per message.
  const channel = features.whatsapp ? 'whatsapp' : features.sms ? 'sms' : null;
  return { channel, ...m, hospital: by.hospital_profile?.nameAr || 'المستشفى' };
}

const when = (at) => new Date(at).toLocaleString('ar-EG-u-nu-latn', {
  timeZone: 'Africa/Cairo', weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit'
});

const TEMPLATES = {
  appointment_booked: (a, s) => `${s.hospital}: تم حجز موعدك في ${a.specialty}${a.doctor ? ` مع ${a.doctor}` : ''} يوم ${when(a.at)}. برجاء الحضور قبل الموعد بربع ساعة.`,
  appointment_rescheduled: (a, s) => `${s.hospital}: تم تغيير موعدك في ${a.specialty} إلى ${when(a.at)}.`,
  appointment_cancelled: (a, s) => `${s.hospital}: تم إلغاء موعدك في ${a.specialty} يوم ${when(a.at)}. للحجز من جديد اتصل بنا.`,
  appointment_reminder: (a, s) => `${s.hospital}: تذكير بموعدك في ${a.specialty}${a.doctor ? ` مع ${a.doctor}` : ''} ${when(a.at)}.`,
  lab_ready: (_a, s) => `${s.hospital}: نتيجة تحاليلك جاهزة. يمكنك استلامها من المعمل أو مراجعتها مع طبيبك.`
};

/**
 * Queue one message. Kinds that must go once per thing (confirmation, reminder, lab ready) are
 * skipped when one is already queued or sent for the same entity, so a redelivered event is harmless.
 */
async function queue(client, { patientId, kind, body, entity = null, entityId = null, sendAfter = null, channel, branchId, user = null, once = true }) {
  const p = (await client.query('SELECT phone, branch_id FROM patients WHERE id = $1', [patientId])).rows[0];
  const to = normalizePhone(p?.phone);
  if (!to) return null;
  const { rows } = await client.query(
    `INSERT INTO patient_messages (patient_id, channel, to_phone, kind, body, entity, entity_id, send_after, branch_id, created_by)
     SELECT $1::int, $2::text, $3::text, $4::text, $5::text, $6::text, $7::bigint, COALESCE($8::timestamptz, NOW()), $9::int, $10::int
      WHERE NOT $11::boolean OR NOT EXISTS (
        SELECT 1 FROM patient_messages WHERE kind = $4::text AND entity = $6::text AND entity_id = $7::bigint AND status IN ('queued', 'sent'))
     RETURNING id`,
    [patientId, channel, to, kind, body.slice(0, 1000), entity, entityId, sendAfter, branchId || p.branch_id, userId(user), once && entity != null]);
  return rows[0]?.id || null;
}

async function appointment(client, id) {
  const { rows } = await client.query(
    `SELECT a.id, a.patient_id, a.specialty, a.scheduled_at, a.status, a.branch_id, COALESCE(u.full_name, e.full_name) AS doctor
       FROM appointments a LEFT JOIN users u ON u.id = a.doctor_id LEFT JOIN employees e ON e.id = a.doctor_employee_id
      WHERE a.id = $1`, [id]);
  const a = rows[0];
  return a && { id: a.id, patientId: a.patient_id, specialty: a.specialty, at: a.scheduled_at, status: a.status, branchId: a.branch_id, doctor: a.doctor };
}

const cancelQueued = (client, entity, entityId, kinds) => client.query(
  `UPDATE patient_messages SET status = 'cancelled' WHERE status = 'queued' AND entity = $1 AND entity_id = $2 AND kind = ANY($3::text[])`,
  [entity, entityId, kinds]);

async function queueReminder(client, a, s) {
  const hours = Number(s.reminderHoursBefore);
  if (!(hours > 0)) return;
  const at = new Date(new Date(a.at).getTime() - hours * 3600000);
  if (at.getTime() <= Date.now()) return; // booked inside the window: the confirmation is the reminder
  await queue(client, { patientId: a.patientId, kind: 'appointment_reminder', body: TEMPLATES.appointment_reminder(a, s),
    entity: 'appointment', entityId: a.id, sendAfter: at.toISOString(), channel: s.channel, branchId: a.branchId });
}

/** React to one domain event. Returns quietly when messaging is off or the event is not about a patient. */
async function handleEvent(name, payload) {
  if (isDatabaseMock()) return;
  await withTransaction(async (client) => {
    const s = await readSettings(client);
    const apptId = payload?.appointmentId;
    if (name === DomainEvents.APPOINTMENT_CHECKED_IN && apptId) {
      await cancelQueued(client, 'appointment', apptId, ['appointment_reminder']);
      return;
    }
    if (!s.channel) return;
    if (name === DomainEvents.APPOINTMENT_BOOKED && apptId) {
      const a = await appointment(client, apptId);
      if (!a || a.status !== 'booked') return;
      if (s.appointmentConfirmation) {
        await queue(client, { patientId: a.patientId, kind: 'appointment_booked', body: TEMPLATES.appointment_booked(a, s),
          entity: 'appointment', entityId: a.id, channel: s.channel, branchId: a.branchId });
      }
      await queueReminder(client, a, s);
    } else if (name === DomainEvents.APPOINTMENT_RESCHEDULED && apptId) {
      const a = await appointment(client, apptId);
      if (!a || a.status !== 'booked') return;
      await cancelQueued(client, 'appointment', a.id, ['appointment_reminder', 'appointment_booked']);
      await queue(client, { patientId: a.patientId, kind: 'appointment_rescheduled', body: TEMPLATES.appointment_rescheduled(a, s),
        entity: 'appointment', entityId: a.id, channel: s.channel, branchId: a.branchId, once: false });
      await queueReminder(client, a, s);
    } else if (name === DomainEvents.APPOINTMENT_CANCELLED && apptId) {
      const a = await appointment(client, apptId);
      if (!a) return;
      await cancelQueued(client, 'appointment', a.id, ['appointment_reminder', 'appointment_booked', 'appointment_rescheduled']);
      // A no-show uses the same event; the patient is told only about a real cancellation of a future visit.
      if (a.status === 'cancelled' && new Date(a.at).getTime() > Date.now()) {
        await queue(client, { patientId: a.patientId, kind: 'appointment_cancelled', body: TEMPLATES.appointment_cancelled(a, s),
          entity: 'appointment', entityId: a.id, channel: s.channel, branchId: a.branchId });
      }
    } else if (name === DomainEvents.LAB_RESULT_READY && payload?.orderId && payload?.patientId && !payload.hasCritical && s.labReady) {
      await queue(client, { patientId: payload.patientId, kind: 'lab_ready', body: TEMPLATES.lab_ready(null, s),
        entity: 'lab_order', entityId: payload.orderId, channel: s.channel });
    }
  });
}

const EVENTS = [DomainEvents.APPOINTMENT_BOOKED, DomainEvents.APPOINTMENT_RESCHEDULED, DomainEvents.APPOINTMENT_CANCELLED,
  DomainEvents.APPOINTMENT_CHECKED_IN, DomainEvents.LAB_RESULT_READY];

function listen(eventBus) {
  for (const name of EVENTS) {
    eventBus.subscribe(name, (event) => {
      handleEvent(name, event.payload).then(() => dispatchSoon())
        .catch((err) => logger.error('Patient message not queued', { event: name, error: err.message }));
    });
  }
}

/** Send every due message once. Safe to run from several processes (rows are locked while sending). */
async function dispatch() {
  if (isDatabaseMock()) return { sent: 0, failed: 0 };
  const p = provider();
  let sent = 0;
  let failed = 0;
  for (;;) {
    const done = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `SELECT * FROM patient_messages WHERE status = 'queued' AND send_after <= NOW()
          ORDER BY send_after, id LIMIT $1 FOR UPDATE SKIP LOCKED`, [BATCH]);
      for (const m of rows) {
        try {
          const { ref } = await p.send({ channel: m.channel, to: m.to_phone, body: m.body, reference: String(m.id) });
          await client.query(
            `UPDATE patient_messages SET status = 'sent', sent_at = NOW(), attempts = attempts + 1, provider = $2, provider_ref = $3, last_error = NULL WHERE id = $1`,
            [m.id, p.name, ref]);
          sent += 1;
        } catch (err) {
          const attempts = m.attempts + 1;
          await client.query(
            `UPDATE patient_messages SET attempts = $2, provider = $3, last_error = $4,
                    status = CASE WHEN $2::int >= $5::int THEN 'failed' ELSE 'queued' END,
                    send_after = NOW() + make_interval(mins => $6::int * $2::int) WHERE id = $1`,
            [m.id, attempts, p.name, String(err.message).slice(0, 500), MAX_ATTEMPTS, RETRY_MINUTES]);
          failed += 1;
        }
      }
      return rows.length < BATCH;
    });
    if (done) break;
  }
  return { sent, failed };
}

let timer = null;
let soon = null;
function dispatchSoon() {
  if (soon) return;
  soon = setTimeout(() => { soon = null; dispatch().catch((e) => logger.error('Patient message dispatch failed', { error: e.message })); }, 500);
  soon.unref?.();
}
function start() {
  if (timer || isDatabaseMock()) return;
  timer = setInterval(() => dispatch().catch((e) => logger.error('Patient message dispatch failed', { error: e.message })), 60 * 1000);
  timer.unref();
  dispatchSoon();
}

// ------------------------------------------------------------------ staff API

const rowToMessage = (r) => ({
  id: Number(r.id), patientId: r.patient_id, patientName: r.patient_name, mrn: r.mrn, channel: r.channel, to: r.to_phone, kind: r.kind,
  body: r.body, status: r.status, sendAfter: r.send_after, attempts: r.attempts, provider: r.provider, lastError: r.last_error,
  sentAt: r.sent_at, createdAt: r.created_at, createdByName: r.created_by_name
});
const SELECT = `SELECT m.*, p.full_name AS patient_name, p.mrn, u.full_name AS created_by_name
                  FROM patient_messages m LEFT JOIN patients p ON p.id = m.patient_id LEFT JOIN users u ON u.id = m.created_by`;

async function status() {
  requireDb();
  const s = await readSettings(getPool());
  const p = provider();
  const { rows } = await getPool().query(
    `SELECT COUNT(*) FILTER (WHERE status = 'queued')::int AS queued,
            COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
            COUNT(*) FILTER (WHERE status = 'sent' AND sent_at > NOW() - INTERVAL '1 day')::int AS sent_today
       FROM patient_messages`);
  return { channel: s.channel, provider: p.name, live: p.live, reminderHoursBefore: Number(s.reminderHoursBefore) || 0,
    appointmentConfirmation: !!s.appointmentConfirmation, labReady: !!s.labReady, ...rows[0], sentToday: rows[0].sent_today };
}

async function list({ status: st, patientId, limit = 100 }, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    // Each branch sees only its own patients' messages; super_admin sees every branch.
    const params = [(user?.roles || []).includes('super_admin'), Number(user?.branchId) || 1];
    const where = ['($1::boolean OR m.branch_id = $2)'];
    if (st) { params.push(st); where.push(`m.status = $${params.length}`); }
    if (patientId) { params.push(patientId); where.push(`m.patient_id = $${params.length}`); }
    params.push(Math.min(Number(limit) || 100, 500));
    const { rows } = await client.query(
      `${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY m.created_at DESC, m.id DESC LIMIT $${params.length}`, params);
    return rows.map(rowToMessage);
  });
}

/** A message a staff member writes to one patient (results to collect, a changed clinic day...). */
async function sendManual({ patientId, body }, user) {
  requireDb();
  const id = await withTransaction(async (client) => {
    const s = await readSettings(client);
    if (!s.channel) throw new AppError(ErrorCodes.CONFLICT, 'الرسائل متوقفة: فعّل الرسائل النصية أو واتساب من الإعدادات', 409);
    const p = (await client.query('SELECT id, phone, branch_id FROM patients WHERE id = $1 AND branch_id = $2', [patientId, user?.branchId || 1])).rows[0];
    if (!p) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    if (!normalizePhone(p.phone)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يوجد رقم موبايل صحيح للمريض', 400, { fields: ['phone'] });
    const created = await queue(client, { patientId, kind: 'manual', body: `${s.hospital}: ${body}`, channel: s.channel, branchId: p.branch_id, user, once: false });
    await audit.record(client, { user, action: 'messaging.manual', entity: 'patient_message', entityId: created, after: { patientId, length: body.length } });
    return created;
  }, user);
  dispatchSoon();
  const { rows } = await getPool().query(`${SELECT} WHERE m.id = $1`, [id]);
  return rowToMessage(rows[0]);
}

async function setState(id, action, user) {
  requireDb();
  const row = await withTransaction(async (client) => {
    const { rows } = await client.query(
      'SELECT * FROM patient_messages WHERE id = $1 AND ($2::boolean OR branch_id = $3) FOR UPDATE',
      [id, (user?.roles || []).includes('super_admin'), Number(user?.branchId) || 1]);
    const m = rows[0];
    if (!m) throw new AppError(ErrorCodes.NOT_FOUND, 'الرسالة غير موجودة', 404);
    if (action === 'retry' && m.status !== 'failed') throw new AppError(ErrorCodes.CONFLICT, 'إعادة الإرسال للرسائل التي فشلت فقط', 409);
    if (action === 'cancel' && m.status !== 'queued') throw new AppError(ErrorCodes.CONFLICT, 'يمكن إلغاء الرسائل المنتظرة فقط', 409);
    const upd = action === 'retry'
      ? await client.query("UPDATE patient_messages SET status = 'queued', attempts = 0, send_after = NOW(), last_error = NULL WHERE id = $1 RETURNING *", [id])
      : await client.query("UPDATE patient_messages SET status = 'cancelled' WHERE id = $1 RETURNING *", [id]);
    await audit.record(client, { user, action: `messaging.${action}`, entity: 'patient_message', entityId: id, before: { status: m.status }, after: { status: upd.rows[0].status } });
    return upd.rows[0];
  }, user);
  if (action === 'retry') dispatchSoon();
  return rowToMessage(row);
}

module.exports = { normalizePhone, handleEvent, listen, dispatch, start, status, list, sendManual, setState, TEMPLATES };
