# DATABASE_AUDIT

## Migrations
25 files `0001`…`0025` covering patients, visits, invoices, payments, shifts, ledger/journal, lab, radiology, inpatient, ER, surgery, inventory, pharmacy, contracts, quality, blood bank.

## Integrity patterns present
- Sequences for MRN, visit, invoice numbers
- NUMERIC money fields (not JS floats for totals in SQL)
- Append-only triggers on some audit/history tables
- RLS policies with `app.branch_id` / `app.roles`
- Invoice `version` for optimistic concurrency (If-Match)

## Risks
- FORCE RLS depends on DB role; session vars must be set (now via `withUserContext`)
- Partial environments without all migrations → journal post try/catch swallows errors
- Seed must not wipe production prices (idempotent upsert by code)

## Recommendation
Always: `init-schema.js` then `seed-demo.js` on boot (now in Docker/Render commands)
