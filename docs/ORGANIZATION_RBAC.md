# Organization and RBAC foundation

This change adds the first production-safe slice of the hospital staff and authorization plan without replacing the existing `users.roles` compatibility model.

## Database

Migration `0034_organization_rbac_assignments.sql` adds:

- `departments` with parent hierarchy, active state, and single-hospital branch scope.
- `job_titles` catalog.
- `role_catalog`, `permission_catalog`, and `role_permissions` for dynamic authorization data.
- `user_role_assignments` with start/end dates, status, assigning and approving users.
- `user_department_assignments` with primary department, dates, and status.
- `employee_assignments` for employee job title, shift, supervisor, and department assignment.
- `temporary_permissions` with expiry, reason, grantor, and revocation fields.

The migration seeds the departments and core role/permission catalog. It is additive and does not remove or rewrite the legacy `users.roles` array.

## API

All routes require authentication and one of `user:manage`, `hr:manage`, or `department:manage`:

- `GET /api/organization/departments`
- `POST /api/organization/departments`
- `GET /api/organization/roles`
- `GET /api/organization/assignments`
- `POST /api/organization/assignments`
- `POST /api/organization/assignments/:id/end`

The service enforces department scope on the server. System-wide roles may manage the organization; department supervisors may manage only users assigned to the same active department. Department creation is restricted to system-wide roles.

## Approvals and break-glass

Migration `0035_approval_and_break_glass.sql` adds configurable workflow definitions, ordered approval steps, requests, actions, and medical break-glass events. The approval API prevents self-approval, enforces the current step, checks role or permission requirements, and advances only to the next configured step. The break-glass API is restricted to clinical roles, requires a reason, records the patient and data scope in both access and audit logs, and supports later review by audit-authorized staff.

The approval inbox also filters pending requests by the current step's required role/permission and amount bounds. Users with `approval:manage` can review the full branch queue; action-only users see only requests they are eligible to act on.

Additional routes are available under `/api/approvals/*`, `/api/patients/:id/break-glass`, and `/api/break-glass/events`.

## Verification

The EMR service now applies record-level clinical scope to notes, encounters, orders, and attachments. Doctors are limited to patients linked to their assigned visits; nurses are limited to active inpatient care; laboratory and radiology technicians can view only their own order type through the worklist/order endpoint; and active, unexpired break-glass events are the only exception. General management and diagnostic technicians do not receive full-EMR read permission.

JavaScript syntax checks, `git diff --check`, and the focused RBAC suite pass (6 tests). Full integration tests still require a PostgreSQL database with migrations applied; this environment did not have PostgreSQL or Docker available, so no database test result is claimed here.

## Remaining work

This slice does not yet migrate every existing clinical route to record-level medical scope, connect every billing and procurement operation to a configured workflow, or replace the legacy role array. Those should be implemented as subsequent migrations with real PostgreSQL and browser E2E coverage.
