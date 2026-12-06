# MODULE_STATUS

Legend: ✅ working core | ⚠️ partial | ❌ missing/broken | 🧪 tests exist

| Module | UI | API | Persists | Cross-link | RBAC API | Notes |
|--------|----|-----|----------|------------|---------|-------|
| Auth/Login | ✅ | ✅ | ✅ | — | ✅ | Argon2id, lockout, 2FA |
| Patients | ✅ | ✅ | ✅ | visits/invoices | ✅ | search, merge |
| Reception desk | ✅ | ✅ | ✅ | cashier | ✅ | redesigned unified desk |
| Visits/Queue | ⚠️ | ✅ | ✅ | doctor | ✅ | doctor queue UI depends on open visits |
| Appointments | ⚠️ | ✅ | ✅ | reception | ✅ | online booking decide |
| Services/Prices | ✅ | ✅ | ✅ | billing | ✅ | seed + admin UI |
| Billing/Invoices | ✅ | ✅ | ✅ | cashier/ledger | ✅ | sent on create |
| Cashier/Shifts | ✅ | ✅ | ✅ | billing | ✅ | approve+pay |
| Ledger/Accounting | ⚠️ | ✅ | ✅ | payments | ✅ | UI layout fixed; needs ops training |
| EMR/Doctor | ⚠️ | ✅ | ✅ | orders | ✅ | notes+orders |
| Lab | ⚠️ | ✅ | ✅ | clinical_orders | ✅ | payment gate on samples |
| Radiology | ⚠️ | ✅ | ✅ | orders | ✅ | parallel to lab |
| Pharmacy | ⚠️ | ✅ | ✅ | inventory | 🧪 | FEFO paths in code |
| Inventory | ⚠️ | ✅ | ✅ | pharmacy | ✅ | |
| Inpatient/Ward | ⚠️ | ✅ | ✅ | beds | ✅ | |
| ER | ⚠️ | ✅ | ✅ | tickets | ✅ | |
| Surgery/OR/CSSD | ⚠️ | ✅ | ✅ | | ✅ | |
| Contracts/Insurance | ⚠️ | ✅ | ✅ | invoice shares | ✅ | |
| Blood bank | ⚠️ | ✅ | ✅ | | ✅ | |
| Quality | ⚠️ | ✅ | ✅ | | ✅ | |
| Reports/Dashboard | ⚠️ | ✅ | ✅ | | ✅ | UI was static; wire to API |
| Settings/Users | ✅ | ✅ | ✅ | roles | ✅ | |
| Equipment | ⚠️ | ⚠️ | ⚠️ | | ⚠️ | thin |
| HR/Payroll | ⚠️ | ✅ | ✅ | accounting | ✅ | employees, attendance, payroll with Egyptian insurance and income tax (0038), journal on approve and pay 🧪 |
