/**
 * Regression tests for production safety boundaries.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('production cannot enable the mock database', async () => {
  const previousEnv = process.env.NODE_ENV;
  const previousMock = process.env.ALLOW_MOCK_DB;
  process.env.NODE_ENV = 'production';
  process.env.ALLOW_MOCK_DB = 'true';
  try {
    const { initDb } = require('../src/core/db/pool');
    await assert.rejects(initDb({}), /ALLOW_MOCK_DB must never be enabled in production/);
  } finally {
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
    if (previousMock === undefined) delete process.env.ALLOW_MOCK_DB;
    else process.env.ALLOW_MOCK_DB = previousMock;
  }
});

test('demo seed refuses production even when explicitly enabled', () => {
  const script = path.join(__dirname, '../../../scripts/seed-demo.js');
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production', ENABLE_DEMO_SEED: 'true' }
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Demo seed is disabled/);
});

test('demo seed requires explicit opt-in in development', () => {
  const script = path.join(__dirname, '../../../scripts/seed-demo.js');
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'development', ENABLE_DEMO_SEED: 'false' }
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Demo seed is disabled/);
});
