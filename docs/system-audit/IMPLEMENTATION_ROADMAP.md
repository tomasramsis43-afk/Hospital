# IMPLEMENTATION_ROADMAP (execution order)

## Phase A — Audit ✅
## Phase B/C — Core infra ✅
- RLS session on reads, role nav, mandatory seed, branch context, billing pipeline debug

## Phase D — Reception ✅
- Unified desk, patientId billing, check-in/cancel appointments, resend returned, cancel-request

## Phase E — Financial ✅ (core path live)
1. Invoice appears in cashier sent ✅ (confirmed by user 2026-12-05)
2. Dashboard live reports API ✅
3. E2E test scaffold 1000/400/600 ✅
4. Shift collection totals on cashier UI ✅
5. Overpay rejection test ✅
6. Formal AR on issue — deferred (cash-basis on payment remains)

## Phase F — Clinical linkage 🔄
- routeAfterPayment → clinic queue + lab/radiology orders ✅ code
- Lab worklist paid filter ✅
- Doctor waiting sort ✅
- Live verification after full payment — next manual check

## Phase G+ — Insurance, HR, equipment
- Incremental after F verified live

## Next concrete steps
1. User: approve + partial pay + full pay on live Render
2. Confirm doctor/lab after full pay
3. Insurance claim settlement UI depth
4. Button audit pass on remaining screens
