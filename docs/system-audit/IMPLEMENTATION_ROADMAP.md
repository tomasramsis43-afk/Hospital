# IMPLEMENTATION_ROADMAP

## Completed
- A Audit, B/C infra, D reception, E financial core (live transfer confirmed)
- F clinical queue ops (call-next, complete visit, post-pay routing)
- G partial: insurance patient_share collection + reception contract badge + claims APIs/UI already present

## Insurance rules now
- When patient has active contract, invoice stores company_share / patient_share
- Cashier collects only patient remaining (not company portion)
- Monthly claims generated from contracts screen

## Still open
- HR/payroll
- Exhaustive button audit
- Live verification of doctor/lab after full pay
- Load testing
