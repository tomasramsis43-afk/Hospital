-- Manual book/paper receipt number entered by cashier at collection time
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS book_receipt_number VARCHAR(60);

CREATE INDEX IF NOT EXISTS idx_payments_created
  ON payments(branch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payments_book_receipt
  ON payments(branch_id, book_receipt_number)
  WHERE book_receipt_number IS NOT NULL;
