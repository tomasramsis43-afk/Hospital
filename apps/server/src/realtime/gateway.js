/**
 * Realtime gateway (Socket.IO).
 *
 * Every screen joins only the rooms it needs. Events come from the outbox relay
 * *after* the transaction commits, so a screen never sees an event for data it
 * cannot read yet. Clients treat events as "something changed" notifications and
 * refetch from the API, which stays the source of truth (plan §8).
 */
const { eventBus } = require('../core/events/EventBus');
const { verifyToken } = require('../core/auth/token');
const { logger } = require('../core/logger/logger');
const { getPool, isDatabaseMock } = require('../core/db/pool');
const { allowGatewayRequest } = require('../middleware/gatewayGuard');
const sessions = require('../modules/auth/sessions.service');

let io = null;
let stopListening = null;
const redisClients = [];

const DEPARTMENT_ROOM_ROLES = Object.freeze({
  clinic: Object.freeze(['doctor', 'nurse', 'reception', 'reception_supervisor']),
  'queue-display': Object.freeze(['doctor', 'nurse', 'reception', 'reception_supervisor']),
  ward: Object.freeze(['nurse', 'doctor']),
  er: Object.freeze(['doctor', 'nurse', 'reception', 'cashier', 'er']),
  lab: Object.freeze(['lab_tech', 'doctor', 'nurse']),
  radiology: Object.freeze(['radiology_tech', 'doctor', 'nurse'])
});

function canJoinDepartmentRoom(room, roles) {
  const allowedRoles = DEPARTMENT_ROOM_ROLES[room];
  if (!allowedRoles || !Array.isArray(roles)) return false;
  return roles.some((role) => allowedRoles.includes(role));
}

function branchScopedRooms(rooms, payload = {}) {
  const branchId = payload.branchId;
  if (branchId == null) return rooms.filter((room) => !room.startsWith('role:')
    && !room.startsWith('clinic:')
    && !room.startsWith('queue-display:')
    && !room.startsWith('ward:')
    && !room.startsWith('er:')
    && !room.startsWith('lab:')
    && !room.startsWith('radiology:'));
  const scopedBranchId = Number(branchId) || 1;
  return rooms.map((room) => room.startsWith('role:')
    ? `${room}:branch:${scopedBranchId}`
    : (/^(clinic|queue-display|ward|er|lab|radiology):/.test(room) && !room.endsWith(`:branch:${scopedBranchId}`)
      ? `${room}:branch:${scopedBranchId}`
      : room));
}

// Which rooms should hear each domain event.
const EVENT_ROOMS = {
  'patient.registered': (p) => ['role:reception', 'role:reception_supervisor', 'role:doctor', 'branch:' + (p.branchId || 1)],
  'patient.merged': (p) => ['role:reception', 'role:reception_supervisor', 'role:doctor', 'role:audit'],
  'visit.opened': (p) => ['role:reception', 'role:doctor', 'role:nurse', `clinic:${p.specialty || 'عام'}`, 'queue-display:' + (p.specialty || 'عام')],
  'patient.updated': (p) => ['role:reception', 'role:reception_supervisor', 'role:doctor', 'role:cashier', 'branch:' + (p.branchId || 1)],
  'appointment.rescheduled': () => ['role:reception', 'role:reception_supervisor', 'role:doctor'],
  'clinic.absence_recorded': (p) => ['role:reception', 'role:reception_supervisor', 'role:medical_director', 'role:general_manager', p.doctorId && `user:${p.doctorId}`, p.coveringDoctorId && `user:${p.coveringDoctorId}`],
  'clinic.cover_assigned': (p) => ['role:reception', 'role:reception_supervisor', 'role:medical_director', 'role:general_manager', p.doctorId && `user:${p.doctorId}`, p.coveringDoctorId && `user:${p.coveringDoctorId}`],
  'clinic.absence_restored': (p) => ['role:reception', 'role:reception_supervisor', 'role:medical_director', 'role:general_manager', p.doctorId && `user:${p.doctorId}`, p.coveringDoctorId && `user:${p.coveringDoctorId}`],
  'appointment.booked': (p) => ['role:reception', 'role:reception_supervisor'],
  'appointment.cancelled': (p) => ['role:reception', 'role:reception_supervisor'],
  'appointment.checked_in': (p) => ['role:reception', 'role:doctor', 'queue-display:' + (p.specialty || 'عام')],
  'queue.called': (p) => ['role:doctor', 'role:nurse', `queue-display:${p.specialty || 'عام'}`, 'clinic:' + (p.specialty || 'عام')],
  'order.created': (p) => ['role:cashier', 'role:cashier_supervisor', 'role:lab_tech', 'role:radiology_tech'],
  'invoice.paid': () => ['role:cashier', 'role:cashier_supervisor', 'role:lab_tech', 'role:radiology_tech', 'role:pharmacist', 'role:accountant'],
  'invoice.voided': () => ['role:cashier_supervisor', 'role:accountant', 'role:financial_director'],
  'refund.issued': () => ['role:cashier_supervisor', 'role:accountant', 'role:financial_director'],
  'shift.opened': () => ['role:cashier', 'role:cashier_supervisor', 'role:accountant'],
  'shift.closed': () => ['role:cashier_supervisor', 'role:accountant', 'role:financial_director'],
  'lab.sample_received': () => ['role:lab_tech', 'role:doctor'],
  'lab.result_ready': (p) => ['role:doctor', 'role:nurse', 'role:lab_tech', 'patient:' + (p.patientId || ''), 'role:patient_portal'],
  'radiology.report_ready': (p) => ['role:doctor', 'role:radiology_tech', 'patient:' + (p.patientId || ''), 'role:patient_portal'],
  'er.ticket_opened': () => ['role:reception', 'role:cashier', 'role:doctor', 'role:nurse', 'role:er'],
  'er.ticket_closed': () => ['role:reception', 'role:cashier', 'role:er'],
  'admission.created': () => ['role:nurse', 'role:doctor', 'role:cashier'],
  'bed.status_changed': () => ['role:nurse', 'role:doctor', 'role:cashier'],
  'discharge.approved': () => ['role:cashier', 'role:nurse', 'role:doctor'],
  'surgery.scheduled': () => ['role:doctor', 'role:nurse', 'role:cashier', 'role:cssd'],
  'surgery.completed': () => ['role:doctor', 'role:cashier', 'role:cssd'],
  'pharmacy.dispensed': () => ['role:cashier', 'role:pharmacist'],
  'stock.low': () => ['role:storekeeper', 'role:pharmacist', 'role:admin'],
  'stock.expiring': () => ['role:storekeeper', 'role:pharmacist', 'role:admin'],
  'settings.changed': () => ['role:admin', 'role:cashier', 'role:reception', 'role:doctor']
};

function roomsFor(eventName, payload = {}) {
  const fn = EVENT_ROOMS[eventName];
  const rooms = fn ? fn(payload) : ['role:admin'];
  return [...new Set(rooms.filter(Boolean))];
}

function initRealtime(httpServer) {
  if (io) return io;
  let Server;
  try { ({ Server } = require('socket.io')); } catch (e) {
    logger.warn('socket.io is not installed; realtime disabled');
    return null;
  }

  io = new Server(httpServer, {
    path: '/socket.io',
    cors: { origin: false, credentials: false },
    serveClient: false,
    pingInterval: 25000,
    pingTimeout: 60000,
    // The Render gateway adds GATEWAY_TOKEN; direct public requests without it are refused.
    allowRequest: (req, callback) => callback(null, allowGatewayRequest(req))
  });

  // Redis adapter lets several API replicas share rooms (plan §3, §8)
  if (process.env.REDIS_URL) {
    try {
      const Redis = require('ioredis');
      const { createAdapter } = require('@socket.io/redis-adapter');
      const pub = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1 });
      const sub = pub.duplicate();
      pub.on('error', (e) => logger.warn('Redis adapter error', { message: e.message }));
      sub.on('error', (e) => logger.warn('Redis adapter error', { message: e.message }));
      io.adapter(createAdapter(pub, sub));
      redisClients.push(pub, sub);
      logger.info('Realtime Redis adapter enabled');
    } catch (err) {
      logger.warn('Realtime running without Redis adapter', { message: err.message });
    }
  }

  io.use(async (socket, next) => {
    const raw = socket.handshake.auth?.token
      || (socket.handshake.headers.authorization || '').replace(/^Bearer /i, '');
    try {
      const user = verifyToken(raw);
      if (user.type && user.type !== 'access') throw new Error('wrong token type');
      socket.user = { id: user.sub, roles: user.roles || [], branchId: user.branchId || 1, username: user.username };
      // Same revocation rules as HTTP: roles and status come from the database, not the token.
      if (!isDatabaseMock()) {
        const { rows } = await getPool().query(
          'SELECT effective_user_roles(id) AS roles, branch_id, is_active, token_version, totp_enabled FROM users WHERE id = $1', [user.sub]);
        const row = rows[0];
        if (!row || !row.is_active || row.token_version !== (user.tv || 0)) throw new Error('revoked');
        if (row.totp_enabled && user.mfa !== true) throw new Error('mfa required');
        if (user.sid && !await sessions.checkSession(user.sid, user.sub)) throw new Error('session revoked');
        socket.user.roles = row.roles || [];
        socket.user.branchId = row.branch_id || 1;
      }
      socket.user.sid = user.sid || null;
      next();
    } catch (e) {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const { id, roles, branchId, sid } = socket.user;
    const joined = [`user:${id}`, `branch:${branchId}`, ...roles.map((r) => `role:${r}:branch:${branchId}`)];
    // Screens can opt into a department room, but only after authentication
    for (const room of joined) socket.join(room);
    for (const room of ['clinic', 'queue-display', 'ward', 'er', 'lab', 'radiology']) {
      socket.on(`join:${room}`, (suffix) => {
        if (!canJoinDepartmentRoom(room, roles)) return;
        if (typeof suffix === 'string' && /^[\w\u0600-\u06FF -]{1,60}$/.test(suffix)) {
          socket.join(`${room}:${suffix}:branch:${branchId}`);
        }
      });
    }
    socket.emit('ready', { userId: id, rooms: joined });
    if (sid && !isDatabaseMock()) {
      const revokeCheck = setInterval(async () => {
        try {
          if (!await sessions.checkSession(sid, id)) socket.disconnect(true);
        } catch (_) {
          socket.disconnect(true);
        }
      }, 30000);
      revokeCheck.unref?.();
      socket.on('disconnect', () => clearInterval(revokeCheck));
    }
    logger.debug('Realtime client connected', { userId: id });
  });

  const handler = (event) => {
    try {
      const rooms = branchScopedRooms(roomsFor(event.name, event.payload), event.payload);
      for (const room of rooms) io.to(room).emit('domain-event', { name: event.name, payload: event.payload, occurredAt: event.occurredAt });
      io.to(`role:admin:branch:${Number(event.payload?.branchId) || 1}`).emit('admin-event', { name: event.name, payload: event.payload });
    } catch (err) {
      logger.error('Realtime emit failed', { event: event.name, message: err.message });
    }
  };
  eventBus.on('*', handler);
  stopListening = () => eventBus.off('*', handler);
  return io;
}

async function closeRealtime() {
  if (stopListening) { stopListening(); stopListening = null; }
  for (const client of redisClients.splice(0)) {
    try { await client.quit(); } catch (e) { /* ignore */ }
  }
  if (io) {
    await new Promise((resolve) => io.close(resolve));
    io = null;
  }
}

module.exports = { initRealtime, closeRealtime, roomsFor, canJoinDepartmentRoom, branchScopedRooms };
