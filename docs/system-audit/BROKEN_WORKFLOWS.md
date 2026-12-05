# BROKEN_WORKFLOWS (observed / residual)

## Fixed recently
1. Reception → cashier: invoice vanished — RLS session + list filters + patientId create
2. Sidebar showed all departments to cashier — role-filtered nav
3. Services empty after deploy — mandatory seed catalog
4. Accounting panels overlapping — nested grid CSS
5. Sidebar not scrollable — overflow on nav

## Still weak / incomplete
1. **Dashboard KPIs** were hardcoded (`65k`) — must load `/api/reports/dashboard`
2. **Doctor queue after pay** — routing implemented on full pay; needs live verification with DB
3. **Lab auto-order from paid invoice** — created in `routeAfterPayment`; lab UI must list `paid` orders
4. **Partial payment AR clarity** — system tracks invoice remaining; formal AR journal on *issue* not always posted
5. **SoD** — creator cannot approve own invoice (by design); confuses single-user testing
6. **Equipment module** — thin relative to other domains
7. **No CI proof** without DATABASE_URL in environment

## Required happy path (acceptance)
Patient → services bill → sent → cashier approve → pay 400 → remaining 600 → pay 600 → paid → clinic queue / lab orders → reports move
