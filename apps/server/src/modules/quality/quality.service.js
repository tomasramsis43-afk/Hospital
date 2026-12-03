/**
 * Quality & Accreditation Service
 * Phase 10 - GAHAR / JCI readiness foundation
 */

const { logger } = require('../../core/logger/logger');

const indicators = [];

/**
 * Record a quality indicator value
 */
async function recordIndicator(data, user) {
  const {
    code,          // e.g. FALL_RATE, INFECTION_RATE, WAIT_TIME
    name,
    value,
    period,        // monthly | quarterly
    notes = ''
  } = data;

  const record = {
    id: `qi_${Date.now()}`,
    code,
    name,
    value,
    period,
    notes,
    recordedBy: user?.id,
    recordedAt: new Date().toISOString()
  };

  indicators.push(record);
  logger.info('Quality indicator recorded', { code, value });
  return record;
}

/**
 * List indicators
 */
async function listIndicators(code = null) {
  if (code) return indicators.filter(i => i.code === code);
  return indicators;
}

module.exports = {
  recordIndicator,
  listIndicators
};
