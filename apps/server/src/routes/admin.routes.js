/**
 * Accounting, HR, Organization & Approvals routes
 */
const express = require('express');
const { AppError, ErrorCodes } = require('../core/errors/AppError');
const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const ledger = require('../modules/ledger/ledger.service');
const finance = require('../modules/ledger/finance.service');
const hr = require('../modules/hr/hr.service');
const employeeFiles = require('../modules/hr/employee-files.service');
const leaves = require('../modules/hr/leaves.service');
const payrollAdjustments = require('../modules/hr/payroll-adjustments.service');
const loans = require('../modules/hr/loans.service');
const overtime = require('../modules/hr/overtime.service');
const shifts = require('../modules/hr/shifts.service');
const organization = require('../modules/organization/organization.service');
const approvals = require('../modules/approvals/approval.service');
const masterEdit = require('../modules/master/master-edit');
const { idempotent } = require('../middleware/idempotency');
const { intParam, employeeParam, wrap } = require('./helpers');

function registerAdminRoutes(r) {
  // ---------- Clinic schedules (weekly template, one-day absence and cover) ----------
  // Doctors on shift now: reception picks who performs a procedure or takes an ER case
  r.get('/hr/doctors/on-shift', authenticate, requireAnyPermission('appointment:read', 'invoice:read', 'er:create'), wrap(async (req, res) => {
    res.json(await shifts.doctorsOnShift(req.user));
  }));
  r.get('/hr/doctors', authenticate, requirePermission('appointment:read'), wrap(async (req, res) => {
    res.json(await hr.listDoctors(req.user));
  }));
  // ---------- Accounting ----------

  // ---------- HR ----------
  // ---------- Organization, assignments & dynamic RBAC ----------
  const orgAccess = requireAnyPermission('user:manage', 'hr:manage', 'department:manage');
  r.get('/organization/departments', authenticate, orgAccess, wrap(async (req, res) => {
    res.json(await organization.listDepartments(req.user, { includeInactive: req.query.all === '1' }));
  }));
  r.post('/organization/departments', authenticate, orgAccess, wrap(async (req, res) => {
    res.status(201).json(await organization.upsertDepartment(req.body, req.user));
  }));
  r.get('/organization/roles', authenticate, orgAccess, wrap(async (req, res) => {
    res.json(await organization.listRoles(req.user));
  }));
  r.get('/organization/assignments', authenticate, orgAccess, wrap(async (req, res) => {
    res.json(await organization.listAssignments(req.user, {
      departmentId: req.query.departmentId, userId: req.query.userId
    }));
  }));
  r.post('/organization/assignments', authenticate, orgAccess, wrap(async (req, res) => {
    res.status(201).json(await organization.assignUserDepartment(req.body, req.user));
  }));
  r.post('/organization/assignments/:id/end', authenticate, orgAccess, intParam, wrap(async (req, res) => {
    res.json(await organization.endAssignment(req.params.id, req.user));
  }));
  r.post('/organization/role-assignments', authenticate, requireAnyPermission('user:manage', 'role:assign'), wrap(async (req, res) => {
    res.status(201).json(await organization.assignUserRole(req.body, req.user));
  }));
  r.get('/organization/temporary-permissions', authenticate, requireAnyPermission('user:manage', 'role:assign', 'department:manage'), wrap(async (req, res) => {
    res.json(await organization.listTemporaryPermissions(req.user, { userId: req.query.userId, activeOnly: req.query.all !== '1' }));
  }));
  r.post('/organization/temporary-permissions', authenticate, requireAnyPermission('user:manage', 'role:assign', 'department:manage'), wrap(async (req, res) => {
    res.status(201).json(await organization.grantTemporaryPermission(req.body || {}, req.user));
  }));
  r.post('/organization/temporary-permissions/:id/revoke', authenticate, requireAnyPermission('user:manage', 'role:assign', 'department:manage'), intParam, wrap(async (req, res) => {
    res.json(await organization.revokeTemporaryPermission(req.params.id, req.user));
  }));
  r.post('/organization/role-assignments/:id/end', authenticate, requireAnyPermission('user:manage', 'role:assign'), intParam, wrap(async (req, res) => {
    res.json(await organization.endRoleAssignment(req.params.id, req.user));
  }));
  r.get('/approvals/workflows', authenticate, requireAnyPermission('approval:manage', 'approval:request', 'approval:act'), wrap(async (req, res) => {
    res.json(await approvals.listWorkflows(req.user));
  }));
  r.post('/approvals/workflows', authenticate, requirePermission('approval:manage'), validate('approvalWorkflow'), wrap(async (req, res) => {
    res.status(201).json(await approvals.createWorkflow(req.body, req.user));
  }));
  r.post('/approvals/requests', authenticate, requirePermission('approval:request'), validate('approvalRequest'), wrap(async (req, res) => {
    res.status(201).json(await approvals.createRequest(req.body, req.user));
  }));
  r.get('/approvals/requests', authenticate, requireAnyPermission('approval:act', 'approval:manage'), wrap(async (req, res) => {
    res.json(await approvals.listRequests(req.user, { status: req.query.status, limit: req.query.limit }));
  }));
  r.post('/approvals/requests/:id/resubmit', authenticate, requirePermission('approval:request'), intParam, wrap(async (req, res) => {
    res.json(await approvals.resubmit(req.params.id, req.body || {}, req.user));
  }));
  r.post('/approvals/requests/:id/cancel', authenticate, requirePermission('approval:request'), intParam, wrap(async (req, res) => {
    res.json(await approvals.act(req.params.id, 'cancel', (req.body || {}).note, req.user, { ownerOnly: true }));
  }));
  r.post('/approvals/requests/:id/action', authenticate, requirePermission('approval:act'), intParam, validate('approvalAction'), wrap(async (req, res) => {
    res.json(await approvals.act(req.params.id, req.body.action, req.body.note, req.user));
  }));

  r.get('/hr/employees', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await hr.listEmployees(req.user, { activeOnly: req.query.all !== '1' }));
  }));
  r.post('/hr/employees', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.status(201).json(await hr.upsertEmployee(req.body, req.user));
  }));
  r.patch('/hr/employees/:employeeId', authenticate, requirePermission('hr:manage'), employeeParam, wrap(async (req, res) => {
    const existing = (await hr.listEmployees(req.user, { activeOnly: false })).find((e) => e.id === req.params.employeeId);
    if (!existing) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
    const body = { ...req.body };
    // changing only the category also decides whether the employee is a doctor
    if (body.staffCategory !== undefined && body.isDoctor === undefined) body.isDoctor = body.staffCategory === 'doctor';
    res.json(await hr.upsertEmployee({ ...existing, ...body, id: req.params.employeeId }, req.user));
  }));
  // Login account <-> HR employee (the employee is the source of truth for specialty and job)
  r.put('/hr/employees/:employeeId/account', authenticate, requirePermission('hr:manage'), requirePermission('user:manage'), employeeParam, wrap(async (req, res) => {
    res.json(await hr.linkAccount(req.params.employeeId, req.body || {}, req.user));
  }));
  r.post('/hr/employees/:employeeId/account', authenticate, requirePermission('hr:manage'), requirePermission('user:manage'), employeeParam, wrap(async (req, res) => {
    res.status(201).json(await hr.createAccount(req.params.employeeId, req.body || {}, req.user));
  }));
  r.get('/hr/employees/:employeeId/profile', authenticate, requirePermission('hr:manage'), employeeParam, wrap(async (req, res) => {
    res.json(await hr.getEmployeeProfile(req.params.employeeId, req.user));
  }));
  r.post('/hr/employees/:employeeId/terminate', authenticate, requirePermission('hr:manage'), employeeParam, wrap(async (req, res) => {
    res.json(await hr.terminateEmployee(req.params.employeeId, req.body || {}, req.user));
  }));
  r.get('/hr/employees/:employeeId/contracts', authenticate, requirePermission('hr:read'), employeeParam, wrap(async (req, res) => {
    res.json(await employeeFiles.listContracts(req.params.employeeId, req.user));
  }));
  r.post('/hr/employees/:employeeId/contracts', authenticate, requirePermission('hr:manage'), employeeParam, wrap(async (req, res) => {
    res.status(201).json(await employeeFiles.addContract(req.params.employeeId, req.body || {}, req.user));
  }));
  r.get('/hr/employees/:employeeId/documents', authenticate, requirePermission('hr:read'), employeeParam, wrap(async (req, res) => {
    res.json(await employeeFiles.listDocuments(req.params.employeeId, req.user));
  }));
  r.post('/hr/employees/:employeeId/documents', authenticate, requirePermission('hr:manage'), employeeParam,
    express.raw({ type: ['application/pdf', 'image/png', 'image/jpeg'], limit: '5mb' }), wrap(async (req, res) => {
      let fileName = req.get('x-file-name') || 'document';
      try { fileName = decodeURIComponent(fileName); } catch { /* service sanitizes the raw header */ }
      let description = req.query.description || null;
      try { if (description) description = decodeURIComponent(description); } catch { /* validation truncates the raw value */ }
      const document = await employeeFiles.addDocument(req.params.employeeId, {
        buffer: req.body, fileName, contentType: req.get('content-type'),
        documentType: req.get('x-document-type'), description
      }, req.user);
      res.status(201).json(document);
    }));
  r.get('/hr/employees/:employeeId/documents/:documentId/download', authenticate, requirePermission('hr:read'), employeeParam,
    (req, res, next) => { req.params.id = req.params.documentId; next(); }, intParam, wrap(async (req, res) => {
      const { document, bytes } = await employeeFiles.getDocument(req.params.employeeId, req.params.id, req.user);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', document.contentType);
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(document.fileName)}`);
      res.send(bytes);
    }));
  r.get('/hr/leaves', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await leaves.listLeaves(req.user, {
      status: req.query.status || null, employeeId: parseInt(req.query.employeeId, 10) || null, year: parseInt(req.query.year, 10) || null }));
  }));
  r.get('/hr/leaves/types', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(Object.entries(leaves.LEAVE_TYPES).map(([id, name]) => ({ id, name })));
  }));
  r.get('/hr/leaves/balance/:employeeId', authenticate, requirePermission('hr:read'), employeeParam, wrap(async (req, res) => {
    res.json(await leaves.getBalance(req.params.employeeId, req.query.year, req.user));
  }));
  r.post('/hr/leaves', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.status(201).json(await leaves.requestLeave(req.body || {}, req.user));
  }));
  r.post('/hr/leaves/:id/approve', authenticate, requirePermission('hr:manage'), intParam, wrap(async (req, res) => {
    res.json(await leaves.decide(req.params.id, 'approve', (req.body || {}).note, req.user));
  }));
  r.post('/hr/leaves/:id/reject', authenticate, requirePermission('hr:manage'), intParam, wrap(async (req, res) => {
    res.json(await leaves.decide(req.params.id, 'reject', (req.body || {}).note, req.user));
  }));
  r.post('/hr/leaves/:id/cancel', authenticate, requirePermission('hr:manage'), intParam, wrap(async (req, res) => {
    res.json(await leaves.cancelLeave(req.params.id, req.user));
  }));
  // Staff shifts: templates and the weekly roster (writes need hr:manage)
  r.get('/hr/shifts/templates', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await shifts.listTemplates(req.user, { all: req.query.all === '1' }));
  }));
  r.post('/hr/shifts/templates', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.status(201).json(await shifts.saveTemplate(req.body || {}, req.user));
  }));
  r.get('/hr/shifts/roster', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await shifts.getRoster(req.user, { from: req.query.from, days: req.query.days, department: req.query.department || null }));
  }));
  r.post('/hr/shifts/assign', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.json(await shifts.assign(req.body || {}, req.user));
  }));
  r.post('/hr/shifts/clear', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.json(await shifts.clear(req.body || {}, req.user));
  }));
  r.post('/hr/shifts/copy-week', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.json(await shifts.copyWeek(req.body || {}, req.user));
  }));
  r.get('/hr/attendance', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await hr.listAttendance(req.user, { date: req.query.date }));
  }));
  r.post('/hr/attendance/check-in', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.json(await hr.checkIn(Number(req.body.employeeId), req.user));
  }));
  r.post('/hr/attendance/check-out', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.json(await hr.checkOut(Number(req.body.employeeId), req.user));
  }));
  r.post('/hr/attendance/absent', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.json(await hr.markAbsent(Number(req.body.employeeId), req.user, req.body.notes));
  }));
  r.get('/hr/payroll', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await hr.listPayrollRuns(req.user));
  }));
  r.get('/hr/payroll-adjustments/kinds', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(Object.entries(payrollAdjustments.KINDS).map(([id, name]) => ({ id, name, isDeduction: id === 'penalty' })));
  }));
  r.get('/hr/payroll-adjustments', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await payrollAdjustments.listAdjustments(req.user, { year: req.query.year, month: req.query.month }));
  }));
  r.post('/hr/payroll-adjustments', authenticate, requirePermission('hr:manage'), validate('payrollAdjustment'), wrap(async (req, res) => {
    res.status(201).json(await payrollAdjustments.addAdjustment(req.body, req.user));
  }));
  r.delete('/hr/payroll-adjustments/:id', authenticate, requirePermission('hr:manage'), intParam, wrap(async (req, res) => {
    res.json(await payrollAdjustments.voidAdjustment(req.params.id, req.user));
  }));
  r.get('/hr/overtime', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await overtime.calculate({ year: req.query.year, month: req.query.month }, req.user));
  }));
  r.post('/hr/overtime/apply', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.json(await overtime.apply(req.body || {}, req.user));
  }));
  r.get('/hr/overtime/rules', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await overtime.getRules(req.user));
  }));
  r.put('/hr/overtime/rules', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.json(await overtime.updateRules(req.body || {}, req.user));
  }));
  r.get('/hr/loans', authenticate, requirePermission('hr:read'), wrap(async (req, res) => {
    res.json(await loans.listLoans(req.user, { status: req.query.status || null, employeeId: req.query.employeeId || null }));
  }));
  r.post('/hr/loans', authenticate, requirePermission('hr:manage'), validate('employeeLoan'), wrap(async (req, res) => {
    res.status(201).json(await loans.requestLoan(req.body, req.user));
  }));
  r.post('/hr/loans/:id/decision', authenticate, requirePermission('hr:manage'), intParam, validate('loanDecision'), wrap(async (req, res) => {
    res.json(await loans.decideLoan(req.params.id, req.body, req.user));
  }));
  r.post('/hr/loans/:id/cancel', authenticate, requirePermission('hr:manage'), intParam, wrap(async (req, res) => {
    res.json(await loans.cancelLoan(req.params.id, req.user));
  }));
  r.post('/hr/loans/:id/disburse', authenticate, requirePermission('accounting:manage'), intParam, validate('loanDisburse'), wrap(async (req, res) => {
    res.json(await loans.disburseLoan(req.params.id, req.body, req.user));
  }));
  r.get('/hr/payroll/:id', authenticate, requirePermission('hr:read'), intParam, wrap(async (req, res) => {
    res.json(await hr.getPayrollRun(req.params.id, req.user));
  }));
  r.post('/hr/payroll/generate', authenticate, requirePermission('hr:manage'), wrap(async (req, res) => {
    res.status(201).json(await hr.generatePayroll(req.body, req.user));
  }));
  r.post('/hr/payroll/:id/approve', authenticate, requirePermission('payroll:approve'), intParam, wrap(async (req, res) => {
    res.json(await hr.approvePayroll(req.params.id, req.user));
  }));
  // Remitting payroll withholdings to the tax authority and social insurance (F-HR-02)
  r.get('/hr/remittances', authenticate, requireAnyPermission('accounting:manage', 'report:financial'), wrap(async (req, res) => {
    res.json(await hr.listRemittances(req.user));
  }));
  r.post('/hr/remittances', authenticate, requirePermission('accounting:manage'), validate('withholdingRemit'), wrap(async (req, res) => {
    res.status(201).json(await hr.remitWithholdings(req.body, req.user));
  }));
  r.post('/hr/payroll/:id/pay', authenticate, requirePermission('accounting:manage'), intParam, wrap(async (req, res) => {
    res.json(await hr.payPayroll(req.params.id, req.body || {}, req.user));
  }));

  r.get('/accounting/dashboard', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.dashboard(req.user));
  }));
  r.get('/accounting/accounts', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.listAccounts({ includeInactive: req.query.all === '1' }));
  }));
  r.post('/accounting/accounts', authenticate, requirePermission('accounting:manage'), wrap(async (req, res) => {
    res.status(201).json(await ledger.upsertAccount(req.body, req.user));
  }));
  r.post('/accounting/journals', authenticate, requirePermission('accounting:manage'), validate('manualJournal'), wrap(async (req, res) => {
    res.status(201).json(await ledger.postJournal(req.body, req.user));
  }));
  r.get('/accounting/journals', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.listJournals({ from: req.query.from, to: req.query.to, limit: req.query.limit }, req.user));
  }));
  r.post('/accounting/journals/:id/reverse', authenticate, requirePermission('accounting:manage'), intParam, validate('journalReverse'), wrap(async (req, res) => {
    res.status(201).json(await ledger.reverseJournal(req.params.id, req.body, req.user));
  }));
  r.get('/accounting/journals/:id', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), intParam, wrap(async (req, res) => {
    res.json(await ledger.getJournal(req.params.id, req.user));
  }));
  r.get('/accounting/transactions', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.listTransactions({ from: req.query.from, to: req.query.to, type: req.query.type, q: req.query.q, method: req.query.method, status: req.query.status, by: req.query.by, minAmount: req.query.minAmount, maxAmount: req.query.maxAmount, limit: req.query.limit }, req.user));
  }));
  r.get('/accounting/transactions/:id', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), intParam, wrap(async (req, res) => {
    res.json(await ledger.getTransaction(req.params.id, req.user));
  }));
  r.get('/accounting/trial-balance', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.trialBalance({ from: req.query.from, to: req.query.to }, req.user));
  }));
  r.get('/accounting/income-statement', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.incomeStatement({ from: req.query.from, to: req.query.to }, req.user));
  }));
  r.get('/accounting/accounts/:code/statement', authenticate, requireAnyPermission('report:financial', 'accounting:manage'), wrap(async (req, res) => {
    res.json(await ledger.accountStatement(req.params.code, { from: req.query.from, to: req.query.to }, req.user));
  }));

  // Finance: balance sheet, cash flow, period closing, team fees, revenue breakdown
  const finRead = requireAnyPermission('report:financial', 'accounting:manage');
  r.get('/accounting/balance-sheet', authenticate, finRead, wrap(async (req, res) => {
    res.json(await finance.balanceSheet({ asOf: req.query.asOf }, req.user));
  }));
  r.get('/accounting/cash-flow', authenticate, finRead, wrap(async (req, res) => {
    res.json(await finance.cashFlow({ from: req.query.from, to: req.query.to }, req.user));
  }));
  r.get('/accounting/reconciliation', authenticate, finRead, wrap(async (req, res) => {
    res.json(await finance.reconciliation(req.user));
  }));
  r.get('/accounting/revenue-breakdown', authenticate, finRead, wrap(async (req, res) => {
    res.json(await finance.revenueBreakdown({ by: req.query.by, from: req.query.from, to: req.query.to }, req.user));
  }));
  r.get('/accounting/periods', authenticate, finRead, wrap(async (req, res) => {
    res.json(await finance.listPeriods(req.user));
  }));
  r.post('/accounting/periods/close', authenticate, requirePermission('accounting:manage'), wrap(async (req, res) => {
    res.json(await finance.closePeriod(req.body || {}, req.user));
  }));
  r.post('/accounting/periods/reopen', authenticate, requirePermission('period:reopen'), wrap(async (req, res) => {
    res.json(await finance.reopenPeriod(req.body || {}, req.user));
  }));
  r.get('/accounting/team-fees', authenticate, finRead, wrap(async (req, res) => {
    res.json(await finance.teamFeeBalances(req.user));
  }));
  r.post('/accounting/team-fees/pay', authenticate, requirePermission('accounting:manage'), idempotent, wrap(async (req, res) => {
    res.status(201).json(await finance.payTeamFee(req.body || {}, req.user));
  }));

// ---------- Pharmacy ----------
  r.patch('/accounting/accounts/:code', authenticate, requirePermission('accounting:manage'), wrap(async (req, res) => {
    if (!/^[A-Za-z0-9._-]{1,20}$/.test(req.params.code)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'رمز الحساب غير صحيح' } });
    res.json(await masterEdit.updateEntity('accounts', req.params.code, req.body || {}, req.user));
  }));
}

module.exports = { registerAdminRoutes };
