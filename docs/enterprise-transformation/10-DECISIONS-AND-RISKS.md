# Decisions and Risks
Date: 2026-12-05

| ID | Risk | Position / required action |
|---|---|---|
| D-001 | Production seeding | Demo seed runs in Render and Docker startup. Separate demo provisioning and require explicit opt-in. |
| D-002 | Bootstrap admin | Render contains literal ADMIN_PASSWORD. Use external secret; fail safely on empty production DB if missing. |
| D-003 | Migration sequence | Two files have prefix 0026. Preserve applied history; verify live ledger; append only unique future prefixes. |
| D-004 | Financial journal | Legacy postEntry suppresses journal mirror errors. Required journal posting must be atomic. |
| D-005 | Database TLS | rejectUnauthorized=false observed. Enable certificate verification after provider compatibility test. |
| D-006 | Test evidence | Real DB tests can skip without DATABASE_URL. Require dedicated PostgreSQL CI acceptance job. |
| D-007 | Regulatory integrations | NPHIES/ZATCA/DICOM/HL7/FHIR not proven. Obtain official specs, credentials and sandbox. |
| D-008 | Clinical readiness | Code presence does not establish safety. Require clinical owner validation and controlled pilot. |
| D-009 | Production release | Production state not inspected. No production migration/deploy without explicit approval. |

## Credential hygiene
A GitHub personal access token was previously shared in conversation history. Revoke/rotate it immediately if it is still active. Never place tokens in chat, repository files, logs or issue descriptions.
