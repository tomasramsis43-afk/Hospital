# Executive Audit — Hospital
Date: 2026-12-05 | Base: 2fb1d55e0cd10dd14b0c30571f26daa1c127ba66

## Scope actually inspected
Repository tree (211 blobs, not truncated), package/CI/Render/Docker/environment configuration, backend bootstrap/app/config, database pool, auth/RBAC/idempotency/audit/logger/error middleware, ledger service, migration runner, demo seed, auth bootstrap, existing audit docs and representative security/financial tests. All migration filenames were enumerated.

This is an initial source audit, not a claim that every route, screen, SQL statement or button has been individually tested. Remaining work is tracked in EXECUTION-STATUS.md.

## Verified architecture
- Node.js 20+ CommonJS modular monolith; Express API in apps/server.
- PostgreSQL via pg; optional Redis and Socket.IO.
- Static HTML/vanilla JS frontend in apps/web; Arabic and English dictionaries.
- 30 SQL migration files with numeric prefixes 0001–0029; prefix 0026 occurs twice.
- Domain services and screens cover patients, appointments, billing, accounting, EMR, lab, radiology, pharmacy, inpatient, ER, surgery, inventory, HR, contracts, quality, equipment and reports.
- GitHub Actions runs npm ci, npm audit, migrations and node:test against PostgreSQL 16.

## High-priority findings
1. Render startCommand currently runs migrations and demo seeding with both failures ignored using shell || true. Failed migrations can be followed by application startup.
2. Render Blueprint contains a literal ADMIN_PASSWORD default.
3. Render and Docker startup invoke seed-demo.js. That script creates fixed demo accounts and demo catalogue/stock/bed data.
4. Production start scripts also invoke demo seeding; demo provisioning is not separated from production bootstrap.
5. ledger.service.js postEntry catches and suppresses all errors while mirroring legacy entries into formal journal tables. A payment may appear successful without the formal journal entry.
6. Two migration files share numeric prefix 0026. The runner records full filenames, so this is not a primary-key collision, but it is operationally ambiguous.
7. Existing audit docs claim 25 migrations while the current tree contains 30; the database audit recommends seed-on-boot.
8. Some real-DB financial tests skip when DATABASE_URL is absent. A green run alone is not proof of end-to-end finance correctness.

## Priorities
P0: production startup/secrets, demo data isolation, financial journal atomicity.
P1: migration/schema audit, real PostgreSQL CI acceptance tests, route-level authorization.
P2: module completeness, bilingual UI, accessibility and performance.
P3/P4: design refinement, analytics and optional integrations.

## Not verified
No claim about production DB state, actual Render deployment, backup restore, DICOM/HL7/FHIR, NPHIES/ZATCA certification, load capacity or clinical certification.
