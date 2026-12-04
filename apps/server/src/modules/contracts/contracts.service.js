/**
 * Contracts & Insurance Service — Phase 9 (PostgreSQL)
 * Company/insurance contracts with coverage rules, patient linking, and copay calculation.
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { Money } = require('../../core/money/Money');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
function requireDb() { if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'إدارة العقود تحتاج قاعدة بيانات', 503); }

const mapContract = (r) => ({
  id: r.id, companyName: r.company_name, contractNumber: r.contract_number,
  startDate: r.start_date, endDate: r.end_date, coveragePercent: r.coverage_percent,
  maxCoverageAmount: r.max_coverage_amount ? Number(r.max_coverage_amount) : null,
  requiresApprovalAbove: Number(r.requires_approval_above),
  active: r.active, branchId: r.branch_id, createdBy: r.created_by, createdAt: r.created_at
});

async function createContract(data, user) {
  requireDb();
  const {
    companyName, contractNumber, startDate, endDate,
    coveragePercent = 80, maxCoverageAmount = null,
    requiresApprovalAbove = 5000, active = true,
    branchId = branchOf(user)
  } = data;
  if (!companyName || !contractNumber) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اسم الشركة ورقم العقد مطلوبان', 400);
  }
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO contracts (company_name,contract_number,start_date,end_date,coverage_percent,
        max_coverage_amount,requires_approval_above,active,branch_id,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING *`,
      [companyName, contractNumber, startDate, endDate, coveragePercent,
       maxCoverageAmount ? Money.normalize(maxCoverageAmount) : null,
       Money.normalize(requiresApprovalAbove), active, branchId, user?.id ?? null]);
    const contract = mapContract(rows[0]);
    await audit.record(client, { user, action: 'contracts.create', entity: 'contract', entityId: contract.id, after: { companyName, contractNumber, coveragePercent } });
    logger.info('Contract created', { id: contract.id, company: companyName });
    return contract;
  }, user);
}

async function linkPatientToContract(patientId, contractId, membershipNumber = null, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: contracts } = await client.query('SELECT * FROM contracts WHERE id = $1 AND branch_id = $2 AND active = true FOR UPDATE', [contractId, branchOf(user)]);
    if (!contracts[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'العقد غير موجود أو غير نشط', 404);
    const { rows: existing } = await client.query('SELECT id FROM patient_contracts WHERE patient_id = $1', [patientId]);
    if (existing[0]) {
      await client.query('UPDATE patient_contracts SET contract_id = $1, membership_number = $2, linked_at = NOW() WHERE patient_id = $3 RETURNING *', [contractId, membershipNumber, patientId]);
    } else {
      await client.query('INSERT INTO patient_contracts (patient_id, contract_id, membership_number) VALUES ($1,$2,$3)', [patientId, contractId, membershipNumber]);
    }
    await audit.record(client, { user, action: 'contracts.link_patient', entity: 'patient_contract', entityId: patientId, after: { contractId, membershipNumber } });
    return getPatientContract(patientId, user);
  }, user);
}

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

async function getPatientContract(patientId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT pc.id, pc.membership_number, pc.linked_at,
            c.id AS contract_id, c.company_name, c.contract_number, c.start_date, c.end_date,
            c.coverage_percent, c.max_coverage_amount, c.requires_approval_above, c.active
       FROM patient_contracts pc
       JOIN contracts c ON c.id = pc.contract_id
      WHERE pc.patient_id = $1 AND c.branch_id = $2 AND c.active = true`,
    [patientId, branchOf(user)]);
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    id: r.id, patientId, contractId: r.contract_id, membershipNumber: r.membership_number, linkedAt: r.linked_at,
    contract: { id: r.contract_id, companyName: r.company_name, contractNumber: r.contract_number,
      startDate: r.start_date, endDate: r.end_date, coveragePercent: r.coverage_percent,
      maxCoverageAmount: r.max_coverage_amount ? Number(r.max_coverage_amount) : null,
      requiresApprovalAbove: Number(r.requires_approval_above), active: r.active }
  };
}

async function listContracts(user) {
  requireDb();
  const { rows } = await getPool().query(
    'SELECT * FROM contracts WHERE branch_id = $1 ORDER BY company_name ASC', [branchOf(user)]);
  return rows.map(mapContract);
}

module.exports = { createContract, linkPatientToContract, calculateCoverage, getPatientContract, listContracts };
