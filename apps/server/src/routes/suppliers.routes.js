const { authenticate } = require('../middleware/authenticate');
const { requirePermission, requireAnyPermission } = require('../middleware/rbac');
const { wrap, intParam } = require('./helpers');
const suppliers = require('../modules/suppliers/suppliers.service');
const reportExports = require('../modules/report-exports/report-exports.service');

function registerSuppliersRoutes(r) {
  r.post('/reports/:reportCode/exports', authenticate, requirePermission('supplier_report:export'), wrap(async(req,res)=>res.status(201).json(await reportExports.createExport(req.params.reportCode, req.body || {}, req.user))));
  r.get('/reports/:reportCode/exports', authenticate, requirePermission('supplier_report:export'), wrap(async(req,res)=>res.json(await reportExports.listExports(req.params.reportCode, req.user))));
  r.get('/report-exports/:id/download', authenticate, requirePermission('supplier_report:export'), intParam, wrap(async(req,res)=>{const file=await reportExports.getDownload(req.params.id,req.user);res.download(file.file_path,file.file_name)}));
  r.post('/reports/:reportCode/schedules', authenticate, requirePermission('report:schedule'), wrap(async(req,res)=>res.status(201).json(await reportExports.createSchedule(req.params.reportCode,req.body||{},req.user))));
  r.get('/reports/:reportCode/schedules', authenticate, requirePermission('report:schedule'), wrap(async(req,res)=>res.json(await reportExports.listSchedules(req.params.reportCode,req.user))));
  r.post('/report-schedules/:id/run-now', authenticate, requirePermission('report:schedule'), intParam, wrap(async(req,res)=>res.status(201).json(await reportExports.runSchedule(req.params.id,req.user))));
  r.post('/report-schedules/:id/toggle', authenticate, requirePermission('report:schedule'), intParam, wrap(async(req,res)=>res.json(await reportExports.setSchedule(req.params.id,req.body?.active,req.user))));
  r.get('/supplier-reports', authenticate, requirePermission('supplier_report:read'), wrap(async(req,res)=>res.json(await suppliers.reports(req.query, req.user))));
  r.get('/suppliers/dashboard', authenticate, requirePermission('supplier:read'), wrap(async (req,res)=>res.json(await suppliers.dashboard(req.user))));
  r.get('/suppliers/categories', authenticate, requirePermission('supplier:read'), wrap(async (req,res)=>res.json(await suppliers.categories(req.user))));
  r.get('/suppliers', authenticate, requirePermission('supplier:read'), wrap(async (req,res)=>res.json(await suppliers.listSuppliers(req.query, req.user))));
  r.post('/suppliers', authenticate, requirePermission('supplier:create'), wrap(async (req,res)=>res.status(201).json(await suppliers.createSupplier(req.body, req.user))));
  r.get('/suppliers/:id', authenticate, requirePermission('supplier:read'), intParam, wrap(async(req,res)=>res.json(await suppliers.getSupplier(req.params.id, req.user))));
  r.patch('/suppliers/:id', authenticate, requirePermission('supplier:update'), intParam, wrap(async(req,res)=>res.json(await suppliers.updateSupplier(req.params.id, req.body, req.user))));
  r.post('/suppliers/:id/status', authenticate, requirePermission('supplier:approve'), intParam, wrap(async(req,res)=>res.json(await suppliers.changeStatus(req.params.id, req.body.status, req.body.reason, req.user))));
  r.post('/suppliers/:id/documents', authenticate, requirePermission('supplier:manage_documents'), intParam, wrap(async(req,res)=>res.status(201).json(await suppliers.addDocument(req.params.id, req.body, req.user))));
  r.post('/suppliers/:id/bank-accounts', authenticate, requirePermission('supplier:manage_bank'), intParam, wrap(async(req,res)=>res.status(201).json(await suppliers.addBankAccount(req.params.id, req.body, req.user))));
  r.post('/suppliers/:id/evaluations', authenticate, requirePermission('supplier:evaluate'), intParam, wrap(async(req,res)=>res.status(201).json(await suppliers.evaluateSupplier(req.params.id, req.body, req.user))));
  r.get('/procurement/requests', authenticate, requirePermission('procurement:request'), wrap(async(req,res)=>res.json(await suppliers.listPurchaseRequests(req.user))));
  r.post('/procurement/requests', authenticate, requirePermission('procurement:request'), wrap(async(req,res)=>res.status(201).json(await suppliers.createPurchaseRequest(req.body, req.user))));
  r.get('/procurement/orders', authenticate, requireAnyPermission('procurement:order','procurement:read'), wrap(async(req,res)=>res.json(await suppliers.listOrders(req.user))));
  r.post('/procurement/orders', authenticate, requirePermission('procurement:order'), wrap(async(req,res)=>res.status(201).json(await suppliers.createOrder(req.body, req.user))));
  r.post('/procurement/orders/:id/status', authenticate, requirePermission('procurement:approve'), intParam, wrap(async(req,res)=>res.json(await suppliers.updateOrderStatus(req.params.id, req.body.status, req.user))));
  r.post('/procurement/receipts', authenticate, requirePermission('procurement:receive'), wrap(async(req,res)=>res.status(201).json(await suppliers.receiveOrder(req.body, req.user))));
  r.post('/supplier-invoices', authenticate, requirePermission('supplier_invoice:approve'), wrap(async(req,res)=>res.status(201).json(await suppliers.createInvoice(req.body, req.user))));
  r.post('/supplier-payments', authenticate, requirePermission('supplier_payment:request'), wrap(async(req,res)=>res.status(201).json(await suppliers.requestPayment(req.body, req.user))));
}
module.exports = { registerSuppliersRoutes };
