const test = require('node:test');
const assert = require('node:assert/strict');
const { split } = require('../src/modules/reports/daily-movement.service');

test('split keeps every piaster', () => {
  assert.deepEqual(split(100, [1, 1, 1]), [34, 33, 33]);
  assert.equal(split(1999, [150, 70, 0]).reduce((a, b) => a + b, 0), 1999);
});
