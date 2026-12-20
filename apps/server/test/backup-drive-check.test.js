/**
 * scripts/backup-to-drive.sh must check the Google Drive permission before it touches the database.
 *
 * From 13 Dec 2026 every scheduled backup dumped and restore-tested the database, then failed at the upload with
 * rclone's "empty token found": the GDRIVE_TOKEN secret was empty. These tests run the real script with stub
 * rclone/psql programs (no database, no network) and check that a missing or refused Drive permission now stops the
 * run at "drive check", before psql is ever called.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '../../../scripts/backup-to-drive.sh');
const hasBash = spawnSync('bash', ['--version']).status === 0;

function run({ token, rcloneExit }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-check-'));
  const psqlMarker = path.join(dir, 'psql-called');
  const stub = (name, body) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
    fs.chmodSync(file, 0o755);
  };
  stub('rclone', `echo "stub rclone $*" >&2; exit ${rcloneExit}`);
  stub('psql', `touch "${psqlMarker}"; exit 1`);
  stub('pg_dump', 'exit 1');
  const env = {
    PATH: `${dir}:/usr/bin:/bin`,
    HOME: dir,
    BACKUP_DATABASE_URL: 'postgresql://stub@127.0.0.1:1/none',
    BACKUP_PASSPHRASE: 'test-passphrase-not-used',
    RCLONE_CONFIG_GDRIVE_TYPE: 'drive',
    RCLONE_CONFIG_GDRIVE_TOKEN: token
  };
  const result = spawnSync('bash', [SCRIPT], { encoding: 'utf8', env, timeout: 30000 });
  const psqlCalled = fs.existsSync(psqlMarker);
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...result, psqlCalled };
}

test('empty GDRIVE_TOKEN fails at "drive check" before the database is read', { skip: !hasBash }, () => {
  const r = run({ token: '', rcloneExit: 0 });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /FAILED at step: drive check/);
  assert.equal(r.psqlCalled, false, 'psql must not run when the Drive token is missing');
});

test('a token that Google Drive refuses fails at "drive check" before the database is read', { skip: !hasBash }, () => {
  const r = run({ token: '{"access_token":"x","refresh_token":"y"}', rcloneExit: 1 });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /FAILED at step: drive check/);
  assert.equal(r.psqlCalled, false, 'psql must not run when Drive refuses the token');
});

test('a working Drive permission passes the check and the run goes on to the database', { skip: !hasBash }, () => {
  const r = run({ token: '{"access_token":"x","refresh_token":"y"}', rcloneExit: 0 });
  assert.notEqual(r.status, 0); // the stub psql fails, which is expected here
  assert.match(r.stdout, /drive ok/);
  assert.match(r.stdout, /FAILED at step: role check/);
  assert.equal(r.psqlCalled, true);
});
