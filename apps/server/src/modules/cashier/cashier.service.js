/**
 * Cashier / Shift Service
 * حسب الخطة:
 * - فتح وقفل الوردية
 * - من يقفل الوردية لا يستلم عهدتها
 * - Segregation of Duties
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { Money } = require('../../core/money/Money');

const shifts = new Map();

async function openShift(user, openingBalance = '0.00') {
  // Check if user already has open shift
  for (const s of shifts.values()) {
    if (s.userId === user.id && s.status === 'open') {
      throw new AppError(ErrorCodes.CONFLICT, 'لديك وردية مفتوحة بالفعل', 409);
    }
  }

  const shift = {
    id: `shf_${Date.now()}`,
    userId: user.id,
    userName: user.fullName || user.username,
    branchId: user.branchId || 1,
    status: 'open',
    openingBalance: Money.normalize(openingBalance),
    closingBalance: null,
    openedAt: new Date().toISOString(),
    closedAt: null,
    closedBy: null
  };

  shifts.set(shift.id, shift);

  await eventBus.publish(DomainEvents.SHIFT_OPENED, {
    shiftId: shift.id,
    userId: user.id
  });

  logger.info('Shift opened', { shiftId: shift.id, userId: user.id });
  return shift;
}

async function closeShift(shiftId, closingBalance, user) {
  const shift = shifts.get(shiftId);
  if (!shift) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الوردية غير موجودة', 404);
  }
  if (shift.status === 'closed') {
    throw new AppError(ErrorCodes.CONFLICT, 'الوردية مقفلة بالفعل', 409);
  }

  // Segregation: the person who closes should preferably be supervisor
  // (enforced later by RBAC)

  shift.status = 'closed';
  shift.closingBalance = Money.normalize(closingBalance);
  shift.closedAt = new Date().toISOString();
  shift.closedBy = user.id;

  await eventBus.publish(DomainEvents.SHIFT_CLOSED, {
    shiftId: shift.id,
    userId: shift.userId,
    closedBy: user.id
  });

  logger.info('Shift closed', { shiftId: shift.id });
  return shift;
}

async function getCurrentShift(userId) {
  for (const s of shifts.values()) {
    if (s.userId === userId && s.status === 'open') return s;
  }
  return null;
}

module.exports = {
  openShift,
  closeShift,
  getCurrentShift
};
