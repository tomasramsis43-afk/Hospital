const test = require('node:test');
const assert = require('node:assert');
const { overdueOf, dueMinutes } = require('../src/modules/lab/ops.service');

const tat = new Map([['CBC', 60], ['HbA1c', 240]]);
const now = new Date('2026-12-08T12:00:00Z').getTime();
const at = (minAgo) => new Date(now - minAgo * 60000).toISOString();

test('lab TAT: order is due by its slowest test', () => {
  assert.equal(dueMinutes([{ name: 'CBC' }, { name: 'HbA1c' }], tat), 240);
  assert.equal(dueMinutes([{ name: 'Unknown' }], tat), null);
  assert.equal(dueMinutes(null, tat), null);
});

test('lab TAT: overdue only past the limit, untracked tests never flagged', () => {
  const rows = overdueOf([
    { id: 1, received_at: at(90), items: [{ name: 'CBC' }] },
    { id: 2, received_at: at(30), items: [{ name: 'CBC' }] },
    { id: 3, received_at: at(60), items: [{ name: 'CBC' }] },
    { id: 4, received_at: at(999), items: [{ name: 'Unknown' }] }
  ], tat, now);
  assert.deepEqual(rows.map((r) => [r.id, r.lateMinutes]), [[1, 30]]);
});
