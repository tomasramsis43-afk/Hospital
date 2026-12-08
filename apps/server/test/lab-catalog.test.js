const test = require('node:test');
const assert = require('node:assert');
const { matchRange, flagFor } = require('../src/modules/lab/catalog.service');

const ranges = [
  { sex: 'male', low: 10, high: 20, criticalLow: 5, criticalHigh: 30 },
  { sex: 'female', low: 8, high: 18 }
];

test('lab catalogue: range follows sex and never guesses', () => {
  assert.equal(matchRange(ranges, { gender: 'male' }).low, 10);
  assert.equal(matchRange(ranges, { gender: 'female' }).low, 8);
  assert.equal(matchRange(ranges, { gender: null }), null);
  assert.equal(matchRange([{ ageMin: 18, low: 1 }], { age: null }), null);
});

test('lab catalogue: flags', () => {
  const r = ranges[0];
  assert.deepEqual(['5', '9', '10', '20', '21', '30'].map((v) => flagFor(v, r)),
    ['critical', 'low', 'normal', 'normal', 'high', 'critical']);
  assert.equal(flagFor('positive', r), null);
});
