const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { checkPermission } = require('../auth/auth.service');

// Effects run inside the approving transaction when the last step is approved.
// A handler that throws rolls the approval back, so "approved" never means "not applied".
const handlers = new Map();
function registerHandler(entityType, fn) { handlers.set(String(entityType), fn); }

const branchOf = (user) => Number(user?.branchId || user?.branch_id || 1);
function requireDb() { if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الاعتمادات تحتاج قاعدة بيانات', 503); }
function mapWorkflow(r) { return { id: r.id, code: r.code, nameAr: r.name_ar, entityType: r.entity_type, isActive: r.is_active, steps: r.steps || [] }; }
function mapRequest(r) { return { id: r.id, workflowId: r.workflow_id, workflowCode: r.workflow_code, entityType: r.entity_type, entityId: r.entity_id,
  requestedBy: r.requested_by, amount: r.amount, payload: r.payload, status: r.status, currentStepNo: r.current_step_no,
  rejectionReason: r.rejection_reason, createdAt: r.created_at, updatedAt: r.updated_at, actions: r.actions || [] }; }
function isApprovalStepEligible(request, user) {
  if (request.required_role_code && !(user.roles || []).includes(request.required_role_code)) return false;
  if (request.required_permission_code) {
    try { checkPermission(user, request.required_permission_code); } catch (_) { return false; }
  }
  if (request.min_amount != null && (request.amount == null || Number(request.amount) < Number(request.min_amount))) return false;
  if (request.max_amount != null && request.amount != null && Number(request.amount) > Number(request.max_amount)) return false;
  return true;
}
async function listWorkflows(user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(`SELECT w.*, COALESCE(json_agg(json_build_object('stepNo',s.step_no,'nameAr',s.name_ar,'requiredRoleCode',s.required_role_code,'requiredPermissionCode',s.required_permission_code,'minAmount',s.min_amount,'maxAmount',s.max_amount) ORDER BY s.step_no) FILTER (WHERE s.id IS NOT NULL),'[]') steps FROM approval_workflows w LEFT JOIN approval_steps s ON s.workflow_id=w.id WHERE w.branch_id=$1 GROUP BY w.id ORDER BY w.name_ar`, [branchOf(user)]);
    return rows.map(mapWorkflow);
  });
}
async function createWorkflow(data, user) {
  requireDb();
  const code = String(data.code || '').trim().toUpperCase(); const nameAr = String(data.nameAr || '').trim();
  if (!/^[A-Z0-9_-]{2,80}$/.test(code) || !nameAr || !data.entityType || !Array.isArray(data.steps) || !data.steps.length) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات مسار الاعتماد غير مكتملة', 400);
  return withTransaction(async (client) => {
    const exists = await client.query('SELECT id FROM approval_workflows WHERE branch_id=$1 AND code=$2', [branchOf(user), code]);
    if (exists.rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'كود مسار الاعتماد مستخدم بالفعل', 409);
    const workflow = await client.query('INSERT INTO approval_workflows (branch_id,code,name_ar,entity_type,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *', [branchOf(user), code, nameAr, String(data.entityType), user.id]);
    for (const [index, step] of data.steps.entries()) {
      if (!step.nameAr || (!step.requiredRoleCode && !step.requiredPermissionCode)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كل مرحلة تحتاج دوراً أو صلاحية', 400);
      await client.query('INSERT INTO approval_steps (workflow_id,step_no,name_ar,required_role_code,required_permission_code,min_amount,max_amount) VALUES ($1,$2,$3,$4,$5,$6,$7)', [workflow.rows[0].id, index + 1, step.nameAr, step.requiredRoleCode || null, step.requiredPermissionCode || null, step.minAmount ?? null, step.maxAmount ?? null]);
    }
    await audit.record(client, { user, action: 'approval.workflow.create', entity: 'approval_workflow', entityId: workflow.rows[0].id, after: { code, entityType: data.entityType } });
    return (await listWorkflowById(client, workflow.rows[0].id));
  }, user);
}
async function listWorkflowById(client, id) {
  const { rows } = await client.query(`SELECT w.*, COALESCE(json_agg(json_build_object('stepNo',s.step_no,'nameAr',s.name_ar,'requiredRoleCode',s.required_role_code,'requiredPermissionCode',s.required_permission_code,'minAmount',s.min_amount,'maxAmount',s.max_amount) ORDER BY s.step_no) FILTER (WHERE s.id IS NOT NULL),'[]') steps FROM approval_workflows w LEFT JOIN approval_steps s ON s.workflow_id=w.id WHERE w.id=$1 GROUP BY w.id`, [id]);
  return rows[0] ? mapWorkflow(rows[0]) : null;
}
async function createRequest(data, user) {
  requireDb();
  if (!data.workflowCode || !data.entityType || data.entityId == null) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات طلب الاعتماد غير مكتملة', 400);
  return withTransaction(async (client) => {
    const wf = await client.query('SELECT * FROM approval_workflows WHERE branch_id=$1 AND code=$2 AND entity_type=$3 AND is_active=true', [branchOf(user), String(data.workflowCode).toUpperCase(), data.entityType]);
    if (!wf.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'مسار الاعتماد غير موجود', 404);
    const first = await client.query('SELECT step_no FROM approval_steps WHERE workflow_id=$1 ORDER BY step_no LIMIT 1', [wf.rows[0].id]);
    if (!first.rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'مسار الاعتماد بلا مراحل', 409);
    const dup = await client.query("SELECT id FROM approval_requests WHERE workflow_id=$1 AND entity_type=$2 AND entity_id=$3 AND status='pending'", [wf.rows[0].id, data.entityType, String(data.entityId)]);
    if (dup.rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'يوجد طلب اعتماد قيد المراجعة لنفس العملية', 409);
    const { rows } = await client.query('INSERT INTO approval_requests (workflow_id,entity_type,entity_id,requested_by,branch_id,amount,payload) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [wf.rows[0].id, data.entityType, String(data.entityId), user.id, branchOf(user), data.amount ?? null, JSON.stringify(data.payload || {})]);
    await audit.record(client, { user, action: 'approval.request.create', entity: 'approval_request', entityId: rows[0].id, after: { workflowCode: wf.rows[0].code, entityId: data.entityId } });
    return { ...mapRequest({ ...rows[0], workflow_code: wf.rows[0].code }), workflow: mapWorkflow(wf.rows[0]) };
  }, user);
}
async function listRequests(user, { status, limit = 100 } = {}) {
  requireDb();
  return withUserContext(user, async (client) => {
    const params = [branchOf(user), Math.min(Math.max(Number(limit) || 100, 1), 300)]; const where = ['r.branch_id=$1'];
    if (status) { params.push(status); where.push(`r.status=$${params.length}`); }
    const { rows } = await client.query(`SELECT r.*,w.code workflow_code,
      (SELECT s.required_role_code FROM approval_steps s WHERE s.workflow_id=r.workflow_id AND s.step_no=r.current_step_no) required_role_code,
      (SELECT s.required_permission_code FROM approval_steps s WHERE s.workflow_id=r.workflow_id AND s.step_no=r.current_step_no) required_permission_code,
      (SELECT s.min_amount FROM approval_steps s WHERE s.workflow_id=r.workflow_id AND s.step_no=r.current_step_no) min_amount,
      (SELECT s.max_amount FROM approval_steps s WHERE s.workflow_id=r.workflow_id AND s.step_no=r.current_step_no) max_amount,
      COALESCE(json_agg(json_build_object('stepNo',a.step_no,'actorId',a.actor_id,'action',a.action,'note',a.note,'createdAt',a.created_at) ORDER BY a.id) FILTER (WHERE a.id IS NOT NULL),'[]') actions
      FROM approval_requests r JOIN approval_workflows w ON w.id=r.workflow_id LEFT JOIN approval_actions a ON a.request_id=r.id
      WHERE ${where.join(' AND ')} GROUP BY r.id,w.code ORDER BY r.id DESC LIMIT $2`, params);
    let canManage = false;
    try { checkPermission(user, 'approval:manage'); canManage = true; } catch (_) { /* act-only users are filtered below */ }
    return rows.filter((row) => canManage || isApprovalStepEligible(row, user)).map(mapRequest);
  });
}
async function act(id, action, note, user, { ownerOnly = false } = {}) {
  requireDb(); if (!['approve','reject','return','cancel'].includes(action)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'إجراء اعتماد غير صالح', 400);
  return withTransaction(async (client) => {
    const req = await client.query('SELECT r.*,w.code workflow_code FROM approval_requests r JOIN approval_workflows w ON w.id=r.workflow_id WHERE r.id=$1 AND r.branch_id=$2 FOR UPDATE', [id, branchOf(user)]);
    const request = req.rows[0]; if (!request) throw new AppError(ErrorCodes.NOT_FOUND, 'طلب الاعتماد غير موجود', 404);
    if (request.status !== 'pending') throw new AppError(ErrorCodes.CONFLICT, 'طلب الاعتماد ليس قيد المراجعة', 409);
    if (ownerOnly && Number(request.requested_by) !== Number(user.id)) throw new AppError(ErrorCodes.FORBIDDEN, 'يلغي الطلب منشئه فقط', 403);
    if (Number(request.requested_by) === Number(user.id)) {
      if (action !== 'cancel') throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكن اعتماد الطلب بواسطة منشئه', 403);
      await client.query('INSERT INTO approval_actions (request_id,step_no,actor_id,action,note) VALUES ($1,$2,$3,$4,$5)', [id, request.current_step_no, user.id, 'cancel', note || null]);
      const { rows: own } = await client.query("UPDATE approval_requests SET status='cancelled',rejection_reason=$2,updated_at=NOW() WHERE id=$1 RETURNING *", [id, note || null]);
      await audit.record(client, { user, action: 'approval.cancel', entity: 'approval_request', entityId: id, after: { status: 'cancelled', by: 'requester' } });
      return mapRequest({ ...own[0], workflow_code: request.workflow_code, actions: [] });
    }
    const wfRow = await client.query('SELECT allow_same_actor_multiple_steps FROM approval_workflows WHERE id=$1', [request.workflow_id]);
    if (!wfRow.rows[0]?.allow_same_actor_multiple_steps) {
      const prior = await client.query("SELECT 1 FROM approval_actions WHERE request_id=$1 AND actor_id=$2 AND action='approve' LIMIT 1", [id, user.id]);
      if (prior.rows[0]) throw new AppError(ErrorCodes.FORBIDDEN, 'لا يعتمد الشخص نفسه أكثر من مرحلة في الطلب الواحد', 403);
    }
    const step = await client.query('SELECT * FROM approval_steps WHERE workflow_id=$1 AND step_no=$2', [request.workflow_id, request.current_step_no]);
    if (!step.rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'مرحلة الاعتماد الحالية غير موجودة', 409);
    const s = step.rows[0];
    if (s.min_amount != null && (request.amount == null || Number(request.amount) < Number(s.min_amount))) throw new AppError(ErrorCodes.FORBIDDEN, 'المبلغ لا يطابق حد هذه المرحلة', 403);
    if (s.max_amount != null && request.amount != null && Number(request.amount) > Number(s.max_amount)) throw new AppError(ErrorCodes.FORBIDDEN, 'المبلغ يتجاوز حد هذه المرحلة', 403);
    if (s.required_role_code && !(user.roles || []).includes(s.required_role_code)) throw new AppError(ErrorCodes.FORBIDDEN, 'الدور الحالي لا يعتمد هذه المرحلة', 403);
    if (s.required_permission_code) { try { checkPermission(user, s.required_permission_code); } catch (_) { throw new AppError(ErrorCodes.FORBIDDEN, 'الصلاحية الحالية لا تعتمد هذه المرحلة', 403); } }
    await client.query('INSERT INTO approval_actions (request_id,step_no,actor_id,action,note) VALUES ($1,$2,$3,$4,$5)', [id, request.current_step_no, user.id, action, note || null]);
    let status = request.status; let nextStep = request.current_step_no; let rejectionReason = null;
    if (action === 'approve') {
      const next = await client.query('SELECT step_no FROM approval_steps WHERE workflow_id=$1 AND step_no>$2 ORDER BY step_no LIMIT 1', [request.workflow_id, request.current_step_no]);
      if (next.rows[0]) nextStep = next.rows[0].step_no; else status = 'approved';
      if (status === 'approved') {
        const handler = handlers.get(request.entity_type);
        if (handler) await handler(client, { ...request, amount: request.amount, payload: request.payload }, user);
      }
    } else { status = action === 'reject' ? 'rejected' : action === 'return' ? 'returned' : 'cancelled'; rejectionReason = note || null; }
    const { rows } = await client.query('UPDATE approval_requests SET status=$2::varchar,current_step_no=$3,rejection_reason=$4,executed_at=CASE WHEN $2::varchar=\'approved\' THEN NOW() ELSE executed_at END,updated_at=NOW() WHERE id=$1 RETURNING *', [id, status, nextStep, rejectionReason]);
    await audit.record(client, { user, action: `approval.${action}`, entity: 'approval_request', entityId: id, after: { status, currentStepNo: nextStep, note: note || null } });
    return mapRequest({ ...rows[0], workflow_code: request.workflow_code, actions: [] });
  }, user);
}
async function resubmit(id, data, user) {
  requireDb();
  return withTransaction(async (client) => {
    const req = await client.query('SELECT r.*,w.code workflow_code FROM approval_requests r JOIN approval_workflows w ON w.id=r.workflow_id WHERE r.id=$1 AND r.branch_id=$2 FOR UPDATE', [id, branchOf(user)]);
    const request = req.rows[0]; if (!request) throw new AppError(ErrorCodes.NOT_FOUND, 'طلب الاعتماد غير موجود', 404);
    if (Number(request.requested_by) !== Number(user.id)) throw new AppError(ErrorCodes.FORBIDDEN, 'يعيد تقديم الطلب منشئه فقط', 403);
    if (request.status !== 'returned') throw new AppError(ErrorCodes.CONFLICT, 'يُعاد تقديم الطلبات المُعادة للتعديل فقط', 409);
    const { rows } = await client.query("UPDATE approval_requests SET status='pending',current_step_no=1,rejection_reason=NULL,amount=COALESCE($2,amount),payload=COALESCE($3::jsonb,payload),resubmit_count=resubmit_count+1,updated_at=NOW() WHERE id=$1 RETURNING *", [id, data?.amount ?? null, data?.payload ? JSON.stringify(data.payload) : null]);
    await client.query('DELETE FROM approval_actions WHERE request_id=$1 AND action=$2', [id, 'approve']);
    await audit.record(client, { user, action: 'approval.resubmit', entity: 'approval_request', entityId: id, after: { resubmitCount: rows[0].resubmit_count } });
    return mapRequest({ ...rows[0], workflow_code: request.workflow_code, actions: [] });
  }, user);
}
module.exports = { listWorkflows, createWorkflow, createRequest, listRequests, act, resubmit, registerHandler, isApprovalStepEligible };
