# Security Audit — Initial Pass
Date: 2026-12-05

## Controls observed
JWT HS256, password hashing module, TOTP, RBAC middleware, login/MFA rate limits, Helmet, Zod validation, parameterized SQL examples, request IDs, audit hooks, field encryption utilities, token-version checks and structured log redaction.

## P0 findings
1. Render Blueprint contains a literal ADMIN_PASSWORD default. Remove it and require a secret configured out-of-band before production bootstrap.
2. Render startup masks migration and seed failures. Production must fail closed on migration errors.
3. Demo seed contains fixed credentials for reception, cashier, doctor, lab, radiology, nurse and pharmacy. It must never run automatically in production.
4. Bootstrap auth has a predictable fallback in mock mode. Prove mock mode is impossible in production and remove any route to predictable production credentials.

## P1 review
- TLS uses rejectUnauthorized=false for DATABASE_URL; validate provider compatibility and enable certificate verification.
- Inspect every route for authentication, permission checks, branch scoping and ownership checks (IDOR).
- Review all HTML/JS sinks for XSS, including innerHTML and unsafe URL construction.
- Review upload endpoints for MIME/content validation, size limits, storage isolation and malware scanning.
- Review CORS, security headers, token storage, password reset and MFA recovery.
- Confirm audit records capture sensitive access without storing medical secrets.
- Verify logs never include credentials, tokens, full medical payloads or national IDs.

## Required tests
Negative tests for anonymous access, cross-branch access, role escalation, revoked sessions, missing MFA, IDOR, malformed payloads, upload abuse, replayed financial requests and rate limits.

No penetration test or compliance certification has been performed.
