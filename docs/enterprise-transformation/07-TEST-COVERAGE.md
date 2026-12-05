# Test Coverage — Initial Pass
Date: 2026-12-05

## Test files found
- apps/server/test/api.test.js
- apps/server/test/deployment-safety.test.js (added on this branch: production mock DB guard, production/demo seed guard, journal failure propagation)
- apps/server/test/financial-workflow.test.js
- apps/server/test/inventory-contracts-quality.test.js
- apps/server/test/pharmacy-accounting.test.js
- apps/server/test/security.test.js

## CI workflow
.github/workflows/ci.yml provisions PostgreSQL 16, runs npm ci, npm audit --audit-level=high, npm run db:migrate and npm test. PR #13 CI run 47513631741 completed successfully. Steps passed: npm ci, npm audit --audit-level=high, npm run db:migrate against PostgreSQL 16, and npm test.

## Important test limitations
- Financial workflow tests explicitly skip when the database is mock or no real DATABASE_URL is available.
- Unit/security tests do not establish full clinical or finance workflow acceptance.
- No browser E2E framework or load-test job was found in the initial tree inventory.
- Backup restore tests and disaster-recovery evidence are not established.

## Acceptance gaps
Create isolated DB fixtures and assert all 8 requested workflows, cross-branch authorization, role separation, rollback on failed journal posting, concurrent appointment booking, concurrent stock issue, and backup restore. CI must fail if required integration tests are skipped.


## Recorded CI evidence
- Workflow run: https://github.com/tomasramsis43-afk/Hospital/actions/runs/47513631741
- Pull request: https://github.com/tomasramsis43-afk/Hospital/pull/13
- Conclusion: success
- Scope: current automated test suite and migration chain only; not a full clinical safety, penetration, load, or disaster-recovery certification.
