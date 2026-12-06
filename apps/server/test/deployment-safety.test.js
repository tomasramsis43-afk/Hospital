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

test('demo seed is skipped (exit 0, no seeding) in production even when explicitly enabled', () => {
  const script = path.join(__dirname, '../../../scripts/seed-demo.js');
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production', ENABLE_DEMO_SEED: 'true' }
  });
  // Exits successfully so a legacy start command does not block the API, but never seeds
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Skipping demo seed in production/);
  assert.doesNotMatch(result.stdout, /Seed complete|Created user|Services:/);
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

test('ledger posting propagates formal journal failures', async () => {
  const { postEntry } = require('../src/modules/ledger/ledger.service');
  const client = {
    query: async (sql) => {
      if (String(sql).includes('INSERT INTO ledger_entries')) return { rows: [{ id: 77 }] };
      if (String(sql).includes('INSERT INTO journal_entries')) throw new Error('journal insert failed');
      throw new Error('unexpected query');
    }
  };
  await assert.rejects(postEntry(client, {
    referenceType: 'test', referenceId: 1, debitAccount: '1100',
    creditAccount: '4100', amount: 100, branchId: 1, createdBy: 1
  }), /journal insert failed/);
});

test('migrations still run when an earlier deploy left its session lock behind', async () => {
  const { Client } = require('pg');
  const holder = new Client({ connectionString: process.env.DATABASE_URL });
  await holder.connect();
  try {
    await holder.query('SELECT pg_advisory_lock(727001)');
    const result = spawnSync(process.execPath, [path.join(__dirname, '../../../scripts/init-schema.js')], {
      encoding: 'utf8', timeout: 20000, env: process.env
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Schema up to date/);
  } finally {
    await holder.end();
  }
});
