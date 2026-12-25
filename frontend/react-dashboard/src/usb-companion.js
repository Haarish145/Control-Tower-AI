export const USB_COMPANION_URL = 'http://127.0.0.1:4317/v1/usb/status'
export const USB_COMPANION_BACKUP_STATUS_URL = 'http://127.0.0.1:4317/v1/backups/status'
export const USB_COMPANION_BACKUP_URL = 'http://127.0.0.1:4317/v1/backups'
export const USB_COMPANION_BACKUP_INSPECT_URL = 'http://127.0.0.1:4317/v1/backups/inspect'
const BACKUP_FILENAME_PATTERN =
  /^controltower-backup-[0-9]{8}T[0-9]{6}Z(?:-[0-9]+)?\.(?:zip|ctbak)$/

const unavailableStatus = detail => ({
  status: 'UNAVAILABLE',
  detail,
  devices: [],
  checkedAt: new Date().toISOString(),
  detectionSource: 'LOCAL_COMPANION',
})

export function canCreateHostedBackup({
  companionReachable,
  usbStatus,
  usbDevices = [],
  selectedUsbDrive = '',
}) {
  if (!companionReachable) return false
  if (usbStatus !== 'CONNECTED') return true
  if (usbDevices.length === 0) return false
  if (usbDevices.length === 1) return true
  return usbDevices.some(device => device.drive === selectedUsbDrive)
}

export async function getUsbCompanionStatus(
  fetchImpl = globalThis.fetch,
  url = USB_COMPANION_URL
) {
  let response
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      mode: 'cors',
    })
  } catch {
    return unavailableStatus(
      'Local companion is not reachable or this dashboard origin is not allowed. Start npm run usb:companion on this PC and allow the dashboard origin.'
    )
  }

  let payload
  try {
    payload = await response.json()
  } catch {
    return unavailableStatus('The local USB companion returned invalid JSON.')
  }
  if (!response.ok) {
    return unavailableStatus(
      payload?.detail || 'The local USB companion did not accept this dashboard.'
    )
  }

  const checkedAt = new Date(payload?.checkedAt)
  if (
    !['CONNECTED', 'NOT_CONNECTED', 'UNAVAILABLE'].includes(payload?.status) ||
    !Number.isFinite(checkedAt.getTime()) ||
    !Array.isArray(payload.devices)
  ) {
    return unavailableStatus('The local USB companion returned an invalid status.')
  }

  const devices = []
  for (const device of payload.devices) {
    if (
      !device ||
      typeof device.drive !== 'string' ||
      !/^[A-Z]:$/.test(device.drive) ||
      (device.sizeBytes !== null &&
        (!Number.isFinite(device.sizeBytes) || device.sizeBytes < 0)) ||
      (device.freeBytes !== null &&
        (!Number.isFinite(device.freeBytes) || device.freeBytes < 0))
    ) {
      return unavailableStatus(
        'The local USB companion returned invalid device metadata.'
      )
    }
    devices.push({
      drive: device.drive,
      sizeBytes: device.sizeBytes,
      freeBytes: device.freeBytes,
    })
  }

  return {
    status: payload.status,
    detail: typeof payload.detail === 'string' ? payload.detail : null,
    devices: payload.status === 'UNAVAILABLE' ? [] : devices,
    checkedAt: checkedAt.toISOString(),
    detectionSource: 'LOCAL_COMPANION',
  }
}

export async function getUsbCompanionBackupStatus(
  fetchImpl = globalThis.fetch,
  url = USB_COMPANION_BACKUP_STATUS_URL
) {
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      mode: 'cors',
    })
    if (!response.ok) return null
    const payload = await response.json()
    if (payload?.available === false && payload.overallStatus === 'NOT_RUN') {
      return payload
    }
    if (
      !payload ||
      typeof payload !== 'object' ||
      !['PASS', 'PARTIAL', 'FAIL'].includes(payload.overallStatus) ||
      typeof payload.filename !== 'string' ||
      !BACKUP_FILENAME_PATTERN.test(payload.filename) ||
      !['PASS', 'FAIL'].includes(payload.localArchive?.status) ||
      !['PASS', 'FAIL', 'SKIPPED'].includes(payload.usbArchive?.status)
    ) {
      return null
    }
    return payload
  } catch {
    return null
  }
}

export async function sendHostedBackupToCompanion({
  archiveBase64,
  filename,
  sha256,
  usbDrive,
  fetchImpl = globalThis.fetch,
  url = USB_COMPANION_BACKUP_URL,
}) {
  if (
    typeof archiveBase64 !== 'string' ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(archiveBase64) ||
    !BACKUP_FILENAME_PATTERN.test(filename) ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    (usbDrive !== undefined && usbDrive !== '' && !/^[A-Z]:$/.test(usbDrive))
  ) {
    throw new Error('Hosted backup export returned invalid transfer metadata.')
  }

  let binary
  try {
    binary = atob(archiveBase64)
  } catch {
    throw new Error('Hosted backup archive was not valid Base64.')
  }
  const archive = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    archive[index] = binary.charCodeAt(index)
  }

  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/octet-stream',
    'X-ControlTower-Filename': filename,
    'X-ControlTower-SHA256': sha256,
  }
  if (usbDrive) {
    headers['X-ControlTower-USB-Drive'] = usbDrive
  }

  const response = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: archive,
    cache: 'no-store',
    mode: 'cors',
  })
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new Error('Local backup companion returned an invalid response.')
  }
  if (!response.ok) {
    if (payload?.detail === 'Backup transfer headers are invalid.') {
      throw new Error(
        'The local USB companion appears outdated. Run npm run usb:companion:install from the backend folder, then retry.'
      )
    }
    throw new Error(payload?.detail || `Local backup copy failed with HTTP ${response.status}.`)
  }
  if (
    !payload ||
    !['PASS', 'PARTIAL', 'FAIL'].includes(payload.overallStatus) ||
    payload.filename !== filename ||
    payload.sha256 !== sha256 ||
    !['PASS', 'FAIL'].includes(payload.localArchive?.status) ||
    !['PASS', 'FAIL', 'SKIPPED'].includes(payload.usbArchive?.status)
  ) {
    throw new Error('Local backup companion returned an invalid copy report.')
  }
  return payload
}

export async function inspectEncryptedBackupWithCompanion({
  file,
  password,
  fetchImpl = globalThis.fetch,
  url = USB_COMPANION_BACKUP_INSPECT_URL,
}) {
  if (
    !file ||
    typeof file.name !== 'string' ||
    !BACKUP_FILENAME_PATTERN.test(file.name) ||
    !Number.isSafeInteger(file.size) ||
    file.size < 1 ||
    file.size > 50 * 1024 * 1024
  ) {
    throw new Error('Choose a valid .zip or legacy .ctbak file no larger than 50 MB.')
  }
  if (typeof password !== 'string' || password.trim().length < 16) {
    throw new Error('Enter the backup password (at least 16 characters).')
  }
  const encodedPassword = encodeURIComponent(password)
  if (encodedPassword.length > 4096) {
    throw new Error('Backup password is too long to preview safely.')
  }

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/octet-stream',
      'X-ControlTower-Filename': file.name,
      'X-ControlTower-Backup-Password': encodedPassword,
    },
    body: file,
    cache: 'no-store',
    mode: 'cors',
  })
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new Error('Local backup companion returned an invalid preview response.')
  }
  if (!response.ok) {
    throw new Error(payload?.detail || `Backup preview failed with HTTP ${response.status}.`)
  }
  if (
    !payload ||
    payload.filename !== file.name ||
    !Array.isArray(payload.entries) ||
    payload.entries.length > 2000
  ) {
    throw new Error('Local backup companion returned an invalid backup preview.')
  }

  const entries = []
  for (const entry of payload.entries) {
    const pathParts = typeof entry?.name === 'string' ? entry.name.split('/') : []
    if (
      pathParts.length === 0 ||
      pathParts.some(part => !/^[A-Za-z0-9._-]+$/.test(part) || part === '.' || part === '..') ||
      !Number.isSafeInteger(entry.sizeBytes) ||
      entry.sizeBytes < 0 ||
      !['TEXT', 'SQLITE', 'BINARY'].includes(entry.kind) ||
      typeof entry.preview !== 'string' ||
      typeof entry.previewTruncated !== 'boolean'
    ) {
      throw new Error('Local backup companion returned invalid entry metadata.')
    }
    entries.push({
      name: entry.name,
      sizeBytes: entry.sizeBytes,
      kind: entry.kind,
      preview: entry.preview,
      previewTruncated: entry.previewTruncated,
    })
  }

  return {
    filename: payload.filename,
    generatedAt: typeof payload.generatedAt === 'string' ? payload.generatedAt : null,
    entries,
  }
}
