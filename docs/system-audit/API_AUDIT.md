# API_AUDIT

~170 route registrations in `apps/server/src/app.js`.

## Core financial routes
| Method | Path | Permission |
|--------|------|------------|
| POST | /invoices | invoice:create |
| GET | /invoices | invoice:read |
| POST | /invoices/:id/approve | invoice:approve |
| POST | /invoices/:id/return | invoice:approve |
| POST | /invoices/:id/pay | invoice:pay |
| POST | /shifts/open | shift:open |
| POST | /shifts/:id/close | shift:close |

## AuthZ
`requirePermission` / `requireAnyPermission` on routes. `super_admin` bypasses via `hasPermission`.

## Gaps
- Some list endpoints historically used pool without RLS session (mitigated for invoices/services/visits)
- Frontend rarely pre-checks permissions beyond nav filter
