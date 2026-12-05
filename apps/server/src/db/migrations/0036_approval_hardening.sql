-- Approval engine hardening: no duplicate open requests, segregation across steps,
-- resubmission of returned requests, and a record of when the approved effect ran.

ALTER TABLE approval_workflows
  ADD COLUMN IF NOT EXISTS allow_same_actor_multiple_steps BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE approval_requests
  ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resubmit_count INT NOT NULL DEFAULT 0;

-- One open request per workflow and entity.
CREATE UNIQUE INDEX IF NOT EXISTS uq_approval_requests_open
  ON approval_requests (workflow_id, entity_type, entity_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_approval_actions_actor ON approval_actions (actor_id, created_at DESC);

-- The requester may cancel or resubmit their own request; record those as actions too.
-- (action values already allow 'cancel'; resubmission is stored as a 'return' follow-up request update.)
