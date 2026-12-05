# Implementation Roadmap
Date: 2026-12-05

All phases are gated by evidence and acceptance tests.

0. Audit: complete route/screen/API/schema/button/permission inventory; isolate demo seeding; remove deployment defaults; fail closed on migration errors; fix financial atomicity.
1. Core platform: configuration validation, standardized errors, request IDs, transaction boundaries, health/readiness, OpenAPI and migration drift checks.
2. Security: full RBAC/branch/ownership matrix, MFA recovery, TLS verification, XSS/CSRF/CORS/uploads, secrets, audit and retention.
3. Clinical: patient deduplication, appointment concurrency, signed EMR correction history, lab and radiology sample/result approval workflows.
4. Care operations: prescription-to-dispense-to-stock, bed transfer/discharge, emergency triage, surgery and CSSD acceptance.
5. Finance and operations: invoice/approval/payment/refund/journal, inventory/purchasing, insurance claims/remittance, HR/payroll.
6. Quality and reports: equipment maintenance, CAPA, role-specific live dashboards and reconciliation to source transactions.
7. UX: Arabic-first RTL and English LTR, responsive/accessibility, role-specific screens, functional action register.
8. Integrations and readiness: evaluate NPHIES, ZATCA, DICOM/DICOMweb, HL7/FHIR only with official specs and sandboxes; load test 20/50/100 users; backup/restore and staging gates.

Production release requires explicit approval and clinical/operational sign-off.
