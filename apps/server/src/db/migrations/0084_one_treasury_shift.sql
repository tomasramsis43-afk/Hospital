-- One treasury shift per branch at a time: open, or handed over and waiting to be received.
-- The service already checks this; the index keeps two requests at the same moment from both opening.
-- Created only when the data allows it, so a branch that already has two active treasury shifts
-- does not stop the deploy; there the service's per-branch treasury lock still keeps it to one.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM shifts WHERE drawer = 'treasury' AND status IN ('open', 'pending_handover')
     GROUP BY branch_id HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_shifts_one_active_treasury
      ON shifts(branch_id) WHERE drawer = 'treasury' AND status IN ('open', 'pending_handover');
  ELSE
    RAISE NOTICE 'uq_shifts_one_active_treasury not created: a branch has more than one active treasury shift';
  END IF;
END $$;
