# API Audit — Initial Route Inventory
Date: 2026-12-05
Source inspected: apps/server/src/app.js

## Measured inventory
The router contains 186 explicit route declarations. Routes are grouped in one large app.js router and mounted under /api and /api/v1 according to the source header. This is a static declaration count, not proof that each route works.

| Route group | Declared routes |
|---|---:|
| auth | 7 |
| debug | 1 |
| users | 7 |
| roles | 1 |
| patients | 11 |
| visits | 8 |
| emr | 4 |
| orders | 3 |
| lab | 5 |
| radiology | 3 |
| beds | 2 |
| admissions | 6 |
| or | 4 |
| surgeries | 8 |
| cssd | 3 |
| er | 6 |
| appointments | 8 |
| invoices | 14 |
| payments | 1 |
| shifts | 4 |
| clinics | 1 |
| services | 4 |
| settings | 2 |
| hr | 10 |
| accounting | 9 |
| pharmacy | 18 |
| inventory | 4 |
| contracts | 8 |
| equipment | 6 |
| quality | 6 |
| blood | 5 |
| audit | 1 |
| reports | 6 |
| **Total** | **186** |

## Structural observations
- Routes are centralized in one large Express router rather than separate module routers.
- Authentication, validation, RBAC and idempotency middleware are present and used on inspected routes.
- Service modules exist for most domains.
- Static route declarations do not establish UI wiring, authorization correctness, tenant isolation or successful persistence.

## Required next audit
For every route record method/path, auth requirement, permission, validator, service method, table(s), branch/ownership scope, idempotency requirement, audit event, response shape and integration test. Add negative authorization tests and a route coverage report. Do not mark endpoints VERIFIED until request-to-database behavior is tested.
