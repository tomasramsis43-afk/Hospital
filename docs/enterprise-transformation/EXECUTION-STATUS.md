# Enterprise Transformation — Execution Status

Last updated: 2026-12-05

## Release state

- Production branch: `main`
- Current production commit: `fe82a8e6bea8e8ee34f0df218dee1da4c8ac6a27`
- Render service: `hospital-system-api`
- Last observed Render deploy: `dep-dc9v8368bjmc738mfvog` — `live`
- Health check path: `/health`
- PR #13 (P0 production startup, secrets and ledger hardening): merged.
- PR #14 (P1 authorization and data-isolation hardening): open; not merged or deployed.
- No production database migration has been run for PR #14.

## Verified baseline

- Initial repository inventory: 211 tracked blobs; tree was not truncated.
- API route declarations: 186.
- Frontend screen entry points: 24.
- Database migration inventory: 30 SQL migration files; duplicate prefix `0026` exists in historical files. Do not rename migrations already applied. New migrations must use a unique prefix.
- PR #13 added production demo-seed/mock-DB/secrets guards, TLS certificate verification, required journal failure propagation, audit documentation and regression tests.
- Render logs after the deployment show PostgreSQL and Redis connected, schema up to date, and the HTTP server listening.
- The Render service still has a legacy Start Command that invokes `seed-demo.js`; the script now safely exits without seeding in production. The repository Blueprint's start command no longer includes demo seeding.

## P1 work in PR #14

| ID | Priority | Area | Work | Status |
|---|---|---|---|---|
| QA-002 | P1 | CI | Update the production demo-seed regression test to assert safe no-op behavior | VERIFIED on CI run 47514547993 |
| DB-004 | P1 | RLS context | Apply transaction-local user/branch settings inside a transaction and clear them before pooled connection reuse | IMPLEMENTED; CI passed on commit ef6324d |
| SEC-003 | P1 | Patient IDOR | Explicit branch scope for patient search, detail, registration duplicate checks, card, timeline and merge | IMPLEMENTED; PostgreSQL integration test passed |
| SEC-004 | P1 | Patient merge | Require source and target patients to belong to the actor's branch unless super_admin | IMPLEMENTED; latest test pending |
| SEC-005 | P1 | Public booking | Validate public online appointment input and rate-limit requests by IP | IMPLEMENTED; positive/negative integration tests passed |\n| SEC-006 | P1 | Visits/EMR IDOR | Scope visit lookup, patient/visit notes, orders, encounters and attachment creation to the authenticated branch | IMPLEMENTED; cross-branch negative tests passed on CI run 47514872640 |
| SEC-002 | P1 | Route/RBAC | Complete per-route and per-resource authorization audit | IN_PROGRESS |
| DB-003 | P1 | RLS/schema | Verify every sensitive query and the actual production DB role; resolve fail-open policies safely | IN_PROGRESS |

## Security findings still open

1. Several RLS policies include a permissive clause for a missing `app.branch_id`. Direct pool queries that do not run inside `withTransaction` or `withUserContext` can therefore fail to receive transaction-local context. Do not remove that fallback globally until all affected query paths have explicit scope and tests.
2. The actual Neon database role used by Render has not been independently verified as a non-owner/non-superuser. RLS must not be assumed to protect production until that is proven.
3. Additional IDOR review remains for lab, radiology, admissions, surgery, reports, pharmacy, inventory, HR and user administration. Visit and EMR read/attachment paths were hardened in PR #14, but this is not a full-module security sign-off.
4. Public online booking stores the optional national ID in a plaintext column in the current schema. A separate encryption/backfill plan is required before changing that data model.
5. The public booking endpoint now has input validation and per-IP rate limiting; CAPTCHA/abuse monitoring and retention policy remain future controls.

## CI state

- CI run `47514547993` passed all steps: install, npm audit, PostgreSQL migrations and tests (52/52).
- That run predates the latest small regex/test/merge-scope commits. A new CI run for the current PR head is required before merge.
- Earlier failed runs on intermediate commits were caused by an outdated seed test expectation and a missing helper import; both were corrected. Do not treat those intermediate failures as the current result.

## Safety gates

- Do not merge PR #14 or trigger its production deployment until CI passes on the latest head and the security review is complete.
- Do not run ad-hoc SQL against production.
- Do not modify or rename applied migration files.
- Keep production demo seeding disabled.
- Production release remains subject to explicit approval.

## Next actions

1. Verify the latest PR #14 CI run after the most recent commit.
2. Continue route-by-route IDOR and branch-isolation review for clinical, pharmacy, inventory, HR and finance modules.
3. Inventory direct `getPool().query` calls against RLS-protected tables and add explicit branch scope or transaction context.
4. Confirm the Render Neon role without exposing credentials.
5. Design a safe migration/backfill for plaintext online-booking national IDs and document retention.
6. Add clinical and financial end-to-end negative tests, then request review before merge.
