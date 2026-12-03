/**
 * Ledger Service - double entry, append-only (enforced by a trigger).
 * Always called with the caller's transaction client so the entry commits
 * together with the payment it describes, or not at all.
 */
const { getPool } = require('../../core/db/pool');

const Accounts = { CASH: 'cash', BANK: 'bank', REVENUE: 'revenue' };

// Cash goes to the drawer; card and transfer settle in the bank
const accountForMethod = (method) => (method === 'cash' ? Accounts.CASH : Accounts.BANK);

async function postEntry(client, { referenceType, referenceId, debitAccount, creditAccount, amount, description, branchId, createdBy }) {
  const { rows } = await client.query(
    `INSERT INTO ledger_entries (reference_type, reference_id, debit_account, credit_account, amount, description, branch_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [referenceType, referenceId, debitAccount, creditAccount, amount, description || '', branchId, createdBy ?? null]);
  return rows[0];
}

async function getEntriesByReference(referenceType, referenceIds) {
  const { rows } = await getPool().query(
    'SELECT * FROM ledger_entries WHERE reference_type = $1 AND reference_id = ANY($2::int[]) ORDER BY id',
    [referenceType, referenceIds]);
  return rows.map((e) => ({
    id: e.id, referenceType: e.reference_type, referenceId: e.reference_id,
    debitAccount: e.debit_account, creditAccount: e.credit_account, amount: e.amount,
    description: e.description, createdAt: e.created_at
  }));
}

module.exports = { Accounts, accountForMethod, postEntry, getEntriesByReference };
