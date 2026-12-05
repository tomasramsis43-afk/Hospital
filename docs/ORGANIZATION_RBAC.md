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

## Verification

JavaScript syntax checks and `git diff --check` pass. Full integration tests still require a PostgreSQL database with migrations applied; this environment did not have PostgreSQL or Docker available, so no database test result is claimed here.

## Remaining work

This slice does not yet migrate every existing route to record-level medical scope, implement the full configurable approval workflow, add break-glass workflow UI, or replace the legacy role array. Those should be implemented as subsequent migrations with real PostgreSQL and browser E2E coverage.
