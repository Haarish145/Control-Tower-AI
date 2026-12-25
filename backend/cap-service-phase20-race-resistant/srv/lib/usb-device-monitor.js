import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const MAX_HOST_STATUS_AGE_MS = 30_000
const MAX_FUTURE_SKEW_MS = 5_000
const POWERSHELL_QUERY = String.raw`
$ErrorActionPreference = 'Stop'
$drives = @(
  Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType = 2' |
    Select-Object @{ Name = 'drive'; Expression = { $_.DeviceID } },
                  @{ Name = 'sizeBytes'; Expression = { $_.Size } },
                  @{ Name = 'freeBytes'; Expression = { $_.FreeSpace } }
)
ConvertTo-Json -InputObject $drives -Compress
`.trim()

function parseCapacity(value) {
  if (value === null || value === undefined) return null

  const capacity = Number(value)
  if (!Number.isFinite(capacity) || capacity < 0) {
    throw new Error('Removable-drive query returned an invalid capacity')
  }

  return capacity
}

export function parseRemovableDriveList(output) {
  const text = output.trim()
  const parsed = text ? JSON.parse(text) : []
  const entries = Array.isArray(parsed) ? parsed : [parsed]

  return entries.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Removable-drive query returned an invalid record')
    }

    const drive = typeof entry.drive === 'string'
      ? entry.drive.toUpperCase()
      : ''
    if (!/^[A-Z]:$/.test(drive)) {
      throw new Error('Removable-drive query returned an invalid drive identifier')
    }

    return {
      drive,
      sizeBytes: parseCapacity(entry.sizeBytes),
      freeBytes: parseCapacity(entry.freeBytes),
    }
  })
}

function unavailableHostStatus(detail, checkedAt) {
  return {
    status: 'UNAVAILABLE',
    detail,
    devices: [],
    checkedAt,
    detectionSource: 'WINDOWS_HOST',
  }
}

function getLinuxHostStatus({
  statusFile,
  now,
  readHostStatusFile,
}) {
  const checkedAt = now.toISOString()
  if (!statusFile) {
    return unavailableHostStatus(
      'No Windows host USB status report is configured. A hosted backend cannot see USB drives attached to your PC; use the local USB companion for PC-side detection.',
      checkedAt
    )
  }

  let text
  try {
    text = readHostStatusFile(statusFile)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return unavailableHostStatus(
        'The configured Windows host USB status report is missing. Check the host reporter and report path.',
        checkedAt
      )
    }

    console.error(
      '[CONTROLTOWER USB MONITOR] Windows host status report could not be read:',
      error.message
    )
    return unavailableHostStatus(
      'Windows host USB monitor report could not be read.',
      checkedAt
    )
  }

  let report
  try {
    report = JSON.parse(text)
  } catch (error) {
    console.error(
      '[CONTROLTOWER USB MONITOR] Windows host status report is invalid JSON:',
      error.message
    )
    return unavailableHostStatus(
      'Windows host USB status report is invalid. Restart the host reporter.',
      checkedAt
    )
  }

  if (
    !report ||
    typeof report !== 'object' ||
    Array.isArray(report) ||
    report.schemaVersion !== 1 ||
    !Array.isArray(report.devices) ||
    !['CONNECTED', 'NOT_CONNECTED', 'UNAVAILABLE'].includes(report.status)
  ) {
    return unavailableHostStatus(
      'Windows host USB monitor report has an unsupported format.',
      checkedAt
    )
  }

  const reportTime = Date.parse(report.checkedAt)
  const age = now.getTime() - reportTime
  if (
    !Number.isFinite(reportTime) ||
    age > MAX_HOST_STATUS_AGE_MS ||
    age < -MAX_FUTURE_SKEW_MS
  ) {
    return unavailableHostStatus(
      'Windows host USB status report is stale. Restart the host reporter.',
      checkedAt
    )
  }

  let devices
  try {
    devices = parseRemovableDriveList(JSON.stringify(report.devices))
  } catch (error) {
    console.error(
      '[CONTROLTOWER USB MONITOR] Windows host status report contains invalid drives:',
      error.message
    )
    return unavailableHostStatus(
      'Windows host USB monitor report contains invalid drive data.',
      checkedAt
    )
  }

  const expectedStatus = devices.length ? 'CONNECTED' : 'NOT_CONNECTED'
  if (
    report.status !== 'UNAVAILABLE' &&
    report.status !== expectedStatus
  ) {
    return unavailableHostStatus(
      'Windows host USB monitor report status does not match its device list.',
      checkedAt
    )
  }

  return {
    status: report.status,
    detail: typeof report.detail === 'string' ? report.detail : null,
    devices: report.status === 'UNAVAILABLE' ? [] : devices,
    checkedAt: new Date(reportTime).toISOString(),
    detectionSource: 'WINDOWS_HOST',
  }
}

export async function getUsbDeviceStatus({
  platform = process.platform,
  runCommand = execFileAsync,
  now = () => new Date(),
  hostStatusFile = process.env.CONTROLTOWER_USB_HOST_STATUS_FILE,
  readHostStatusFile = file => readFileSync(file, 'utf8'),
} = {}) {
  const currentTime = now()

  if (platform === 'linux') {
    return getLinuxHostStatus({
      statusFile: hostStatusFile,
      now: currentTime,
      readHostStatusFile,
    })
  }

  const checkedAt = currentTime.toISOString()
  if (platform !== 'win32') {
    return {
      status: 'UNAVAILABLE',
      detail: 'Live removable-drive detection requires the backend to run on Windows or receive a Windows host report.',
      devices: [],
      checkedAt,
    }
  }

  try {
    const { stdout } = await runCommand(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        POWERSHELL_QUERY,
      ],
      {
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 16 * 1024,
      }
    )
    const devices = parseRemovableDriveList(stdout)

    return {
      status: devices.length ? 'CONNECTED' : 'NOT_CONNECTED',
      detail: devices.length
        ? null
        : 'No Windows removable drives were detected on the backend host.',
      devices,
      checkedAt,
    }
  } catch (error) {
    console.error(
      '[CONTROLTOWER USB MONITOR] Removable-drive query failed:',
      error.message
    )

    return {
      status: 'UNAVAILABLE',
      detail: 'Windows removable-drive detection failed. Check PowerShell and storage-query permissions.',
      devices: [],
      checkedAt,
    }
  }
}
