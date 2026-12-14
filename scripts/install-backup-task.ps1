<# Registers a Windows scheduled task that runs the local database backup to Google Drive every 5 hours.
   Run once, in PowerShell as Administrator:   powershell -ExecutionPolicy Bypass -File scripts\install-backup-task.ps1 #>
$script = Join-Path $PSScriptRoot 'backup-local-to-drive.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$script`"" -WorkingDirectory (Split-Path -Parent $PSScriptRoot)
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddMinutes(23) -RepetitionInterval (New-TimeSpan -Hours 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1) -MultipleInstances IgnoreNew
# S4U: runs whether or not anyone is signed in to the machine, with no password stored. Without a principal the
# task only runs while the user is logged on, so backups stopped whenever the machine sat at the sign-in screen.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Highest
Register-ScheduledTask -TaskName 'Hospital DB backup to Google Drive' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Host 'Task registered. Test it now with: Start-ScheduledTask -TaskName "Hospital DB backup to Google Drive"'
