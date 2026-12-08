# Security checklist (18 points) — status

| # | Item | Status | Notes |
|---|------|--------|-------|
| 1 | Hide API keys | OK | No secrets in the tree or in git history (only placeholders in `.env.example`) |
| 2 | Check env vars | OK | Startup fails without `JWT_SECRET` (32+ chars), `FIELD_ENCRYPTION_KEY`, `DATABASE_URL` in production; warns if `REQUIRE_2FA` is off |
| 3 | Secure admin routes | OK | Every admin/organization route has `authenticate` + permission checks |
| 4 | Authentication | OK | Only login, 2FA verify and public online booking are open (all rate-limited) |
| 5 | Own data only | OK | Roles/branch re-read from the DB on each request; branch scoping in services |
| 6 | Sanitize forms | OK | zod schemas in `middleware/validate.js`; parameterized SQL; 1 MB JSON limit |
| 7 | Protect against XSS | OK | Safe `html` tagged template and `esc()` in the UI. Open item: CSP still allows `'unsafe-inline'` scripts until inline scripts move to files |
| 8 | Rate limiting | OK | Global API limiter, login (30/15 min), 2FA (20/15 min), account lockout |
| 9 | Check CORS | OK | No CORS enabled; Socket.IO `origin: false` |
| 10 | Security headers | Improved | Added explicit CSP (`object-src`, `base-uri`, `form-action`, `frame-ancestors`), HSTS 1 year, `Referrer-Policy: no-referrer`, `Permissions-Policy` |
| 11 | Disable debug mode | OK | No stack traces in responses; `ALLOW_MOCK_DB` blocked in production |
| 12 | Update dependencies | OK | `npm audit`: 0 vulnerabilities; Dependabot now also covers GitHub Actions |
| 13 | Remove extras | Partly | `searched_images/` is excluded from Docker; `.claude/` and `docs/` added to `.dockerignore`. Nothing deleted from the repo |
| 14 | Check exposed files | Improved | Only `apps/web` is served; `/openapi.yaml` is now hidden in production (`OPENAPI_PUBLIC=true` to expose) |
| 15 | Secure the database | Improved | TLS with certificate verification; compose now binds Postgres to `127.0.0.1` only |
| 16 | Hash passwords | OK | Argon2id, scrypt upgraded at login, 12-char minimum |
| 17 | Scan Git for secrets | Improved | History scanned (clean); gitleaks job added to CI; `.gitignore` extended (`.env.*`, keys, certs) |
| 18 | Full security audit | Done | This document |

## Recommended next steps
- Set `REQUIRE_2FA=true` in Render once admins have enrolled TOTP.
- Move inline scripts to files, then drop `'unsafe-inline'` from `script-src`.
- Rotate `JWT_SECRET` / Neon password if they were ever shared outside Render.

## Audit hash chain (migration 0063)
- `audit_log` and `access_log` were already append-only through triggers. A database admin can switch a trigger off, so every row is now also sealed into a hash chain (`audit_seal`, also append-only): each seal hashes the previous seal plus the row contents.
- A background job seals new rows every minute (`core/audit/seal.js`). It runs outside the business transactions, so it adds no lock waits to writers.
- `GET /api/audit/verify` (permission `audit:read`) seals what is pending and checks the whole chain. It reports the first row that was modified or deleted, a broken link, or rows that were never sealed. `?full=true` runs a full sealing pass first.
- Keep `headHash` from that response somewhere the database admin cannot edit (print it monthly, email it to the director). Comparing it later proves the chain was not rewritten from the start.
- `REVOKE UPDATE, DELETE, TRUNCATE ... FROM PUBLIC` is applied, but if the app connects as the table owner it does not stop the owner. For real separation use two DB roles: one that runs migrations and one limited role for the app.
