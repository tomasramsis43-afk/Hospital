-- 0005_phase3_emr.sql was applied to production by mistake from a commit that was reverted.
-- It overlapped the persisted EMR already in the schema. This removes only what that file added.
-- Every statement is IF EXISTS, so it is a no-op on databases that never ran it.

DROP INDEX IF EXISTS uniq_emr_main_note;
DROP INDEX IF EXISTS idx_emr_notes_patient;
DROP INDEX IF EXISTS idx_clinical_orders_visit;
DROP INDEX IF EXISTS idx_clinical_orders_queue;

ALTER TABLE emr_notes DROP CONSTRAINT IF EXISTS emr_notes_status_ck;
ALTER TABLE emr_notes DROP CONSTRAINT IF EXISTS emr_notes_visit_fk;
ALTER TABLE clinical_orders DROP CONSTRAINT IF EXISTS clinical_orders_type_ck;
ALTER TABLE clinical_orders DROP CONSTRAINT IF EXISTS clinical_orders_status_ck;
ALTER TABLE clinical_orders DROP CONSTRAINT IF EXISTS clinical_orders_priority_ck;
ALTER TABLE clinical_orders DROP CONSTRAINT IF EXISTS clinical_orders_visit_fk;

ALTER TABLE emr_notes DROP COLUMN IF EXISTS parent_note_id;
ALTER TABLE emr_notes DROP COLUMN IF EXISTS version;
ALTER TABLE emr_notes DROP COLUMN IF EXISTS status;
ALTER TABLE emr_notes DROP COLUMN IF EXISTS signed_at;
ALTER TABLE emr_notes DROP COLUMN IF EXISTS signed_by;
ALTER TABLE emr_notes DROP COLUMN IF EXISTS branch_id;
ALTER TABLE emr_notes DROP COLUMN IF EXISTS updated_at;
ALTER TABLE emr_notes DROP COLUMN IF EXISTS icd_codes;

ALTER TABLE clinical_orders DROP COLUMN IF EXISTS version;
ALTER TABLE clinical_orders DROP COLUMN IF EXISTS cancelled_at;
ALTER TABLE clinical_orders DROP COLUMN IF EXISTS cancel_reason;
ALTER TABLE clinical_orders DROP COLUMN IF EXISTS completed_at;

DROP TABLE IF EXISTS icd10_codes;
