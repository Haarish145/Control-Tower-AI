import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canCreateHostedBackup,
  getUsbCompanionBackupStatus,
  getUsbCompanionStatus,
  inspectEncryptedBackupWithCompanion,
  sendHostedBackupToCompanion,
} from '../src/usb-companion.js'

const connectedStatus = {
  status: 'CONNECTED',
  detail: null,
  devices: [{ drive: 'E:', sizeBytes: 8000, freeBytes: 4000 }],
  checkedAt: '2026-12-25T12:00:00.000Z',
}

const response = (payload, ok = true) => ({
  ok,
  json: async () => payload,
})

test('enables backup without a USB, with one drive, and only after choosing among multiple drives', () => {
  assert.equal(
    canCreateHostedBackup({
      companionReachable: true,
      usbStatus: 'NOT_CONNECTED',
    }),
    true
  )
  assert.equal(
    canCreateHostedBackup({
      companionReachable: true,
      usbStatus: 'CONNECTED',
      usbDevices: [{ drive: 'E:' }],
    }),
    true
  )
  assert.equal(
    canCreateHostedBackup({
      companionReachable: true,
      usbStatus: 'CONNECTED',
      usbDevices: [],
    }),
    false
  )
  const multipleDrives = {
    companionReachable: true,
    usbStatus: 'CONNECTED',
    usbDevices: [{ drive: 'E:' }, { drive: 'F:' }],
  }
  assert.equal(canCreateHostedBackup(multipleDrives), false)
  assert.equal(
    canCreateHostedBackup({ ...multipleDrives, selectedUsbDrive: 'F:' }),
    true
  )
  assert.equal(
    canCreateHostedBackup({ ...multipleDrives, companionReachable: false, selectedUsbDrive: 'F:' }),
    false
  )
})

test('accepts validated local companion device status', async () => {
  const result = await getUsbCompanionStatus(
    async () => response(connectedStatus),
    'http://127.0.0.1:4317/v1/usb/status'
  )

  assert.deepEqual(result, {
    ...connectedStatus,
    detectionSource: 'LOCAL_COMPANION',
  })
})

test('reports when the local companion is not reachable or rejects the dashboard', async () => {
  const result = await getUsbCompanionStatus(
    async () => { throw new TypeError('fetch failed') }
  )

  assert.equal(result.status, 'UNAVAILABLE')
  assert.match(result.detail, /Start npm run usb:companion/)
})

test('fails closed for malformed local device metadata', async () => {
  const result = await getUsbCompanionStatus(async () =>
    response({
      ...connectedStatus,
      devices: [{ drive: '../data', sizeBytes: 8000, freeBytes: 4000 }],
    })
  )

  assert.equal(result.status, 'UNAVAILABLE')
  assert.match(result.detail, /invalid device metadata/)
  assert.deepEqual(result.devices, [])
})

test('validates the saved companion backup report', async () => {
  const notRun = { available: false, overallStatus: 'NOT_RUN' }
  assert.deepEqual(
    await getUsbCompanionBackupStatus(async () => response(notRun)),
    notRun
  )

  const report = {
    generatedAt: '2026-12-25T12:00:00.000Z',
    filename: 'controltower-backup-20261225T120000Z-123.ctbak',
    sha256: 'a'.repeat(64),
    overallStatus: 'PARTIAL',
    localArchive: { status: 'PASS' },
    usbArchive: { status: 'FAIL' },
  }
  const result = await getUsbCompanionBackupStatus(
    async () => response(report),
    'http://127.0.0.1:4317/v1/backups/status'
  )

  assert.deepEqual(result, report)
  assert.equal(
    await getUsbCompanionBackupStatus(async () =>
      response({ ...report, filename: '..\\outside.ctbak' })
    ),
    null
  )
})

test('transfers only a validated hosted archive and checks the companion copy result', async () => {
  const filename = 'controltower-backup-20261225T120000Z-123.zip'
  const sha256 = 'a'.repeat(64)
  const archiveBase64 = Buffer.from('encrypted archive').toString('base64')
  let requestOptions
  const report = {
    generatedAt: '2026-12-25T12:00:00.000Z',
    filename,
    sha256,
    overallStatus: 'PASS',
    localArchive: { status: 'PASS' },
    usbArchive: { status: 'PASS' },
  }
  const result = await sendHostedBackupToCompanion({
    archiveBase64,
    filename,
    sha256,
    usbDrive: 'E:',
    url: 'http://127.0.0.1:4317/v1/backups',
    fetchImpl: async (url, options) => {
      requestOptions = { url, ...options }
      return response(report)
    },
  })

  assert.deepEqual(result, report)
  assert.equal(requestOptions.method, 'POST')
  assert.equal(requestOptions.headers['X-ControlTower-USB-Drive'], 'E:')
  assert.deepEqual(
    [...requestOptions.body],
    [...Buffer.from('encrypted archive')]
  )
  await assert.rejects(
    sendHostedBackupToCompanion({
      archiveBase64,
      filename,
      sha256: 'invalid',
      usbDrive: 'E:',
      fetchImpl: async () => response(report),
    }),
    /invalid transfer metadata/
  )
})

test('allows an encrypted local-only transfer when no USB drive is selected', async () => {
  const filename = 'controltower-backup-20261225T120000Z-123.zip'
  const sha256 = 'a'.repeat(64)
  let requestHeaders
  const report = {
    generatedAt: '2026-12-25T12:00:00.000Z',
    filename,
    sha256,
    overallStatus: 'PARTIAL',
    localArchive: { status: 'PASS' },
    usbArchive: { status: 'SKIPPED' },
  }
  const result = await sendHostedBackupToCompanion({
    archiveBase64: Buffer.from('encrypted archive').toString('base64'),
    filename,
    sha256,
    url: 'http://127.0.0.1:4317/v1/backups',
    fetchImpl: async (url, options) => {
      requestHeaders = options.headers
      return response(report)
    },
  })

  assert.equal(result.usbArchive.status, 'SKIPPED')
  assert.equal(Object.hasOwn(requestHeaders, 'X-ControlTower-USB-Drive'), false)
})

test('explains how to refresh an outdated companion after it rejects backup headers', async () => {
  await assert.rejects(
    sendHostedBackupToCompanion({
      archiveBase64: Buffer.from('encrypted archive').toString('base64'),
      filename: 'controltower-backup-20261225T120000Z.zip',
      sha256: 'a'.repeat(64),
      fetchImpl: async () =>
        response({ detail: 'Backup transfer headers are invalid.' }, false),
    }),
    /USB companion appears outdated.*npm run usb:companion:install/
  )
})

test('previews an encrypted archive only through the local companion', async () => {
  const file = {
    name: 'controltower-backup-20261225T120000Z.zip',
    size: 12,
    content: 'encrypted-data',
  }
  const password = 'Pässword!Backup-2026'
  let request
  const result = await inspectEncryptedBackupWithCompanion({
    file,
    password,
    url: 'http://127.0.0.1:4317/v1/backups/inspect',
    fetchImpl: async (url, options) => {
      request = { url, ...options }
      return response({
        filename: file.name,
        generatedAt: '2026-12-25T12:00:00.000Z',
        entries: [
          {
            name: 'postgres/table-000001.jsonl',
            sizeBytes: 32,
            kind: 'TEXT',
            preview: '{"id":1}\n',
            previewTruncated: false,
          },
        ],
      })
    },
  })

  assert.equal(result.entries[0].name, 'postgres/table-000001.jsonl')
  assert.equal(request.body, file)
  assert.equal(request.url, 'http://127.0.0.1:4317/v1/backups/inspect')
  assert.equal(
    request.headers['X-ControlTower-Backup-Password'],
    encodeURIComponent(password)
  )
  assert.equal(request.headers.Authorization, undefined)
})
