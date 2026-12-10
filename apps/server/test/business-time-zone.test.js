/**
 * The business day is Cairo time (finding F-TZ-01): database sessions and JavaScript "today"
 * both follow Africa/Cairo, whatever the server or database clock runs on.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { initDb, getPool, isDatabaseMock, withTransaction } = require('../src/core/db/pool');
const { businessToday } = require('../src/core/time/businessDay');

test.before(async () => { await initDb({}); });
test.after(async () => { await getPool().end().catch(() => {}); });

test('businessToday is the Cairo date, not the UTC one', () => {
  // 22:30 UTC on 31 December is already New Year's Day in Cairo (UTC+2).
  assert.equal(businessToday(new Date('2026-12-31T22:30:00Z')), '2027-01-01');
  assert.equal(businessToday(new Date('2026-12-31T21:30:00Z')), '2026-12-31');
});

test('database sessions run in Cairo time, in and out of transactions', async (t) => {
  if (isDatabaseMock()) { t.skip('requires a real PostgreSQL database'); return; }
  const { rows: [plain] } = await getPool().query('SHOW timezone');
  assert.equal(plain.TimeZone, 'Africa/Cairo');
  const inTx = await withTransaction(async (c) => (await c.query('SHOW timezone')).rows[0].TimeZone, { id: null, branchId: 1, roles: [] });
  assert.equal(inTx, 'Africa/Cairo');
  const { rows: [d] } = await getPool().query(
    `SELECT CURRENT_DATE::text AS today,
            (TIMESTAMPTZ '2026-12-31 22:30:00+00')::date::text AS cairo_day,
            EXTRACT(MONTH FROM TIMESTAMPTZ '2026-12-31 22:30:00+00')::int AS cairo_month`);
  assert.equal(d.today, businessToday());
  assert.equal(d.cairo_day, '2027-01-01');
  assert.equal(d.cairo_month, 1);
});
