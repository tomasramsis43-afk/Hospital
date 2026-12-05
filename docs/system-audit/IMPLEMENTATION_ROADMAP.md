# IMPLEMENTATION_ROADMAP (execution order)

## Phase A — Audit ✅ (this folder)
## Phase B/C — Core infra (ongoing)
- RLS session on reads ✅
- Role-based nav ✅
- Mandatory seed ✅

## Phase D — Reception ✅ partial
- Unified desk + patientId billing ✅

## Phase E — Financial (priority now)
1. Wire dashboard to live reports API
2. E2E test: invoice 1000, pay 400, pay 600
3. Verify ledger lines and shift totals
4. Formal AR on issue (optional enhancement)

## Phase F — Clinical linkage
- Verify lab lists paid auto-orders
- Doctor queue after clinic payment

## Phase G+ — Insurance, HR, equipment depth
- Incremental; do not block financial core

## Definition of done for core
Automated test green for financial scenario + manual checklist on deployed instance
