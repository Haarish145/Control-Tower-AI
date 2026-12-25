import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { previewBackupArchive } from './backup-service.js'
import { getUsbDeviceStatus } from './usb-device-monitor.js'

const STATUS_PATH = '/v1/usb/status'
const BACKUP_STATUS_PATH = '/v1/backups/status'
const BACKUP_PATH = '/v1/backups'
const BACKUP_INSPECT_PATH = '/v1/backups/inspect'
const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost'])
const MAX_ARCHIVE_BYTES = 400 * 1024 * 1024
const MAX_PREVIEW_ARCHIVE_BYTES = 50 * 1024 * 1024
const BACKUP_DIRECTORY_NAME = 'Control Tower Backups'
const LEGACY_BACKUP_DIRECTORY_NAME = 'CONTROLTOWER-BACKUPS'
const BACKUP_FILENAME_PATTERN =
  /^controltower-backup-[0-9]{8}T[0-9]{6}Z(?:-[0-9]+)?\.(?:zip|ctbak)$/
const STATUS_FILENAME = '.controltower-backup-status.json'
const DOWNLOADS_QUERY = String.raw`
$ErrorActionPreference = 'Stop'
$settings = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders' -ErrorAction SilentlyContinue
$downloads = if ($settings) { $settings.'{374DE290-123F-4565-9164-39C4925E467B}' } else { $null }
if (-not $downloads) { $downloads = Join-Path $env:USERPROFILE 'Downloads' }
[Environment]::ExpandEnvironmentVariables($downloads)
`.trim()
const execFileAsync = promisify(execFile)

export class UsbCompanionRequestError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'UsbCompanionRequestError'
    this.status = status
  }
}

export function parseUsbCompanionAllowedOrigins(value) {
  const entries = String(value ?? '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean)

  if (!entries.length) {
    throw new Error(
      'Set CONTROLTOWER_USB_COMPANION_ALLOWED_ORIGINS to an exact HTTPS origin for the dashboard before starting the companion.'
    )
  }

  const origins = new Set()
  for (const entry of entries) {
    let url
    try {
      url = new URL(entry)
    } catch {
      throw new Error(`Invalid USB companion dashboard origin: ${entry}`)
    }

    const localHttpOrigin =
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(url.hostname)
    if (
      url.origin !== entry ||
      url.username ||
      url.password ||
      (url.protocol !== 'https:' && !localHttpOrigin)
    ) {
      throw new Error(
        `USB companion origin must be an exact HTTPS origin (or local HTTP origin): ${entry}`
      )
    }
    origins.add(url.origin)
  }

  return origins
}

function jsonResponse(response, statusCode, value) {
  response.writeHead(statusCode, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify(value))
}

function isLoopbackHost(hostHeader, port) {
  if (typeof hostHeader !== 'string') return false
  try {
    const host = new URL(`http://${hostHeader}`)
    return (
      ALLOWED_HOSTS.has(host.hostname) &&
      Number(host.port) === Number(port) &&
      !host.username &&
      !host.password
    )
  } catch {
    return false
  }
}

export function publicDeviceStatus(status) {
  const checkedAt = new Date(status.checkedAt)
  if (
    !['CONNECTED', 'NOT_CONNECTED', 'UNAVAILABLE'].includes(status.status) ||
    !Number.isFinite(checkedAt.getTime()) ||
    !Array.isArray(status.devices)
  ) {
    throw new Error('USB monitor returned an invalid status.')
  }

  const devices = status.devices.map(device => {
    if (
      !device ||
      !/^[A-Z]:$/.test(device.drive) ||
      (device.sizeBytes !== null &&
        (!Number.isFinite(device.sizeBytes) || device.sizeBytes < 0)) ||
      (device.freeBytes !== null &&
        (!Number.isFinite(device.freeBytes) || device.freeBytes < 0))
    ) {
      throw new Error('USB monitor returned invalid removable-drive metadata.')
    }
    return {
      drive: device.drive,
      sizeBytes: device.sizeBytes,
      freeBytes: device.freeBytes,
    }
  })

  return {
    status: status.status,
    detail: typeof status.detail === 'string' ? status.detail : null,
    devices: status.status === 'UNAVAILABLE' ? [] : devices,
    checkedAt: checkedAt.toISOString(),
    detectionSource: 'LOCAL_COMPANION',
  }
}

async function getWindowsDownloadsDirectory() {
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', DOWNLOADS_QUERY],
    { windowsHide: true, timeout: 10_000 }
  )
  const directory = stdout.trim()
  if (!directory || !path.isAbsolute(directory)) {
    throw new Error('The current Windows user Downloads folder could not be resolved.')
  }
  return directory
}

function writeAndVerifyArchive(directory, filename, archive, expectedSha256) {
  mkdirSync(directory, { recursive: true })
  const destination = path.join(directory, filename)
  let descriptor
  let created = false
  try {
    descriptor = openSync(destination, 'wx')
    created = true
    writeFileSync(descriptor, archive)
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    const actualSha256 = createHash('sha256').update(readFileSync(destination)).digest('hex')
    if (actualSha256 !== expectedSha256) {
      throw new Error('Saved archive SHA-256 does not match the hosted export.')
    }
    return destination
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor)
    if (created && existsSync(destination)) unlinkSync(destination)
    throw error
  }
}

function saveBackupStatus(directory, report) {
  mkdirSync(directory, { recursive: true })
  const statusPath = path.join(directory, STATUS_FILENAME)
  const temporaryPath = `${statusPath}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(report)}\n`, { flag: 'wx' })
    renameSync(temporaryPath, statusPath)
  } finally {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath)
  }
}

export async function writeVerifiedBackupCopies({
  filename,
  archive,
  sha256,
  usbDrive,
  readStatus = () => getUsbDeviceStatus({ platform: 'win32' }),
  getDownloadsDirectory = getWindowsDownloadsDirectory,
  getUsbBackupDirectory = drive => path.join(`${drive}\\`, BACKUP_DIRECTORY_NAME),
  now = () => new Date(),
}) {
  if (!BACKUP_FILENAME_PATTERN.test(filename)) {
    throw new UsbCompanionRequestError(400, 'Backup archive filename is invalid.')
  }
  if (
    !Buffer.isBuffer(archive) ||
    archive.length === 0 ||
    archive.length > MAX_ARCHIVE_BYTES ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    createHash('sha256').update(archive).digest('hex') !== sha256
  ) {
    throw new UsbCompanionRequestError(400, 'Hosted archive SHA-256 verification failed.')
  }
  if (
    usbDrive !== undefined &&
    usbDrive !== null &&
    usbDrive !== '' &&
    (typeof usbDrive !== 'string' || !/^[A-Z]:$/.test(usbDrive))
  ) {
    throw new UsbCompanionRequestError(400, 'USB drive selection is invalid.')
  }

  const generatedAt = now().toISOString()
  const report = {
    generatedAt,
    filename,
    sha256,
    sizeBytes: archive.length,
    overallStatus: 'FAIL',
    localArchive: { status: 'FAIL', detail: 'Local copy was not created.' },
    usbArchive: { status: 'FAIL', detail: 'USB copy was not created.' },
  }

  let downloadsDirectory
  try {
    downloadsDirectory = await getDownloadsDirectory()
    if (typeof downloadsDirectory !== 'string' || !path.isAbsolute(downloadsDirectory)) {
      throw new Error('Resolved Downloads folder is not an absolute path.')
    }
    const localDirectory = path.join(downloadsDirectory, BACKUP_DIRECTORY_NAME)
    const localPath = writeAndVerifyArchive(localDirectory, filename, archive, sha256)
    report.localArchive = {
      status: 'PASS',
      path: localPath,
      detail: 'Password-protected archive saved under Downloads\\Control Tower Backups and verified by SHA-256.',
    }
  } catch (error) {
    report.localArchive.detail = `Downloads archive creation or verification failed: ${error.message}`
  }

  try {
    const usbStatus = publicDeviceStatus(await readStatus())
    if (!usbDrive) {
      if (usbStatus.status === 'CONNECTED' && usbStatus.devices.length > 0) {
        throw new Error('An external USB drive is connected; select it before creating this backup.')
      }
      report.usbArchive = {
        status: 'SKIPPED',
        detail: usbStatus.status === 'UNAVAILABLE'
          ? `USB copy skipped because drive detection is unavailable: ${usbStatus.detail || 'no detection detail'}. The Downloads copy is still attempted.`
          : 'No external USB drive is connected. The Downloads copy is saved without a USB copy.',
      }
    } else {
      const device = usbStatus.devices.find(candidate => candidate.drive === usbDrive)
      if (usbStatus.status !== 'CONNECTED' || !device) {
        throw new Error(`Selected removable drive ${usbDrive} is no longer connected.`)
      }
      if (device.freeBytes !== null && device.freeBytes < archive.length) {
        throw new Error(`Selected removable drive ${usbDrive} does not have enough free space.`)
      }
      const usbDirectory = getUsbBackupDirectory(usbDrive)
      const usbPath = writeAndVerifyArchive(usbDirectory, filename, archive, sha256)
      report.usbArchive = {
        status: 'PASS',
        path: usbPath,
        detail: `Password-protected archive saved to ${usbDrive}\\Control Tower Backups and verified by SHA-256.`,
      }
    }
  } catch (error) {
    report.usbArchive.detail = `USB archive creation or verification failed: ${error.message}`
  }

  report.overallStatus =
    report.localArchive.status === 'PASS' && report.usbArchive.status === 'PASS'
      ? 'PASS'
      : report.localArchive.status === 'PASS' || report.usbArchive.status === 'PASS'
        ? 'PARTIAL'
        : 'FAIL'
  if (downloadsDirectory) {
    try {
      saveBackupStatus(path.join(downloadsDirectory, BACKUP_DIRECTORY_NAME), report)
    } catch (error) {
      report.statusReportError = `Backup result could not be saved locally: ${error.message}`
    }
  }
  return report
}

function readLastBackupStatus(downloadsDirectory) {
  const statusPaths = [
    path.join(downloadsDirectory, BACKUP_DIRECTORY_NAME, STATUS_FILENAME),
    path.join(downloadsDirectory, LEGACY_BACKUP_DIRECTORY_NAME, STATUS_FILENAME),
  ]
  const statusPath = statusPaths.find(candidate => existsSync(candidate))
  if (!statusPath) {
    return { available: false, overallStatus: 'NOT_RUN' }
  }
  const report = JSON.parse(readFileSync(statusPath, 'utf8'))
  if (
    !report ||
    !['PASS', 'PARTIAL', 'FAIL'].includes(report.overallStatus) ||
    typeof report.filename !== 'string' ||
    !BACKUP_FILENAME_PATTERN.test(report.filename) ||
    !['PASS', 'FAIL'].includes(report.localArchive?.status) ||
    !['PASS', 'FAIL', 'SKIPPED'].includes(report.usbArchive?.status)
  ) {
    throw new Error('Saved backup status report has an invalid format.')
  }
  return { available: true, ...report }
}

function readRequestBody(request, maxBytes = MAX_ARCHIVE_BYTES) {
  const length = Number(request.headers['content-length'])
  if (!Number.isSafeInteger(length) || length < 1) {
    request.resume()
    throw new UsbCompanionRequestError(400, 'A non-empty Content-Length is required.')
  }
  if (length > maxBytes) {
    request.resume()
    throw new UsbCompanionRequestError(
      413,
      `Backup archive exceeds the ${maxBytes / (1024 * 1024)} MB companion limit.`
    )
  }

  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    request.on('data', chunk => {
      total += chunk.length
      if (total > maxBytes) {
        chunks.length = 0
        request.resume()
        reject(
          new UsbCompanionRequestError(
            413,
            `Backup archive exceeds the ${maxBytes / (1024 * 1024)} MB companion limit.`
          )
        )
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (total !== length) {
        reject(new UsbCompanionRequestError(400, 'Request body length did not match Content-Length.'))
        return
      }
      resolve(Buffer.concat(chunks, total))
    })
    request.on('aborted', () => {
      reject(new UsbCompanionRequestError(400, 'Backup upload was interrupted.'))
    })
    request.on('error', reject)
  })
}

export function createUsbCompanionServer({
  allowedOrigins,
  readStatus = () => getUsbDeviceStatus({ platform: 'win32' }),
  readBackupStatus = async () => readLastBackupStatus(await getWindowsDownloadsDirectory()),
  saveBackup = options => writeVerifiedBackupCopies({ ...options, readStatus }),
  inspectBackup = previewBackupArchive,
} = {}) {
  if (!(allowedOrigins instanceof Set) || allowedOrigins.size === 0) {
    throw new TypeError('USB companion requires an explicit dashboard origin allowlist.')
  }
  if (typeof readStatus !== 'function') {
    throw new TypeError('USB companion requires a status reader.')
  }

  return createServer(async (request, response) => {
    const address = response.socket.localAddress
    const port = response.socket.localPort
    if (
      !['127.0.0.1', '::ffff:127.0.0.1'].includes(address) &&
      address !== '::1'
    ) {
      return jsonResponse(response, 403, { detail: 'Loopback access only.' })
    }
    if (!isLoopbackHost(request.headers.host, port)) {
      return jsonResponse(response, 403, { detail: 'Loopback host header required.' })
    }

    const origin = request.headers.origin
    if (typeof origin !== 'string' || !allowedOrigins.has(origin)) {
      return jsonResponse(response, 403, {
        detail: 'Dashboard origin is not allow-listed for the local USB companion.',
      })
    }

    let pathname
    try {
      pathname = new URL(request.url, 'http://127.0.0.1').pathname
    } catch {
      return jsonResponse(response, 400, { detail: 'Invalid request URL.' })
    }
    const routeMethods = {
      [STATUS_PATH]: ['GET', 'OPTIONS'],
      [BACKUP_STATUS_PATH]: ['GET', 'OPTIONS'],
      [BACKUP_PATH]: ['POST', 'OPTIONS'],
      [BACKUP_INSPECT_PATH]: ['POST', 'OPTIONS'],
    }[pathname]
    if (!routeMethods) {
      return jsonResponse(response, 404, { detail: 'Not found.' })
    }

    response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Access-Control-Allow-Methods', routeMethods.join(', '))
    response.setHeader(
      'Access-Control-Allow-Headers',
      'Accept, Content-Type, X-ControlTower-Filename, X-ControlTower-SHA256, X-ControlTower-USB-Drive, X-ControlTower-Backup-Password'
    )
    response.setHeader('Access-Control-Max-Age', '60')
    response.setHeader('Vary', 'Origin')
    if (request.headers['access-control-request-private-network'] === 'true') {
      response.setHeader('Access-Control-Allow-Private-Network', 'true')
    }

    if (request.method === 'OPTIONS') {
      if (request.headers['access-control-request-method'] !== routeMethods[0]) {
        response.setHeader('Allow', routeMethods.join(', '))
        return jsonResponse(response, 405, { detail: 'Method is not allowed for this route.' })
      }
      response.writeHead(204)
      return response.end()
    }
    if (request.method !== routeMethods[0]) {
      response.setHeader('Allow', routeMethods.join(', '))
      return jsonResponse(response, 405, { detail: 'Method is not allowed for this route.' })
    }

    if (pathname === BACKUP_INSPECT_PATH) {
      try {
        if (request.headers['content-type'] !== 'application/octet-stream') {
          throw new UsbCompanionRequestError(415, 'Backup inspection must use application/octet-stream.')
        }
        const filename = request.headers['x-controltower-filename']
        const encodedPassword = request.headers['x-controltower-backup-password']
        if (
          typeof filename !== 'string' ||
          !BACKUP_FILENAME_PATTERN.test(filename) ||
          typeof encodedPassword !== 'string' ||
          encodedPassword.length > 4096
        ) {
          throw new UsbCompanionRequestError(400, 'Backup inspection metadata is invalid.')
        }
        let password
        try {
          password = decodeURIComponent(encodedPassword)
        } catch {
          throw new UsbCompanionRequestError(400, 'Backup password encoding is invalid.')
        }
        if (password.trim().length < 16) {
          throw new UsbCompanionRequestError(400, 'Backup password must contain at least 16 characters.')
        }

        const archive = await readRequestBody(request, MAX_PREVIEW_ARCHIVE_BYTES)
        const preview = await inspectBackup(archive, password, filename)
        return jsonResponse(response, 200, { filename, ...preview })
      } catch (error) {
        const statusCode =
          error instanceof UsbCompanionRequestError
            ? error.status
            : Number.isInteger(error.status) && [400, 413].includes(error.status)
              ? error.status
              : 400
        return jsonResponse(response, statusCode, {
          detail: error.message || 'Backup archive could not be inspected.',
        })
      }
    }

    if (pathname === BACKUP_PATH) {
      try {
        if (request.headers['content-type'] !== 'application/octet-stream') {
          throw new UsbCompanionRequestError(415, 'Backup upload must use application/octet-stream.')
        }
        if (
          typeof request.headers['x-controltower-filename'] !== 'string' ||
          !BACKUP_FILENAME_PATTERN.test(request.headers['x-controltower-filename']) ||
          typeof request.headers['x-controltower-sha256'] !== 'string' ||
          !/^[a-f0-9]{64}$/.test(request.headers['x-controltower-sha256']) ||
          (request.headers['x-controltower-usb-drive'] !== undefined &&
            request.headers['x-controltower-usb-drive'] !== '' &&
            (typeof request.headers['x-controltower-usb-drive'] !== 'string' ||
              !/^[A-Z]:$/.test(request.headers['x-controltower-usb-drive'])))
        ) {
          throw new UsbCompanionRequestError(400, 'Backup transfer headers are invalid.')
        }
        const archive = await readRequestBody(request)
        const report = await saveBackup({
          filename: request.headers['x-controltower-filename'],
          archive,
          sha256: request.headers['x-controltower-sha256'],
          usbDrive: request.headers['x-controltower-usb-drive'],
        })
        return jsonResponse(response, 200, report)
      } catch (error) {
        const statusCode = error instanceof UsbCompanionRequestError ? error.status : 500
        if (statusCode === 500) {
          console.error('[CONTROLTOWER USB COMPANION] Backup copy failed:', error.message)
        }
        return jsonResponse(response, statusCode, {
          detail: error.message || 'Backup copy failed.',
        })
      }
    }

    try {
      if (pathname === BACKUP_STATUS_PATH) {
        return jsonResponse(response, 200, await readBackupStatus())
      }
      return jsonResponse(response, 200, publicDeviceStatus(await readStatus()))
    } catch (error) {
      console.error('[CONTROLTOWER USB COMPANION] Status query failed:', error.message)
      if (pathname === BACKUP_STATUS_PATH) {
        return jsonResponse(response, 500, { detail: 'Saved backup status could not be read.' })
      }
      return jsonResponse(response, 500, {
        status: 'UNAVAILABLE',
        detail: 'USB detection failed on the local companion.',
        devices: [],
        checkedAt: new Date().toISOString(),
        detectionSource: 'LOCAL_COMPANION',
      })
    }
  })
}
