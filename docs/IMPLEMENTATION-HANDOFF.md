# Hospital implementation handoff

Last updated: 2026-12-03
Working branch: `feature/reception-treasury-workflow`
Base branch: `main`

## Non-negotiable workflow decisions (owner-confirmed)

1. There is ONE collection point: Treasury (`الخزينة`). Do not create or retain a separate cashier role, screen, queue, or workflow.
2. Reception creates the visit/service charge request and routes it to Treasury. Reception chooses the service/doctor/department and applies only an active management-configured discount rule within its limits.
3. Management owns service catalog prices and discount policies. The server calculates and snapshots the amounts; the browser must never be trusted to submit authoritative prices, discount values, or totals.
4. Treasury is collection-only: it can view the immutable request, collect the due amount (full or partial only if allowed by policy), select the actual payment method, and issue a receipt. It cannot set/change service price, service, discount, or invoice total.
5. Reception may request receipt cancellation with a mandatory reason. The receipt remains valid until an authorized Treasury supervisor/finance approver explicitly approves. Treasury may approve or reject; both outcomes are audited. Never delete or rewrite issued receipts/payments.
6. Clinical department handoff occurs only after the configured payment/authorization condition is satisfied; emergency exceptions must be explicit and audited, not silently bypass billing.
7. Preserve Arabic-first RTL and English LTR, both light and dark themes, existing modular architecture, append-only ledger, idempotency, audit log and transactional outbox.

## Repository baseline inspected

- Node.js >=20, Express, PostgreSQL, modular monolith, Vanilla JS frontend.
- Existing migration chain: 0001_init.sql through 0004_finance.sql.
- Existing API already has patient, visit, appointment, invoice/payment, refund/void, and shift foundations.
- Existing `apps/web/screens/cashier/index.html` is a static demo with hard-coded patients/amounts and a fake alert; it is not production-ready.
- Existing billing `createInvoice({visitId, items})` accepts client-supplied descriptions and amounts. This is incompatible with the owner-confirmed pricing boundary and must be replaced with server-side service-catalog pricing.
- Existing roles include CASHIER and CASHIER_SUPERVISOR. They must be migrated/deprecated in favor of Treasury roles/permissions without breaking existing user records or accidentally granting wider access.
- README says several modules/screens are still prototypes and not connected to APIs.
- The PDF plan exists at repository root as `خطة نظام المستشفى التخصصي.pdf`; its binary content could not be extracted through the current GitHub text-file reader. Do not claim the PDF has been fully reviewed until its pages are actually inspected. Continue to use the plan when an accessible PDF reader is available.

## Implementation sequence

- [ ] P0: establish this handoff and keep it updated in every implementation commit.
- [ ] P1: database-backed service catalog, management-controlled prices, discount policies, reception billing request, immutable price/discount snapshots.
- [ ] P2: treasury-only collection UI/API, shifts, payment methods, receipt printing, partial payment policy, idempotent payment.
- [ ] P3: reception cancellation request and Treasury approval/rejection; immutable receipt/payment history and ledger reversals.
- [ ] P4: authorization/role migration, audit coverage, branch isolation, concurrency and abuse tests.
- [ ] P5: connect screens for appointments, doctor, lab, radiology, emergency, inpatient, surgery, inventory, reports and remaining modules according to the plan.
- [ ] P6: responsive Arabic/English UI, dark/light themes, accessibility and performance.
- [ ] P7: migrations on clean and existing databases, full tests, CI, deployment/health verification and final gap report.

## Verification policy

- Never report a test as passed unless it was run and its result observed.
- Never deploy production migrations without backup/rollback strategy.
- Do not use real patient data in tests; use synthetic fixtures.
- No clinical decision support or medical calculations may be treated as validated without qualified clinical review.
- Keep secrets out of source control and logs.
- Update this file with commit SHA, exact files changed, tests run, results, and next task after each coherent milestone.

## Work log

### 2026-12-03 — Initial inspection
- Created isolated feature branch from main.
- Inspected repository tree, README, project rules, skill index, core app routing, billing/cashier services, finance schema, role catalog, reception/cashier screens, and integration tests.
- Identified critical mismatch: demo cashier UI and client-controlled invoice item prices conflict with owner-confirmed Treasury-only collection and management-controlled prices.
- Next: implement server-owned service catalog/discount snapshots and Treasury approval workflow; first inspect remaining validation, route, and migration constraints before coding.
