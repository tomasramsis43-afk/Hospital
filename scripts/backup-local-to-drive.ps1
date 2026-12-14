<#
 Encrypted backup of the LOCAL hospital database (the one on the hospital machine) to Google Drive.
 Run by Windows Task Scheduler (see scripts/install-backup-task.ps1); can also be run by hand:
     powershell -ExecutionPolicy Bypass -File scripts\backup-local-to-drive.ps1

 Steps: pg_dump -> restore test into a scratch database -> encrypt (rclone crypt, AES-256 content) ->
        upload to Google Drive -> delete copies older than RETENTION_DAYS -> e-mail report.

 Reads C:\Hospital\.env (repo root). Values used:
   DATABASE_URL        the local database (already there)
   BACKUP_PASSPHRASE   encryption passphrase (20+ chars). Keep a copy outside this PC: without it a backup cannot be opened.
   MAIL_USERNAME, MAIL_APP_PASSWORD, MAIL_TO   optional Gmail report
   DRIVE_FOLDER (default Hospital-Backups), RETENTION_DAYS (default 14), RCLONE_REMOTE (default gdrive)
 One-time: install rclone, run `rclone config` and create a Google Drive remote named gdrive (scope drive.file).
 Restore: rclone copy "hospital-crypt:hospital-<time>.dump" . (same passphrase), then
          pg_restore --no-owner --no-privileges -d <empty database url> hospital-<time>.dump
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$step = 'start'; $report = ''
$stamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd_HHmm') + 'Z'
$name  = "hospital-$stamp.dump"
$work  = Join-Path $env:TEMP "hospital-backup-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $work | Out-Null

function Read-DotEnv($path) {
  $h = @{}
  if (Test-Path $path) {
    foreach ($l in Get-Content -Encoding UTF8 $path) {
      if ($l -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$' -and $l -notmatch '^\s*#') {
        $v = $Matches[2]; if ($v.Length -ge 2 -and $v[0] -eq $v[-1] -and ($v[0] -eq '"' -or $v[0] -eq "'")) { $v = $v.Substring(1, $v.Length - 2) }
        $h[$Matches[1]] = $v
      }
    }
  }
  $h
}
function Cfg($k, $d = '') { if ($script:envf.ContainsKey($k) -and $script:envf[$k]) { $script:envf[$k] } elseif ([Environment]::GetEnvironmentVariable($k)) { [Environment]::GetEnvironmentVariable($k) } else { $d } }
function Log($m) { Write-Host ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('HH:mm:ss'), $m) }
function Run($exe, $argList) { & $exe @argList; if ($LASTEXITCODE -ne 0) { throw "$exe failed (exit $LASTEXITCODE)" } }

$envf = Read-DotEnv (Join-Path $root '.env')

function Send-Report($subject, $body) {
  $u = Cfg 'MAIL_USERNAME'; $p = Cfg 'MAIL_APP_PASSWORD'; $to = Cfg 'MAIL_TO'
  if (-not ($u -and $p -and $to)) { Log 'e-mail not configured, skipped'; return }
  try {
    $m = New-Object System.Net.Mail.MailMessage($u, $to)
    $m.Subject = $subject; $m.Body = $body
    $m.SubjectEncoding = [Text.Encoding]::UTF8; $m.BodyEncoding = [Text.Encoding]::UTF8
    $c = New-Object System.Net.Mail.SmtpClient('smtp.gmail.com', 587)
    $c.EnableSsl = $true; $c.Credentials = New-Object System.Net.NetworkCredential($u, $p)
    $c.Send($m); Log 'e-mail sent'
  } catch { Log "e-mail could not be sent: $($_.Exception.Message)" }
}

try {
  $step = 'settings'
  $dbUrl = Cfg 'BACKUP_DATABASE_URL' (Cfg 'DATABASE_URL')
  $pass  = Cfg 'BACKUP_PASSPHRASE'
  if (-not $dbUrl) { throw 'DATABASE_URL is missing in .env' }
  if (-not $pass -or $pass.Length -lt 12) { throw 'BACKUP_PASSPHRASE is missing (or shorter than 12 characters) in .env' }
  $folder = Cfg 'DRIVE_FOLDER' 'Hospital-Backups'
  $keepDays = [int](Cfg 'RETENTION_DAYS' '14')
  $remote = Cfg 'RCLONE_REMOTE' 'gdrive'

  # Tools: PATH first, then the usual PostgreSQL install folders.
  function Find-Tool($n) {
    $c = Get-Command $n -ErrorAction SilentlyContinue; if ($c) { return $c.Source }
    $f = Get-ChildItem "$env:ProgramFiles\PostgreSQL\*\bin\$n.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
    if ($f) { return $f.FullName }
    throw "$n not found (install it or add it to PATH)"
  }
  $pgDump = Find-Tool 'pg_dump'; $pgRestore = Find-Tool 'pg_restore'; $psql = Find-Tool 'psql'; $rclone = Find-Tool 'rclone'

  # Connection from the URL; the password goes through the environment, never the command line.
  $u = [uri]$dbUrl
  $up = $u.UserInfo.Split(':', 2)
  $env:PGUSER = [uri]::UnescapeDataString($up[0])
  if ($up.Length -gt 1) { $env:PGPASSWORD = [uri]::UnescapeDataString($up[1]) }
  $env:PGHOST = $u.Host; $env:PGPORT = if ($u.Port -gt 0) { "$($u.Port)" } else { '5432' }
  $dbName = $u.AbsolutePath.TrimStart('/')
  $scratch = 'hospital_restore_check'

  $countSql = "SELECT c.relname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p');"
  function Counts($db) {
    $out = & $psql -X -Atq -F ' ' -d $db -v ON_ERROR_STOP=1 -c $countSql
    if ($LASTEXITCODE -ne 0) { throw "psql failed on $db" }
    $h = @{}; foreach ($l in $out) { $p = "$l".Split(' '); if ($p.Length -eq 2) { $h[$p[0]] = [long]$p[1] } }; $h
  }

  $step = 'dump'; Log 'dumping database'
  $before = Counts $dbName
  $dumpFile = Join-Path $work $name
  Run $pgDump @('--format=custom', '--compress=9', '--no-owner', '--no-privileges', '--enable-row-security', "--file=$dumpFile", '-d', $dbName)
  $after = Counts $dbName
  $sizeDump = '{0:N1} MB' -f ((Get-Item $dumpFile).Length / 1MB)
  $toc = & $pgRestore --list $dumpFile; if ($LASTEXITCODE -ne 0) { throw 'pg_restore --list failed' }
  $tablesInDump = @($toc | Where-Object { $_ -match ' TABLE DATA ' }).Count

  $step = 'restore test'; Log 'restoring into a scratch database'
  Run $psql @('-X', '-q', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', "DROP DATABASE IF EXISTS $scratch")
  Run $psql @('-X', '-q', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', "CREATE DATABASE $scratch")
  try {
    Run $pgRestore @('--no-owner', '--no-privileges', '--exit-on-error', '-d', $scratch, $dumpFile)
    $restored = Counts $scratch
    $bad = @()
    foreach ($t in $before.Keys) {
      $low = [Math]::Min($before[$t], $(if ($after.ContainsKey($t)) { $after[$t] } else { $before[$t] }))
      if (-not $restored.ContainsKey($t)) { $bad += "$t missing" }
      elseif ($restored[$t] -lt $low) { $bad += "$t $($restored[$t]) < $low" }
    }
    if ($bad.Count) { $report = "Tables with missing rows / الجداول الناقصة:`n" + ($bad[0..([Math]::Min(19, $bad.Count - 1))] -join "`n"); throw 'restore test failed' }
    $patients = if ($restored.ContainsKey('patients')) { $restored['patients'] } else { 0 }
    $restoreLine = "اختبار الاسترجاع / Restore test: نجح / passed - $($restored.Count) جدول، $patients مريض"
  } finally {
    & $psql -X -q -d postgres -c "DROP DATABASE IF EXISTS $scratch" 2>$null
  }
  Log 'restore test ok'

  # Encryption + upload in one step: rclone "crypt" layer over the Drive folder (AES-256 content encryption).
  $step = 'upload'; Log 'encrypting and uploading to Google Drive'
  # The passphrase goes in through standard input, not the command line (other processes can read arguments).
  $obscured = ($pass | & $rclone obscure -); if ($LASTEXITCODE -ne 0) { throw 'rclone obscure failed' }
  $env:RCLONE_CONFIG_HOSPITALCRYPT_TYPE = 'crypt'
  $env:RCLONE_CONFIG_HOSPITALCRYPT_REMOTE = "${remote}:$folder"
  $env:RCLONE_CONFIG_HOSPITALCRYPT_FILENAME_ENCRYPTION = 'off'
  $env:RCLONE_CONFIG_HOSPITALCRYPT_SUFFIX = 'none'
  $env:RCLONE_CONFIG_HOSPITALCRYPT_PASSWORD = $obscured
  Run $rclone @('copyto', '--quiet', $dumpFile, "hospitalcrypt:$name")
  # Verify: the file must be on Drive and decrypt to the same size as the original.
  $sz = (& $rclone size --json "hospitalcrypt:$name") -join ''
  if ($LASTEXITCODE -ne 0 -or $sz -notmatch '"bytes":\s*(\d+)') { throw 'could not read the uploaded file back' }
  if ([long]$Matches[1] -ne (Get-Item $dumpFile).Length) { $report = 'الملف المرفوع لا يطابق الأصل / uploaded file size does not match'; throw 'upload mismatch' }
  Log 'upload ok'

  $step = 'retention'
  Run $rclone @('delete', '--quiet', '--min-age', "${keepDays}d", '--include', 'hospital-*.dump', "hospitalcrypt:")
  $kept = @(& $rclone lsf --include 'hospital-*.dump' 'hospitalcrypt:').Count

  $step = 'report'
  Send-Report "✅ نسخة احتياطية ناجحة (جهاز المستشفى) - $stamp" @"
تمت النسخة الاحتياطية لقاعدة بيانات المستشفى المحلية بنجاح.
Local hospital database backup completed.

الوقت / Time (UTC): $stamp
الملف / File: Google Drive -> $folder -> $name (مشفّر / encrypted)
الحجم / Size: $sizeDump
الجداول في النسخة / Tables in dump: $tablesInDump
$restoreLine
النسخ المحفوظة / Copies kept: $kept (آخر $keepDays يوم)

لفتح النسخة تحتاج كلمة سر التشفير (BACKUP_PASSPHRASE).
"@
  Log 'done'
}
catch {
  Log "FAILED at step: $step - $($_.Exception.Message)"
  Send-Report "❌ فشل النسخ الاحتياطي (جهاز المستشفى) - $stamp" "فشلت النسخة الاحتياطية.`nBackup FAILED.`n`nالخطوة / Step: $step`nالسبب / Reason: $($_.Exception.Message)`n$report`n`nآخر نسخة ناجحة ما زالت في Google Drive، مجلد $folder."
  exit 1
}
finally {
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}
