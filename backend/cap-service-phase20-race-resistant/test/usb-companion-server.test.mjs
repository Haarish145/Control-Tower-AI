import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  createUsbCompanionServer,
  parseUsbCompanionAllowedOrigins,
  writeVerifiedBackupCopies,
} from '../srv/lib/usb-companion-server.js'

const dashboardOrigin = 'https://controltower.example'
const connectedStatus = {
  status: 'CONNECTED',
  detail: null,
  devices: [{ drive: 'E:', sizeBytes: 8000, freeBytes: 4000 }],
  checkedAt: '2026-12-25T12:00:00.000Z',
}

async function withServer(server, run) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address()
    return await run(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
    })
  }
}

test('requires exact secure dashboard origins in the companion allowlist', () => {
  assert.deepEqual(
    [...parseUsbCompanionAllowedOrigins('https://controltower.example')],
    [dashboardOrigin]
  )
  assert.throws(() => parseUsbCompanionAllowedOrigins(''), /exact HTTPS origin/)
  assert.throws(
    () => parseUsbCompanionAllowedOrigins('https://controltower.example/path'),
    /exact HTTPS origin/
  )
  assert.throws(
    () => parseUsbCompanionAllowedOrigins('http://dashboard.example'),
    /exact HTTPS origin/
  )
})

test('serves device status only to an allowed origin on loopback', async () => {
  const server = createUsbCompanionServer({
    allowedOrigins: new Set([dashboardOrigin]),
    readStatus: async () => connectedStatus,
  })

  await withServer(server, async url => {
    const response = await fetch(`${url}/v1/usb/status`, {
      headers: { Origin: dashboardOrigin },
    })
    const payload = await response.json()

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('access-control-allow-origin'), dashboardOrigin)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(payload, {
      ...connectedStatus,
      detectionSource: 'LOCAL_COMPANION',
    })

    const denied = await fetch(`${url}/v1/usb/status`, {
      headers: { Origin: 'https://untrusted.example' },
    })
    assert.equal(denied.status, 403)
    assert.equal(denied.headers.get('access-control-allow-origin'), null)

    const missingOrigin = await fetch(`${url}/v1/usb/status`)
    assert.equal(missingOrigin.status, 403)

    const wrongPath = await fetch(`${url}/unrestricted`, {
      headers: { Origin: dashboardOrigin },
    })
    assert.equal(wrongPath.status, 404)
  })
})

test('answers an allowlisted private-network preflight without enabling writes', async () => {
  const server = createUsbCompanionServer({
    allowedOrigins: new Set([dashboardOrigin]),
    readStatus: async () => connectedStatus,
  })

  await withServer(server, async url => {
    const response = await fetch(`${url}/v1/usb/status`, {
      method: 'OPTIONS',
      headers: {
        Origin: dashboardOrigin,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    })

    assert.equal(response.status, 204)
    assert.equal(response.headers.get('access-control-allow-private-network'), 'true')

    const deniedMethod = await fetch(`${url}/v1/usb/status`, {
      method: 'OPTIONS',
      headers: {
        Origin: dashboardOrigin,
        'Access-Control-Request-Method': 'POST',
      },
    })
    assert.equal(deniedMethod.status, 405)
  })
})

test('writes and verifies separate Downloads and selected USB archive copies', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'controltower-companion-backup-'))
  const downloads = path.join(root, 'Downloads')
  const usbDirectory = path.join(root, 'USB')
  const archive = Buffer.from('encrypted archive fixture')
  const filename = 'controltower-backup-20260102T030405Z-123.zip'
  const sha256 = createHash('sha256').update(archive).digest('hex')

  try {
    const report = await writeVerifiedBackupCopies({
      filename,
      archive,
      sha256,
      usbDrive: 'E:',
      getDownloadsDirectory: async () => downloads,
      getUsbBackupDirectory: () => usbDirectory,
      readStatus: async () => connectedStatus,
      now: () => new Date('2026-01-02T03:04:05.000Z'),
    })
    const localPath = path.join(downloads, 'Control Tower Backups', filename)
    const usbPath = path.join(usbDirectory, filename)

    assert.equal(report.overallStatus, 'PASS')
    assert.equal(report.localArchive.status, 'PASS')
    assert.equal(report.usbArchive.status, 'PASS')
    assert.equal(createHash('sha256').update(readFileSync(localPath)).digest('hex'), sha256)
    assert.equal(createHash('sha256').update(readFileSync(usbPath)).digest('hex'), sha256)
    assert.ok(existsSync(path.join(downloads, 'Control Tower Backups', '.controltower-backup-status.json')))

    const duplicate = await writeVerifiedBackupCopies({
      filename,
      archive,
      sha256,
      usbDrive: 'E:',
      getDownloadsDirectory: async () => downloads,
      getUsbBackupDirectory: () => usbDirectory,
      readStatus: async () => connectedStatus,
    })
    assert.equal(duplicate.overallStatus, 'FAIL')
    assert.equal(readFileSync(localPath).toString(), archive.toString())
    assert.equal(readFileSync(usbPath).toString(), archive.toString())

    await assert.rejects(
      writeVerifiedBackupCopies({
        filename: 'controltower-backup-20260102T030405Z-124.zip',
        archive,
        sha256: '0'.repeat(64),
        usbDrive: 'E:',
        getDownloadsDirectory: async () => downloads,
        getUsbBackupDirectory: () => usbDirectory,
        readStatus: async () => connectedStatus,
      }),
      /SHA-256 verification failed/
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('keeps the verified Downloads copy and reports a USB disconnect as partial', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'controltower-companion-disconnect-'))
  const archive = Buffer.from('encrypted archive fixture')
  const filename = 'controltower-backup-20260102T030405Z.zip'
  const sha256 = createHash('sha256').update(archive).digest('hex')

  try {
    const report = await writeVerifiedBackupCopies({
      filename,
      archive,
      sha256,
      usbDrive: 'E:',
      getDownloadsDirectory: async () => path.join(root, 'Downloads'),
      getUsbBackupDirectory: () => path.join(root, 'USB'),
      readStatus: async () => ({
        ...connectedStatus,
        status: 'NOT_CONNECTED',
        devices: [],
      }),
    })
    assert.equal(report.overallStatus, 'PARTIAL')
    assert.equal(report.localArchive.status, 'PASS')
    assert.equal(report.usbArchive.status, 'FAIL')
    assert.match(report.usbArchive.detail, /no longer connected/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('stores a local-only archive when no removable USB drive is connected', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'controltower-companion-no-usb-'))
  const downloads = path.join(root, 'Downloads')
  const archive = Buffer.from('encrypted archive fixture')
  const filename = 'controltower-backup-20260102T030405Z.ctbak'
  const sha256 = createHash('sha256').update(archive).digest('hex')

  try {
    const report = await writeVerifiedBackupCopies({
      filename,
      archive,
      sha256,
      usbDrive: '',
      getDownloadsDirectory: async () => downloads,
      getUsbBackupDirectory: () => {
        throw new Error('USB destination must not be used without a selected drive.')
      },
      readStatus: async () => ({
        ...connectedStatus,
        status: 'NOT_CONNECTED',
        devices: [],
      }),
    })

    assert.equal(report.overallStatus, 'PARTIAL')
    assert.equal(report.localArchive.status, 'PASS')
    assert.equal(report.usbArchive.status, 'SKIPPED')
    assert.match(report.usbArchive.detail, /No external USB drive is connected/)
    assert.ok(existsSync(path.join(downloads, 'Control Tower Backups', filename)))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('accepts hosted archive transfer only from the allowed origin and validates its response', async () => {
  const archive = Buffer.from('encrypted archive fixture')
  const filename = 'controltower-backup-20260102T030405Z-123.zip'
  const sha256 = createHash('sha256').update(archive).digest('hex')
  let saveCalls = 0
  const server = createUsbCompanionServer({
    allowedOrigins: new Set([dashboardOrigin]),
    readStatus: async () => connectedStatus,
    readBackupStatus: async () => ({ available: false, overallStatus: 'NOT_RUN' }),
    saveBackup: async options => {
      saveCalls += 1
      assert.equal(options.filename, filename)
      assert.equal(options.sha256, sha256)
      assert.deepEqual(options.archive, archive)
      if (options.usbDrive) assert.equal(options.usbDrive, 'E:')
      return {
        generatedAt: '2026-01-02T03:04:05.000Z',
        filename,
        sha256,
        overallStatus: options.usbDrive ? 'PASS' : 'PARTIAL',
        localArchive: { status: 'PASS' },
        usbArchive: { status: options.usbDrive ? 'PASS' : 'SKIPPED' },
      }
    },
  })

  await withServer(server, async url => {
    const preflight = await fetch(`${url}/v1/backups`, {
      method: 'OPTIONS',
      headers: {
        Origin: dashboardOrigin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Private-Network': 'true',
      },
    })
    assert.equal(preflight.status, 204)
    assert.match(preflight.headers.get('access-control-allow-headers'), /X-ControlTower-SHA256/)

    const response = await fetch(`${url}/v1/backups`, {
      method: 'POST',
      headers: {
        Origin: dashboardOrigin,
        'Content-Type': 'application/octet-stream',
        'X-ControlTower-Filename': filename,
        'X-ControlTower-SHA256': sha256,
        'X-ControlTower-USB-Drive': 'E:',
      },
      body: archive,
    })
    const payload = await response.json()
    assert.equal(response.status, 200)
    assert.equal(payload.overallStatus, 'PASS')

    const localOnlyResponse = await fetch(`${url}/v1/backups`, {
      method: 'POST',
      headers: {
        Origin: dashboardOrigin,
        'Content-Type': 'application/octet-stream',
        'X-ControlTower-Filename': filename,
        'X-ControlTower-SHA256': sha256,
      },
      body: archive,
    })
    const localOnlyPayload = await localOnlyResponse.json()
    assert.equal(localOnlyResponse.status, 200)
    assert.equal(localOnlyPayload.usbArchive.status, 'SKIPPED')

    const invalidHeaders = await fetch(`${url}/v1/backups`, {
      method: 'POST',
      headers: {
        Origin: dashboardOrigin,
        'Content-Type': 'application/octet-stream',
        'X-ControlTower-Filename': '..\\outside.ctbak',
        'X-ControlTower-SHA256': sha256,
        'X-ControlTower-USB-Drive': 'E:',
      },
      body: archive,
    })
    assert.equal(invalidHeaders.status, 400)

    const denied = await fetch(`${url}/v1/backups`, {
      method: 'POST',
      headers: { Origin: 'https://untrusted.example' },
      body: archive,
    })
    assert.equal(denied.status, 403)
    assert.equal(saveCalls, 2)

    const statusResponse = await fetch(`${url}/v1/backups/status`, {
      headers: { Origin: dashboardOrigin },
    })
    assert.equal(statusResponse.status, 200)
    assert.equal((await statusResponse.json()).overallStatus, 'NOT_RUN')
  })
})

test('decrypts preview requests locally without exposing the password in the response', async () => {
  const archive = Buffer.from('encrypted archive fixture')
  const filename = 'controltower-backup-20260102T030405Z.zip'
  const password = 'LocalOnly!Backup-Password-2026'
  let inspectCalls = 0
  const server = createUsbCompanionServer({
    allowedOrigins: new Set([dashboardOrigin]),
    inspectBackup: (receivedArchive, receivedPassword, receivedFilename) => {
      inspectCalls += 1
      assert.deepEqual(receivedArchive, archive)
      assert.equal(receivedPassword, password)
      assert.equal(receivedFilename, filename)
      return {
        generatedAt: '2026-01-02T03:04:05.000Z',
        entries: [
          {
            name: 'postgres/table-000001.jsonl',
            sizeBytes: 32,
            kind: 'TEXT',
            preview: '{"id":1}\n',
            previewTruncated: false,
          },
        ],
      }
    },
  })

  await withServer(server, async url => {
    const preflight = await fetch(`${url}/v1/backups/inspect`, {
      method: 'OPTIONS',
      headers: {
        Origin: dashboardOrigin,
        'Access-Control-Request-Method': 'POST',
      },
    })
    assert.equal(preflight.status, 204)
    assert.match(
      preflight.headers.get('access-control-allow-headers'),
      /X-ControlTower-Backup-Password/
    )

    const response = await fetch(`${url}/v1/backups/inspect`, {
      method: 'POST',
      headers: {
        Origin: dashboardOrigin,
        'Content-Type': 'application/octet-stream',
        'X-ControlTower-Filename': filename,
        'X-ControlTower-Backup-Password': encodeURIComponent(password),
      },
      body: archive,
    })
    const payload = await response.json()
    assert.equal(response.status, 200)
    assert.equal(payload.filename, filename)
    assert.equal(payload.entries[0].preview, '{"id":1}\n')
    assert.equal(JSON.stringify(payload).includes(password), false)

    const invalidPassword = await fetch(`${url}/v1/backups/inspect`, {
      method: 'POST',
      headers: {
        Origin: dashboardOrigin,
        'Content-Type': 'application/octet-stream',
        'X-ControlTower-Filename': filename,
        'X-ControlTower-Backup-Password': 'short',
      },
      body: archive,
    })
    assert.equal(invalidPassword.status, 400)
    assert.equal(inspectCalls, 1)
  })
})
