$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$monitorScript = Join-Path $projectRoot 'scripts\watch-usb-devices.ps1'
$statusDirectory = Join-Path $projectRoot 'runtime\usb-host-status'
$backupRequestsDirectory = Join-Path $projectRoot 'runtime\backup-requests'
$statusPath = Join-Path $statusDirectory 'status.json'
$pidPath = Join-Path $statusDirectory 'monitor.pid'
Set-Location $projectRoot

function Get-TrackedMonitorProcessId {
  if (-not [System.IO.File]::Exists($pidPath)) {
    return $null
  }

  $monitorPid = 0
  if (-not [int]::TryParse([System.IO.File]::ReadAllText($pidPath), [ref]$monitorPid)) {
    Remove-Item -LiteralPath $pidPath -Force
    return $null
  }

  $process = Get-CimInstance -ClassName Win32_Process `
    -Filter "ProcessId = $monitorPid" -ErrorAction SilentlyContinue
  if ($process -and $process.CommandLine -match 'watch-usb-devices\.ps1') {
    return $monitorPid
  }

  Remove-Item -LiteralPath $pidPath -Force
  return $null
}

function Test-FreshMonitorReport {
  if (-not [System.IO.File]::Exists($statusPath)) {
    return $false
  }

  try {
    $report = Get-Content -LiteralPath $statusPath -Raw | ConvertFrom-Json
    $reportTime = [DateTime]::Parse($report.checkedAt).ToUniversalTime()
    $age = ([DateTime]::UtcNow - $reportTime).TotalSeconds
    return (
      $report.schemaVersion -eq 1 -and
      $report.status -in @('CONNECTED', 'NOT_CONNECTED', 'UNAVAILABLE') -and
      $age -ge -5 -and $age -le 30
    )
  } catch {
    return $false
  }
}

if (
  [string]::IsNullOrWhiteSpace($env:CONTROLTOWER_BACKUP_PASSWORD) -or
  $env:CONTROLTOWER_BACKUP_PASSWORD.Trim().Length -lt 16
) {
  $securePassword = Read-Host 'Enter your backup password' -AsSecureString
  $passwordPointer = [IntPtr]::Zero
  try {
    $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
    if ($password.Trim().Length -lt 16) {
      throw 'The backup password must be at least 16 characters.'
    }
    $env:CONTROLTOWER_BACKUP_PASSWORD = $password
  } finally {
    if ($passwordPointer -ne [IntPtr]::Zero) {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
    }
    if ($null -ne $securePassword) {
      $securePassword.Dispose()
    }
    $password = $null
  }
}

[System.IO.Directory]::CreateDirectory($statusDirectory) | Out-Null
[System.IO.Directory]::CreateDirectory($backupRequestsDirectory) | Out-Null
$monitorPid = Get-TrackedMonitorProcessId
$startedMonitor = $false
$monitorProcess = $null

if ($null -eq $monitorPid) {
  $startedAt = [DateTime]::UtcNow
  $arguments = '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "{0}"' -f $monitorScript
  $monitorProcess = Start-Process `
    -FilePath 'powershell.exe' `
    -ArgumentList $arguments `
    -WorkingDirectory $projectRoot `
    -WindowStyle Hidden `
    -PassThru
  $monitorPid = $monitorProcess.Id
  $startedMonitor = $true

  $reportReady = $false
  $deadline = [DateTime]::UtcNow.AddSeconds(15)
  while ([DateTime]::UtcNow -lt $deadline) {
    if ((Get-TrackedMonitorProcessId) -eq $monitorPid -and (Test-FreshMonitorReport)) {
      $reportReady = $true
      break
    }
    Start-Sleep -Seconds 1
  }

  if (-not $reportReady) {
    $process = Get-CimInstance -ClassName Win32_Process `
      -Filter "ProcessId = $monitorPid" -ErrorAction SilentlyContinue
    if ($process -and $process.CommandLine -match 'watch-usb-devices\.ps1') {
      Stop-Process -Id $monitorPid
    }
    throw 'Windows USB monitor did not publish a fresh status report.'
  }
} elseif (-not (Test-FreshMonitorReport)) {
  throw 'The existing Windows USB monitor report is stale. Run npm run stop:docker, then npm run start:docker.'
}

& docker compose up --build -d
$composeExitCode = $LASTEXITCODE
if ($composeExitCode -ne 0) {
  if ($startedMonitor) {
    $process = Get-CimInstance -ClassName Win32_Process `
      -Filter "ProcessId = $monitorPid" -ErrorAction SilentlyContinue
    if ($process -and $process.CommandLine -match 'watch-usb-devices\.ps1') {
      Stop-Process -Id $monitorPid
    }
    if ([System.IO.File]::Exists($pidPath)) {
      Remove-Item -LiteralPath $pidPath -Force
    }
  }
  exit $composeExitCode
}

Write-Host 'CONTROLTOWER Docker services started with Windows USB monitoring.'
