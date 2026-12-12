/**
 * API Router - Hospital System
 * Domain-based route registration
 */
const express = require('express');
const { AppError, ErrorCodes } = require('../core/errors/AppError');

const { registerAuthRoutes } = require('./auth.routes');
const { registerPatientsRoutes } = require('./patients.routes');
const { registerEmrRoutes } = require('./emr.routes');
const { registerLabWorkflowRoutes } = require('./lab-workflow.routes');
const { registerClinicalRoutes } = require('./clinical.routes');
const { registerAppointmentsRoutes } = require('./appointments.routes');
const { registerBillingRoutes } = require('./billing.routes');
const { registerDoctorStatementRoutes } = require('./doctor-statement.routes');
const { registerExternalCostRoutes } = require('./external-costs.routes');
const { registerServicesRoutes } = require('./services.routes');
const { registerAdminRoutes } = require('./admin.routes');
const { registerPharmacyRoutes } = require('./pharmacy.routes');
const { registerInventoryRoutes } = require('./inventory.routes');
const { registerContractsRoutes } = require('./contracts.routes');
const { registerQualityRoutes } = require('./quality.routes');
const { registerSuppliersRoutes } = require('./suppliers.routes');
const { registerPrescriptionRoutes } = require('./prescriptions.routes');
const { registerAdminOpsRoutes } = require('./admin-ops.routes');
const { registerMessagingRoutes } = require('./messaging.routes');
const { registerDataImportRoutes } = require('./data-import.routes');
const { registerModulesRoutes } = require('./modules.routes');
const { moduleGate } = require('../modules/licensing/modules.service');

function buildApiRouter() {
  const r = express.Router();

  // Departments the hospital has not contracted for answer 403 before any route runs.
  r.use(moduleGate);
  registerModulesRoutes(r);
  registerAuthRoutes(r);
  registerPatientsRoutes(r);
  registerEmrRoutes(r);
  registerLabWorkflowRoutes(r);
  registerClinicalRoutes(r);
  registerAppointmentsRoutes(r);
  registerBillingRoutes(r);
  registerDoctorStatementRoutes(r);
  registerExternalCostRoutes(r);
  registerServicesRoutes(r);
  registerAdminRoutes(r);
  registerPharmacyRoutes(r);
  registerPrescriptionRoutes(r);
  registerInventoryRoutes(r);
  registerContractsRoutes(r);
  registerQualityRoutes(r);
  registerSuppliersRoutes(r);
  registerAdminOpsRoutes(r);
  registerMessagingRoutes(r);
  registerDataImportRoutes(r);

  r.use((req, res, next) => next(new AppError(ErrorCodes.NOT_FOUND, 'Route not found', 404)));
  return r;
}

module.exports = { buildApiRouter };
