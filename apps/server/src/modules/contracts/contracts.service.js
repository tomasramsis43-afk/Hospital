/**
 * Contracts & Insurance Service
 * Phase 9
 * Rules from plan:
 * - Company contracts with coverage rules
 * - Patient linked to contract
 * - Approval thresholds
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { Money } = require('../../core/money/Money');

const contracts = new Map();
const patientContracts = new Map();

/**
 * Create a company/insurance contract
 */
async function createContract(data, user) {
  const {
    companyName,
    contractNumber,
    startDate,
    endDate,
    coveragePercent = 80,
    maxCoverageAmount = null,
    requiresApprovalAbove = 5000,
    active = true,
    branchId = 1
  } = data;

  if (!companyName || !contractNumber) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اسم الشركة ورقم العقد مطلوبان', 400);
  }

  const contract = {
    id: `ctr_${Date.now()}`,
    companyName,
    contractNumber,
    startDate,
    endDate,
    coveragePercent,
    maxCoverageAmount: maxCoverageAmount ? Money.normalize(maxCoverageAmount) : null,
    requiresApprovalAbove: Money.normalize(requiresApprovalAbove),
    active,
    branchId,
    createdBy: user?.id,
    createdAt: new Date().toISOString()
  };

  contracts.set(contract.id, contract);
  logger.info('Contract created', { id: contract.id, company: companyName });
  return contract;
}

/**
 * Link patient to a contract
 */
async function linkPatientToContract(patientId, contractId, membershipNumber = null) {
  const contract = contracts.get(contractId);
  if (!contract || !contract.active) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'العقد غير موجود أو غير نشط', 404);
  }

  const link = {
    patientId,
    contractId,
    membershipNumber,
    linkedAt: new Date().toISOString()
  };

  patientContracts.set(patientId, link);
  return link;
}

/**
 * Calculate patient share and company share
 */
function calculateCoverage(contract, totalAmount) {
  const total = parseFloat(Money.normalize(totalAmount));
  const coverage = contract.coveragePercent / 100;
  let companyShare = total * coverage;

  if (contract.maxCoverageAmount) {
    const max = parseFloat(contract.maxCoverageAmount);
    if (companyShare > max) companyShare = max;
  }

  const patientShare = total - companyShare;

  return {
    total: Money.normalize(total),
    companyShare: Money.normalize(companyShare),
    patientShare: Money.normalize(patientShare),
    requiresApproval: companyShare >= parseFloat(contract.requiresApprovalAbove)
  };
}

/**
 * Get patient contract
 */
async function getPatientContract(patientId) {
  const link = patientContracts.get(patientId);
  if (!link) return null;
  const contract = contracts.get(link.contractId);
  return { ...link, contract };
}

/**
 * List contracts
 */
async function listContracts() {
  return Array.from(contracts.values());
}

module.exports = {
  createContract,
  linkPatientToContract,
  calculateCoverage,
  getPatientContract,
  listContracts
};
