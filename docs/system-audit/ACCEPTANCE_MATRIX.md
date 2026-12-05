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
| Dashboard live numbers | 🔧 in progress | wire /reports/dashboard |
| Automated E2E 1000/400/600 | 🔧 in progress | test file |
| Full clinical auto-loop verified live | ⚠️ needs DB run | |
