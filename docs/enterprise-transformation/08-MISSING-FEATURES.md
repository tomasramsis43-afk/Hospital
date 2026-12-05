# Missing Features and Verification Gaps
Date: 2026-12-05
This list separates confirmed source gaps from features that are simply not yet verified.

## Confirmed or strongly evidenced gaps
1. Production/demo provisioning is mixed: seed-demo contains fixed demo users and demo operational data and was invoked by production startup. P0 remediation is in the current branch.
2. Render migration failures were suppressed with shell || true. P0 remediation is in the current branch.
3. Render had a literal bootstrap admin password. P0 remediation is in the current branch.
4. Formal journal mirroring errors were swallowed in ledger.postEntry. P0 remediation is in the current branch.
5. The API route definitions are concentrated in a 49 KB app.js file; modular routing and route inventory are not complete.
6. Existing audit documentation is stale (25 migration count versus 30 files currently present).
7. No dedicated authenticated patient portal service/screen was confirmed in the initial tree.
8. No AI module or AI workflow was confirmed in the initial tree.

## Not yet verified (do not label as missing until deeper inspection)
- FHIR/HL7, DICOM/DICOMweb and PACS interoperability.
- NPHIES eligibility, preauthorization, claim submission and remittance.
- ZATCA e-invoicing compliance.
- Complete insurance workflows and payer connectivity.
- ICU/NICU/dialysis/day-care specialist workflows.
- Anesthesia/PACU/CSSD safety completeness.
- Medical device analyzer integrations.
- Clinical coding, ICD/LOINC terminology coverage.
- Employee payroll end-to-end accounting.
- Electronic signatures, retention and jurisdiction-specific privacy controls.
- True 20/50/100 concurrent user capacity.
- Tested backup/restore and disaster recovery.
- Full bilingual and accessibility coverage.

## Rule
A feature is MISSING only after source, route, schema and UI inspection proves it is absent. Otherwise use BLOCKED or NOT_VERIFIED and name the evidence still needed.
