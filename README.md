# Hospital System

Arabic-language hospital management system: reception, cashier/treasury, clinics, EMR, lab and radiology,
pharmacy, inpatient, emergency, surgery, HR and payroll, accounting, suppliers and administrative operations.

- **Server:** Node.js 20+ / Express, PostgreSQL (row-level security per branch), Socket.IO — `apps/server`
- **Screens:** React + Vite build served at `/screens/<name>/` — `apps/web-react` (shared shell in `apps/web`)
- **Roles and permissions:** `packages/shared/roles.js`

## Run locally

```
cp .env.example .env      # fill DATABASE_URL, JWT_SECRET, FIELD_ENCRYPTION_KEY, ADMIN_PASSWORD
npm ci
npm run db:migrate
npm run build:web
npm start
```

## Test

```
npm test                  # server tests, need an empty migrated PostgreSQL in DATABASE_URL
npm run typecheck:web && npm run lint:web && npm run test:web
```

## Mobile app for doctors and nurses

`apps/mobile-android/` is a native Android app (Kotlin, Jetpack Compose) that signs in to this same
server and uses its `/api`. Build and setup: `apps/mobile-android/README.md`.

## More

`docs/` — backups (`BACKUP.md`), moving the server to another machine, Render gateway, security checklist,
organization RBAC, cash box, doctor statement and the rest of the module notes.
Never rename an applied migration in `apps/server/src/db/migrations`: it would run again.
