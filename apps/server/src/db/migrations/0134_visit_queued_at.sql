-- When a visit entered today's queue. A clinic visit opened from an invoice now waits for payment
-- (queue_status 'awaiting_payment') and joins the queue when it is paid, which can be on a later day than
-- opened_at. The queue and the call screen show only visits queued today (Cairo); NULL means opened_at.
ALTER TABLE visits ADD COLUMN IF NOT EXISTS queued_at TIMESTAMPTZ;
