$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$pidPath = Join-Path $projectRoot 'runtime\usb-host-status\monitor.pid'
Set-Location $projectRoot

if ([System.IO.File]::Exists($pidPath)) {
  $monitorPid = 0
  if ([int]::TryParse([System.IO.File]::ReadAllText($pidPath), [ref]$monitorPid)) {
    $process = Get-CimInstance -ClassName Win32_Process `
      -Filter "ProcessId = $monitorPid" -ErrorAction SilentlyContinue
    if ($process) {
      if ($process.CommandLine -notmatch 'watch-usb-devices\.ps1') {
        throw 'Refusing to stop the recorded process because it is not the USB monitor.'
      }
      Stop-Process -Id $monitorPid
      Write-Host 'Windows USB monitor stopped.'
    } else {
      Write-Host 'Removing a stale USB monitor process record.'
    }
  }
  Remove-Item -LiteralPath $pidPath -Force
}

& docker compose down
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}

Write-Host 'CONTROLTOWER Docker services stopped; persistent volumes were preserved.'
