const { withTransaction } = require('../../src/core/db/pool');

/**
 * Test setup: payments from the main safe (1110) and the bank (1200) need a balance in the books
 * (F-CASH-02). Tops the account up with test money, as an opening balance (Dr fund / Cr 3300), until
 * it holds at least `amount` for the branch. Earlier tests may have left it at any balance.
 */
async function fund(accountCode, amount, branchId = 1) {
  const ledger = require('../../src/modules/ledger/ledger.service');
  return withTransaction(async (client) => {
    const { rows: [r] } = await client.query(
      `SELECT GREATEST($3::numeric - COALESCE(SUM(l.debit - l.credit), 0), 0)::numeric(14,2)::text AS top_up
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        WHERE e.branch_id = $1 AND e.status = 'posted' AND l.account_code = $2`, [branchId, accountCode, String(amount)]);
    return ledger.postBalancedJournal(client, {
      description: 'رصيد افتتاحي للاختبار',
      lines: [{ accountCode, debit: r.top_up }, { accountCode: '3300', credit: r.top_up }],
      branchId, createdBy: null, referenceType: 'manual'
    });
  });
}

module.exports = { fund };
