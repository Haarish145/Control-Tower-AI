param(
  [string]$DashboardOrigin = 'https://control-tower-ai-h14.vercel.app'
)

$ErrorActionPreference = 'Stop'
$backendDirectory = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$starterScript = Join-Path $PSScriptRoot 'start-usb-companion.ps1'
$powershellPath = (Get-Command powershell.exe -ErrorAction Stop).Source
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
  -Execute $powershellPath `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$starterScript`" -DashboardOrigin `"$origin`"" `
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
  -Description 'Loopback USB detection and verified backup-copy companion for CONTROLTOWER AI.' `
  -Force | Out-Null

$companionIsRunning = $false
try {
  $status = Invoke-RestMethod `
    -Uri 'http://127.0.0.1:4317/v1/usb/status' `
    -Headers @{ Origin = $origin } `
    -TimeoutSec 3 `
    -ErrorAction Stop
  $backupRoute = Invoke-WebRequest `
    -Uri 'http://127.0.0.1:4317/v1/backups' `
    -Method Options `
    -Headers @{
      Origin = $origin
      'Access-Control-Request-Method' = 'POST'
    } `
    -TimeoutSec 3 `
    -UseBasicParsing `
    -ErrorAction Stop
  $inspectRoute = Invoke-WebRequest `
    -Uri 'http://127.0.0.1:4317/v1/backups/inspect' `
    -Method Options `
    -Headers @{
      Origin = $origin
      'Access-Control-Request-Method' = 'POST'
    } `
    -TimeoutSec 3 `
    -UseBasicParsing `
    -ErrorAction Stop
  $companionIsRunning =
    $status.detectionSource -eq 'LOCAL_COMPANION' -and
    $backupRoute.StatusCode -eq 204 -and
    $inspectRoute.StatusCode -eq 204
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
