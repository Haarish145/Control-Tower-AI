[CmdletBinding()]
param(
  [ValidateRange(1, 10)]
  [int]$IntervalSeconds = 5,
  [switch]$Once
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$statusDirectory = Join-Path $projectRoot 'runtime\usb-host-status'
$statusPath = Join-Path $statusDirectory 'status.json'
$pidPath = Join-Path $statusDirectory 'monitor.pid'
$backupRequestsDirectory = Join-Path $projectRoot 'runtime\backup-requests'
$localBackupDirectory = if ([string]::IsNullOrWhiteSpace($env:CONTROLTOWER_BACKUP_LOCAL_HOST_DIR)) {
  Join-Path $projectRoot 'Backups'
} elseif ([System.IO.Path]::IsPathRooted($env:CONTROLTOWER_BACKUP_LOCAL_HOST_DIR)) {
  [System.IO.Path]::GetFullPath($env:CONTROLTOWER_BACKUP_LOCAL_HOST_DIR)
} else {
  [System.IO.Path]::GetFullPath((Join-Path $projectRoot $env:CONTROLTOWER_BACKUP_LOCAL_HOST_DIR))
}
$usbBackupDirectory = if ([string]::IsNullOrWhiteSpace($env:CONTROLTOWER_BACKUP_USB_HOST_DIR)) {
  'E:\CONTROLTOWER-BACKUPS'
} elseif ([System.IO.Path]::IsPathRooted($env:CONTROLTOWER_BACKUP_USB_HOST_DIR)) {
  [System.IO.Path]::GetFullPath($env:CONTROLTOWER_BACKUP_USB_HOST_DIR)
} else {
  [System.IO.Path]::GetFullPath((Join-Path $projectRoot $env:CONTROLTOWER_BACKUP_USB_HOST_DIR))
}
$usbDrive = [System.IO.Path]::GetPathRoot($usbBackupDirectory).TrimEnd('\').ToUpperInvariant()
$utf8WithoutBom = New-Object System.Text.UTF8Encoding($false)
$lastStatus = $null

[System.IO.Directory]::CreateDirectory($statusDirectory) | Out-Null
[System.IO.Directory]::CreateDirectory($backupRequestsDirectory) | Out-Null
Remove-Item Env:\CONTROLTOWER_BACKUP_PASSWORD -ErrorAction SilentlyContinue

if ([System.IO.File]::Exists($pidPath)) {
  $existingPid = 0
  if ([int]::TryParse([System.IO.File]::ReadAllText($pidPath), [ref]$existingPid)) {
    $existingProcess = Get-CimInstance -ClassName Win32_Process `
      -Filter "ProcessId = $existingPid" -ErrorAction SilentlyContinue
    if ($existingProcess -and $existingProcess.CommandLine -match 'watch-usb-devices\.ps1') {
      Write-Host 'Windows USB monitor is already running.'
      exit 0
    }
  }
  Remove-Item -LiteralPath $pidPath -Force
}

[System.IO.File]::WriteAllText($pidPath, [string]$PID, $utf8WithoutBom)
Write-Host "Publishing Windows removable-drive status to $statusPath"
Write-Host 'Press Ctrl+C to stop the monitor.'

function Write-BackupCopyResult {
  param(
    [string]$RequestID,
    [string]$Filename,
    [string]$Sha256,
    [string]$Status,
    [string]$Detail
  )

  $resultPath = Join-Path $backupRequestsDirectory "result-$RequestID.json"
  $temporaryPath = "$resultPath.$PID.tmp"
  $result = [ordered]@{
    schemaVersion = 1
    requestID = $RequestID
    filename = $Filename
    sha256 = $Sha256
    status = $Status
    detail = $Detail
    completedAt = [DateTime]::UtcNow.ToString('o')
  }
  $json = ConvertTo-Json -InputObject $result -Depth 3 -Compress
  [System.IO.File]::WriteAllText($temporaryPath, $json, $utf8WithoutBom)
  [System.IO.File]::Move($temporaryPath, $resultPath)
}

function Get-BackupFileSha256 {
  param([string]$Path)
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Process-UsbBackupRequests {
  param([object[]]$RemovableDrives)

  foreach ($requestFile in Get-ChildItem -LiteralPath $backupRequestsDirectory -File -Filter 'request-*.json') {
    if ($requestFile.Name -notmatch '^request-([0-9a-fA-F-]{36})\.json$') {
      continue
    }

    $requestID = $Matches[1].ToLowerInvariant()
    $resultPath = Join-Path $backupRequestsDirectory "result-$requestID.json"
    if ([System.IO.File]::Exists($resultPath)) {
      continue
    }

    $filename = ''
    $sha256 = ''
    $temporaryArchive = $null
    $retentionRemoved = 0
    $retentionPreserved = 0
    try {
      $request = Get-Content -LiteralPath $requestFile.FullName -Raw | ConvertFrom-Json
      $filename = [string]$request.filename
      $sha256 = [string]$request.sha256
      $retentionBefore = [DateTime]::MinValue
      if (
        $request.schemaVersion -ne 1 -or
        [string]$request.requestID -ne $requestID -or
        $filename -notmatch '^controltower-backup-[0-9]{8}T[0-9]{6}Z(?:-[0-9]+)?\.ctbak$' -or
        $sha256 -notmatch '^[a-f0-9]{64}$' -or
        -not [DateTime]::TryParse(
          [string]$request.retentionBefore,
          [ref]$retentionBefore
        ) -or
        @($request.retentionCandidates).Count -gt 1000
      ) {
        throw 'USB copy request metadata is invalid.'
      }

      $retentionCandidates = @($request.retentionCandidates)
      foreach ($candidate in $retentionCandidates) {
        if (
          [string]$candidate.filename -notmatch '^controltower-backup-[0-9]{8}T[0-9]{6}Z(?:-[0-9]+)?\.ctbak$' -or
          [string]$candidate.sha256 -notmatch '^[a-f0-9]{64}$'
        ) {
          throw 'USB retention request metadata is invalid.'
        }
      }

      if (-not ($RemovableDrives | Where-Object { ([string]$_.drive).ToUpperInvariant() -eq $usbDrive })) {
        throw "Removable drive $usbDrive is not connected."
      }

      $sourcePath = Join-Path $localBackupDirectory $filename
      if (-not [System.IO.File]::Exists($sourcePath)) {
        throw 'The verified local archive is not available to the Windows host.'
      }
      if ((Get-BackupFileSha256 -Path $sourcePath) -ne $sha256) {
        throw 'The local archive hash does not match the USB copy request.'
      }

      [System.IO.Directory]::CreateDirectory($usbBackupDirectory) | Out-Null
      $destinationPath = Join-Path $usbBackupDirectory $filename
      if ([System.IO.File]::Exists($destinationPath)) {
        if ((Get-BackupFileSha256 -Path $destinationPath) -ne $sha256) {
          throw 'An archive with the same name already exists on the USB drive with different contents.'
        }
      } else {
        $temporaryArchive = Join-Path $usbBackupDirectory ".$filename.$requestID.tmp"
        [System.IO.File]::Copy($sourcePath, $temporaryArchive, $false)
        if ((Get-BackupFileSha256 -Path $temporaryArchive) -ne $sha256) {
          throw 'The copied USB archive failed SHA-256 verification.'
        }
        [System.IO.File]::Move($temporaryArchive, $destinationPath)
        $temporaryArchive = $null
      }

      if ((Get-BackupFileSha256 -Path $destinationPath) -ne $sha256) {
        throw 'The USB archive is not visible or does not match on the Windows host.'
      }

      foreach ($candidate in $retentionCandidates) {
        $expiredPath = Join-Path $usbBackupDirectory ([string]$candidate.filename)
        if (-not [System.IO.File]::Exists($expiredPath)) {
          $retentionPreserved += 1
          continue
        }
        try {
          $expiredFile = Get-Item -LiteralPath $expiredPath
          if (
            $expiredFile.LastWriteTimeUtc -lt $retentionBefore.ToUniversalTime() -and
            (Get-BackupFileSha256 -Path $expiredPath) -eq [string]$candidate.sha256
          ) {
            [System.IO.File]::Delete($expiredPath)
            $retentionRemoved += 1
          } else {
            $retentionPreserved += 1
          }
        } catch {
          $retentionPreserved += 1
          Write-Warning "USB retention preserved $($candidate.filename): $($_.Exception.Message)"
        }
      }

      Write-BackupCopyResult -RequestID $requestID -Filename $filename -Sha256 $sha256 `
        -Status 'PASS' -Detail "Archive copied to the USB destination and SHA-256 verified. $retentionRemoved expired verified USB archive(s) removed; $retentionPreserved archive(s) retained."
    } catch {
      if ($temporaryArchive -and [System.IO.File]::Exists($temporaryArchive)) {
        [System.IO.File]::Delete($temporaryArchive)
      }
      Write-Warning "USB backup copy request $requestID failed: $($_.Exception.Message)"
      try {
        $resultStatus = if ($_.Exception.Message -eq "Removable drive $usbDrive is not connected.") {
          'SKIPPED'
        } else {
          'FAIL'
        }
        Write-BackupCopyResult -RequestID $requestID -Filename $filename -Sha256 $sha256 `
          -Status $resultStatus -Detail $_.Exception.Message
      } catch {
        Write-Warning "Could not publish USB backup copy result for request $requestID."
      }
    }
  }
}

while ($true) {
  $devices = @()
  $status = 'UNAVAILABLE'
  $detail = 'Windows removable-drive query failed.'

  try {
    $devices = @(
      Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType = 2' |
        ForEach-Object {
          [pscustomobject]@{
            drive = [string]$_.DeviceID
            sizeBytes = if ($null -eq $_.Size) { $null } else { [long]$_.Size }
            freeBytes = if ($null -eq $_.FreeSpace) { $null } else { [long]$_.FreeSpace }
          }
        }
    )
    $status = if ($devices.Count -gt 0) { 'CONNECTED' } else { 'NOT_CONNECTED' }
    $detail = if ($devices.Count -gt 0) {
      'Windows removable drive(s) detected.'
    } else {
      'No Windows removable drives were detected.'
    }
  } catch {
    Write-Warning "Windows removable-drive query failed: $($_.Exception.Message)"
  }

  try {
    Process-UsbBackupRequests -RemovableDrives @($devices)
  } catch {
    Write-Warning "Could not process USB backup copy requests: $($_.Exception.Message)"
  }

  $report = [ordered]@{
    schemaVersion = 1
    status = $status
    checkedAt = [DateTime]::UtcNow.ToString('o')
    devices = @($devices)
    detail = $detail
  }
  $temporaryPath = "$statusPath.$PID.tmp"
  $previousPath = "$statusPath.$PID.previous"

  try {
    $json = ConvertTo-Json -InputObject $report -Depth 4 -Compress
    [System.IO.File]::WriteAllText($temporaryPath, $json, $utf8WithoutBom)
    if ([System.IO.File]::Exists($statusPath)) {
      if ([System.IO.File]::Exists($previousPath)) {
        [System.IO.File]::Delete($previousPath)
      }
      [System.IO.File]::Replace($temporaryPath, $statusPath, $previousPath)
      [System.IO.File]::Delete($previousPath)
    } else {
      [System.IO.File]::Move($temporaryPath, $statusPath)
    }
  } catch {
    Write-Warning "Could not publish USB monitor status: $($_.Exception.Message)"
    if ([System.IO.File]::Exists($temporaryPath)) {
      [System.IO.File]::Delete($temporaryPath)
    }
    if ([System.IO.File]::Exists($previousPath)) {
      [System.IO.File]::Delete($previousPath)
    }
  }

  if ($status -ne $lastStatus) {
    Write-Host "USB monitor status: $status"
    $lastStatus = $status
  }
  if ($Once) {
    break
  }
  Start-Sleep -Seconds $IntervalSeconds
}
