# SYSTEM_AUDIT — Hospital Codebase

**Date:** 2026-12-05  
**Scope:** Repository `Hospital` (Node/Express + PostgreSQL + Vanilla JS web)

## Stack (verified)
- Backend: Express modular monolith under `apps/server`
- DB: PostgreSQL, 25 ordered SQL migrations, RLS on sensitive tables
- Auth: JWT + Argon2id + optional TOTP; RBAC in `packages/shared/roles.js`
- Frontend: static HTML screens under `apps/web/screens` + shared `api.js` / `nav.js`
- Patterns present: `withTransaction`, outbox events, idempotency keys, audit log

## Architecture assessment
This is **not** an empty UI shell. Core domains (patients, visits, invoices, shifts, payments, ledger, lab, pharmacy, contracts) have real services and routes.

It is also **not** a finished commercial HIS. Gaps are mainly:
1. Cross-module automation incomplete (some paths require manual steps)
2. Frontend historically showed all modules to every role (fixed in nav role filter)
3. Dashboard previously showed static KPI text
4. Seed was users-only; services now seeded on deploy
5. Some screens are thinner than backend capability

## Strengths already in code
- Invoice workflow states: `sent → approved/returned → partial/paid`
- Cashier shift open/close required for payment
- Ledger + journal posting on payment
- Reception can bill by `patientId` (auto visit)
- Role permissions enforced on API (`requirePermission`)
- Financial tests exist under `apps/server/test/`

## Critical product risks
| Risk | Impact |
|------|--------|
| Deploy without migrate+seed | Empty services → no invoices |
| Same user creates+approves invoice | SoD conflict |
| Opening forbidden URL | Was possible; nav now redirects |
| No automated E2E in CI without DB | Regressions slip |

## Honest completion estimate (acceptance-based)
- Registration + visit + invoice + cashier collect: **~70% operational** after recent fixes  
- Full clinical closed loop (order→result→bill auto): **~40%**  
- Insurance claims end-to-end: **partial (schema + services)**  
- HR/payroll: **not a real subsystem**  
- Overall HIS product: **prototype-to-early operational**, not finished ERP
