# SECURITY_AUDIT

## Present
- Argon2id passwords, legacy scrypt upgrade path
- Account lockout after failures
- JWT auth middleware
- Helmet, rate limits on login/2FA
- Zod validation on many bodies
- Parameterized SQL
- RBAC permission strings
- Audit logging hooks
- National ID encryption utilities (scripts)

## Gaps / harden next
- Frontend route guard is soft (redirect); API remains source of truth
- Ensure secrets never committed (`.env` gitignored)
- Review CORS and cookie strategy if moving off bearer token in sessionStorage
- CSRF less relevant for pure Bearer API; XSS still requires careful innerHTML (reception rewritten to avoid unsafe HTML where possible)
