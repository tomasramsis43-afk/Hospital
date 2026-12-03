/**
 * CSSD Service (Central Sterile Services Department)
 * Phase 7 - Sterilization tracking foundation
 */

const { logger } = require('../../core/logger/logger');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');

const trays = new Map();

/**
 * Record sterilization cycle
 */
async function recordSterilization(data, user) {
  const {
    trayCode,
    method = 'steam', // steam | plasma | eto
    cycleAt = new Date().toISOString(),
    expiryAt = null,
    notes = ''
  } = data;

  if (!trayCode) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كود الصينية مطلوب', 400);
  }

  const record = {
    id: `cssd_${Date.now()}`,
    trayCode,
    method,
    cycleAt,
    expiryAt,
    notes,
    sterilizedBy: user?.id,
    status: 'sterile'
  };

  trays.set(record.id, record);
  logger.info('Sterilization recorded', { trayCode, method });
  return record;
}

/**
 * Check tray status
 */
async function getTrayStatus(trayCode) {
  const records = Array.from(trays.values())
    .filter(t => t.trayCode === trayCode)
    .sort((a, b) => new Date(b.cycleAt) - new Date(a.cycleAt));

  return records[0] || null;
}

module.exports = {
  recordSterilization,
  getTrayStatus
};
