/**
 * scripts/backup-to-drive.sh: where the encrypted backup goes, and the Google Drive permission check.
 *
 * From 13 Dec 2026 every scheduled backup dumped and restore-tested the database, then failed at the upload with
 * rclone's "empty token found": the GDRIVE_TOKEN secret was empty and Drive was the only place a backup could go.
 * Now the workflow keeps each encrypted file in BACKUP_OUT_DIR (saved as a GitHub Actions artifact), Drive is
 * skipped when its token is empty, and a token Google refuses fails at the start, before the database is read.
 *
 * These tests run the real script with stub rclone/psql/pg_dump/pg_restore programs (no database, no network).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '../../../scripts/backup-to-drive.sh');
const hasTools = ['bash', 'gpg'].every((t) => spawnSync(t, ['--version']).status === 0);

// psql stub: answers the role check (-c), and in the snapshot session (no -c) returns a snapshot id, one row count
// and the end marker, like the real psql would.
const PSQL_STUB = `
touch "$STUB_DIR/psql-called"
[[ -n "\${STUB_PSQL_FAIL:-}" ]] && exit 1
if [[ "$*" == *" -c "* ]]; then echo "||false"; exit 0; fi
while IFS= read -r line; do
  case "$line" in
    *pg_export_snapshot*) echo "00000003-0000001B-1" ;;
    *__end__*) echo "patients 5"; echo "__end__" ;;
    *'\\q'*) exit 0 ;;
  esac
done
`;

function run({ token, rcloneExit = 0, outDir = false, psqlFail = true }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-check-'));
  const out = path.join(dir, 'out');
  const stub = (name, body) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
    fs.chmodSync(file, 0o755);
  };
  stub('rclone', `echo "stub rclone $*" >&2; exit ${rcloneExit}`);
  stub('psql', PSQL_STUB);
  stub('pg_dump', 'for a in "$@"; do case "$a" in --file=*) echo "stub dump" > "${a#--file=}";; esac; done');
  stub('pg_restore', 'echo "1; 0 0 TABLE DATA public patients stub"');
  const env = {
    PATH: `${dir}:/usr/bin:/bin`,
    HOME: dir,
    GNUPGHOME: dir,
    STUB_DIR: dir,
    BACKUP_DATABASE_URL: 'postgresql://stub@127.0.0.1:1/none',
    BACKUP_PASSPHRASE: 'test-passphrase-not-used-anywhere',
    RCLONE_CONFIG_GDRIVE_TYPE: 'drive',
    RCLONE_CONFIG_GDRIVE_TOKEN: token
  };
  if (outDir) env.BACKUP_OUT_DIR = out;
  if (psqlFail) env.STUB_PSQL_FAIL = '1';
  const result = spawnSync('bash', [SCRIPT], { encoding: 'utf8', env, timeout: 60000 });
  const psqlCalled = fs.existsSync(path.join(dir, 'psql-called'));
  const kept = fs.existsSync(out) ? fs.readdirSync(out) : [];
  const keptGpg = kept.find((f) => f.endsWith('.dump.gpg'));
  const keptBytes = keptGpg ? fs.readFileSync(path.join(out, keptGpg)) : null;
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...result, psqlCalled, kept, keptBytes };
}

test('empty GDRIVE_TOKEN and no BACKUP_OUT_DIR: fails at "drive check" before the database is read', { skip: !hasTools }, () => {
  const r = run({ token: '' });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /FAILED at step: drive check/);
  assert.equal(r.psqlCalled, false, 'psql must not run when there is nowhere to keep the backup');
});

test('a token that Google Drive refuses fails at "drive check" before the database is read', { skip: !hasTools }, () => {
  const r = run({ token: '{"access_token":"x","refresh_token":"y"}', rcloneExit: 1, outDir: true });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /FAILED at step: drive check/);
  assert.equal(r.psqlCalled, false, 'psql must not run when Drive refuses the token');
});

test('a working Drive permission passes the check and the run goes on to the database', { skip: !hasTools }, () => {
  const r = run({ token: '{"access_token":"x","refresh_token":"y"}' });
  assert.notEqual(r.status, 0); // the stub psql fails here on purpose
  assert.match(r.stdout, /drive ok/);
  assert.match(r.stdout, /FAILED at step: role check/);
  assert.equal(r.psqlCalled, true);
});

test('empty GDRIVE_TOKEN with BACKUP_OUT_DIR: Drive is skipped and the encrypted file is kept', { skip: !hasTools }, () => {
  const r = run({ token: '', rcloneExit: 1, outDir: true, psqlFail: false });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /google drive not configured, skipped/);
  assert.doesNotMatch(r.stdout, /uploading to Google Drive/);
  assert.match(r.stdout, /kept for the artifact/);
  const gpg = r.kept.filter((f) => /^hospital-.*\.dump\.gpg$/.test(f));
  assert.equal(gpg.length, 1, `kept files: ${r.kept.join(', ')}`);
  assert.ok(r.kept.includes(`${gpg[0]}.sha256`));
  // The kept file is encrypted: the plain dump text must not appear in it.
  assert.equal(r.keptBytes.includes('stub dump'), false);
});
