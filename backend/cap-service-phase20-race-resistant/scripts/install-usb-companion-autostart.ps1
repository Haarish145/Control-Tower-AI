param(
  [string]$DashboardOrigin = 'https://control-tower-ai-h14.vercel.app'
)

$ErrorActionPreference = 'Stop'
$backendDirectory = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$companionScript = Join-Path $PSScriptRoot 'usb-companion.mjs'
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$taskName = 'ControlTower USB Companion'

try {
  $originUri = [Uri]::new($DashboardOrigin)
} catch {
  throw 'DashboardOrigin must be an exact HTTPS origin, for example https://dashboard.example.'
}

if (
  $originUri.Scheme -ne 'https' -or
  $originUri.AbsolutePath -ne '/' -or
  $originUri.Query -or
  $originUri.Fragment -or
  $originUri.UserInfo
) {
  throw 'DashboardOrigin must contain only the exact HTTPS scheme and host, with no path, query, or credentials.'
}

$origin = $originUri.GetLeftPart([UriPartial]::Authority)
$action = New-ScheduledTaskAction `
  -Execute $nodePath `
  -Argument "`"$companionScript`" --origin `"$origin`"" `
  -WorkingDirectory $backendDirectory
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal `
  -UserId $identity `
  -LogonType Interactive `
  -RunLevel Limited

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Principal $principal `
  -Description 'Read-only loopback USB presence companion for the CONTROLTOWER AI dashboard.' `
  -Force | Out-Null

$companionIsRunning = $false
try {
  $status = Invoke-RestMethod `
    -Uri 'http://127.0.0.1:4317/v1/usb/status' `
    -Headers @{ Origin = $origin } `
    -TimeoutSec 3 `
    -ErrorAction Stop
  $companionIsRunning = $status.detectionSource -eq 'LOCAL_COMPANION'
} catch {
  $companionIsRunning = $false
}

if ($companionIsRunning) {
  Write-Output "Installed '$taskName' for $identity; the companion is already running."
  Write-Output 'The scheduled task will start it automatically at the next Windows sign-in.'
} else {
  Start-ScheduledTask -TaskName $taskName
  Write-Output "Installed and started '$taskName' for $identity."
}
Write-Output "Dashboard origin allowed: $origin"
