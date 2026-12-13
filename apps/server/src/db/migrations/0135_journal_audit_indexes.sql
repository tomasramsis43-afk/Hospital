-- Indexes for lookups that scanned whole tables.
-- Plain CREATE INDEX (not CONCURRENTLY) because each migration runs inside a transaction; the tables are small.

-- Journal entries looked up by the document they post for. reference_id leads because some lookups
-- filter on it alone (finance BOOKED_INVOICE_SQL) and the rest add reference_type.
CREATE INDEX IF NOT EXISTS idx_journal_entries_reference ON journal_entries(reference_id, reference_type);

-- Lines of one entry (entry detail, every journal_lines JOIN journal_entries).
CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON journal_lines(entry_id);

-- History of one record (invoice, lab result, journal source...).
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity, entity_id);
-- Branch audit page, newest first.
CREATE INDEX IF NOT EXISTS idx_audit_log_branch ON audit_log(branch_id, id);
-- Last cash balance of a branch, read on every cash audit row.
CREATE INDEX IF NOT EXISTS idx_audit_log_branch_cash ON audit_log(branch_id, id) WHERE cash_after IS NOT NULL;

-- Branch invoice lists by date, and the charges billed on one invoice.
CREATE INDEX IF NOT EXISTS idx_invoices_branch_created ON invoices(branch_id, created_at);
CREATE INDEX IF NOT EXISTS idx_encounter_charges_invoice ON encounter_charges(invoice_id) WHERE invoice_id IS NOT NULL;
