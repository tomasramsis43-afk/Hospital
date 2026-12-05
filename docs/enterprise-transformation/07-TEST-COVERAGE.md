# Test Coverage — Initial Pass
Date: 2026-12-05

## Test files found
- apps/server/test/api.test.js
- apps/server/test/deployment-safety.test.js (added on this branch)
- apps/server/test/financial-workflow.test.js
- apps/server/test/inventory-contracts-quality.test.js
- apps/server/test/pharmacy-accounting.test.js
- apps/server/test/security.test.js

## CI workflow
.github/workflows/ci.yml provisions PostgreSQL 16, runs npm ci, npm audit --audit-level=high, npm run db:migrate and npm test. The pull request for this branch triggered CI. Latest status must be read from the PR checks; this document does not assume success.

## Important test limitations
- Financial workflow tests explicitly skip when the database is mock or no real DATABASE_URL is available.
- Unit/security tests do not establish full clinical or finance workflow acceptance.
- No browser E2E framework or load-test job was found in the initial tree inventory.
- Backup restore tests and disaster-recovery evidence are not established.

## Acceptance gaps
Create isolated DB fixtures and assert all 8 requested workflows, cross-branch authorization, role separation, rollback on failed journal posting, concurrent appointment booking, concurrent stock issue, and backup restore. CI must fail if required integration tests are skipped.
