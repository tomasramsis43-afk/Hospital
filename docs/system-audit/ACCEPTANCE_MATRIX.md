# ACCEPTANCE_MATRIX (core financial)

| Criterion | Status | Evidence |
|-----------|--------|----------|
| Create patient | ✅ code | POST /patients |
| Create bill with services | ✅ code | POST /invoices patientId |
| Appears in cashier sent | ✅ code | GET /invoices?status=sent |
| Approve | ✅ code | POST /invoices/:id/approve |
| Pay partial | ✅ code | pay updates partial + remaining |
| Pay remainder → paid | ✅ code | status paid |
| Ledger entry on pay | ✅ code | ledger.postEntry |
| Role nav isolation | ✅ code | nav.js filter |
| Services always seeded | ✅ code | seed-demo.js |
| Dashboard live numbers | ✅ code | /reports/kpis + /reports/dashboard |
| Automated E2E 1000/400/600 | ✅ test added | financial-workflow.test.js (needs DATABASE_URL) |
| Full clinical auto-loop verified live | ⚠️ needs DB run | |

| Lab worklist after pay | ✅ code | getWorklist + routeAfterPayment |
| Doctor queue after clinic pay | ✅ code | visits.queue_status=waiting |

| Call next from doctor | ✅ code | POST /visits/queue/call-next |
| Complete visit | ✅ code | POST /visits/:id/complete |
