param(
  [Parameter(Mandatory = $true)]
  [string]$DashboardOrigin
)

$ErrorActionPreference = 'Stop'
$backendDirectory = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$companionScript = Join-Path $PSScriptRoot 'usb-companion.mjs'
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source

try {
  $originUri = [Uri]::new($DashboardOrigin)
} catch {
  throw 'DashboardOrigin must be an exact HTTPS origin.'
}

if (
  $originUri.Scheme -ne 'https' -or
  $originUri.AbsolutePath -ne '/' -or
  $originUri.Query -or
  $originUri.Fragment -or
  $originUri.UserInfo
) {
  throw 'DashboardOrigin must contain only the exact HTTPS scheme and host.'
}

$origin = $originUri.GetLeftPart([UriPartial]::Authority)
$statusUri = 'http://127.0.0.1:4317/v1/usb/status'
$headers = @{ Origin = $origin }

function Test-CompanionReady {
  try {
    $status = Invoke-RestMethod `
      -Uri $statusUri `
      -Headers $headers `
      -TimeoutSec 2 `
      -ErrorAction Stop
    $backupRoute = Invoke-WebRequest `
      -Uri 'http://127.0.0.1:4317/v1/backups' `
      -Method Options `
      -Headers @{
        Origin = $origin
        'Access-Control-Request-Method' = 'POST'
      } `
      -TimeoutSec 2 `
      -UseBasicParsing `
      -ErrorAction Stop
    $inspectRoute = Invoke-WebRequest `
      -Uri 'http://127.0.0.1:4317/v1/backups/inspect' `
      -Method Options `
      -Headers @{
        Origin = $origin
        'Access-Control-Request-Method' = 'POST'
      } `
      -TimeoutSec 2 `
      -UseBasicParsing `
      -ErrorAction Stop
    return (
      $status.detectionSource -eq 'LOCAL_COMPANION' -and
      $backupRoute.StatusCode -eq 204 -and
      $inspectRoute.StatusCode -eq 204
    )
  } catch {
    return $false
  }
}

try {
  if (Test-CompanionReady) {
    return
  }
} catch {
}

$listenerIds = @(
  Get-NetTCPConnection -LocalPort 4317 -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess -Unique
)
foreach ($processId in $listenerIds) {
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId"
  if (
    $process.Name -ne 'node.exe' -or
    -not $process.CommandLine -or
    -not $process.CommandLine.Contains($companionScript)
  ) {
    throw 'Port 4317 is occupied by a process that is not the CONTROLTOWER USB companion.'
  }
  Stop-Process -Id $processId -Force
}

$arguments = "`"$companionScript`" --origin `"$origin`""
Start-Process `
  -FilePath $nodePath `
  -ArgumentList $arguments `
  -WorkingDirectory $backendDirectory `
  -WindowStyle Hidden | Out-Null

for ($attempt = 0; $attempt -lt 10; $attempt++) {
  Start-Sleep -Seconds 1
  if (Test-CompanionReady) {
    Write-Output 'USB companion started.'
    return
  }
}

throw 'USB companion failed to start. Check whether port 4317 is already in use.'
