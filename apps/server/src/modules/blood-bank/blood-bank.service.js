/**
 * Blood Bank Service
 * Phase 8
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus } = require('../../core/events/EventBus');

const units = new Map();

const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

/**
 * Add blood unit
 */
async function addUnit(data, user) {
  const {
    bloodType,
    donorId = null,
    collectedAt = new Date().toISOString(),
    expiryDate,
    volumeMl = 450
  } = data;

  if (!BLOOD_TYPES.includes(bloodType)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'فصيلة دم غير صحيحة', 400);
  }

  const unit = {
    id: `bld_${Date.now()}`,
    bloodType,
    donorId,
    collectedAt,
    expiryDate,
    volumeMl,
    status: 'available', // available | reserved | issued | expired | discarded
    branchId: user?.branchId || 1,
    createdBy: user?.id
  };

  units.set(unit.id, unit);
  logger.info('Blood unit added', { id: unit.id, bloodType });
  return unit;
}

/**
 * Issue blood unit
 */
async function issueUnit(unitId, patientId, user) {
  const unit = units.get(unitId);
  if (!unit) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'وحدة الدم غير موجودة', 404);
  }
  if (unit.status !== 'available') {
    throw new AppError(ErrorCodes.CONFLICT, 'الوحدة غير متاحة', 409);
  }

  unit.status = 'issued';
  unit.issuedTo = patientId;
  unit.issuedAt = new Date().toISOString();
  unit.issuedBy = user?.id;

  logger.info('Blood unit issued', { unitId, patientId, bloodType: unit.bloodType });
  return unit;
}

/**
 * Get available units by type
 */
async function getAvailableByType(bloodType) {
  return Array.from(units.values())
    .filter(u => u.bloodType === bloodType && u.status === 'available');
}

/**
 * Stock summary
 */
async function getStockSummary() {
  const summary = {};
  BLOOD_TYPES.forEach(t => summary[t] = 0);
  for (const u of units.values()) {
    if (u.status === 'available') summary[u.bloodType]++;
  }
  return summary;
}

module.exports = {
  addUnit,
  issueUnit,
  getAvailableByType,
  getStockSummary,
  BLOOD_TYPES
};
