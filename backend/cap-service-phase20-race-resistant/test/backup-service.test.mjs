import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { path7z } from '7zip-bin-full'
import {
  ZipReader,
  ZipWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
} from '@zip.js/zip.js'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  BackupServiceError,
  createHostedBackupExport,
  createVerifiedBackups,
  getBackupConfigurationStatus,
  getBackupStatus,
  previewEncryptedBackupArchive,
  previewPasswordProtectedZipArchive,
  recoverEncryptedBackupArchive,
  requestUsbArchiveCopy,
  verifyEncryptedBackupArchive,
} from '../srv/lib/backup-service.js'

const BACKUP_PASSWORD = 'Regress!ControlTower-Backup-2026'

function createDatabase(filename) {
  mkdirSync(path.dirname(filename), { recursive: true })
  const database = new DatabaseSync(filename)
  database.exec('CREATE TABLE backup_fixture (value TEXT NOT NULL);')
  database.prepare('INSERT INTO backup_fixture (value) VALUES (?)').run('operational-data')
  database.close()
}

function createFixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'controltower-backup-test-'))
  const sources = path.join(root, 'sources')
  createDatabase(path.join(sources, 'application.sqlite'))
  createDatabase(path.join(sources, 'key-registry.sqlite'))
  createDatabase(path.join(sources, 'execution-ledger.sqlite'))

  const env = {
    CONTROLTOWER_BACKUP_LOCAL_DIR: path.join(root, 'local'),
    CONTROLTOWER_BACKUP_USB_DIR: path.join(root, 'usb'),
    CONTROLTOWER_BACKUP_PASSWORD: BACKUP_PASSWORD,
    CONTROLTOWER_BACKUP_RETENTION_DAYS: '30',
    CONTROLTOWER_BACKUP_REPORT_DIRECTORY: path.join(root, 'backup-status'),
    CONTROLTOWER_SECURITY_REPORT_DIRECTORY: path.join(root, 'security-monitor'),
    CONTROLTOWER_AUDIT_CHECKPOINT_DIRECTORY: path.join(root, 'checkpoints'),
    CDS_REQUIRES_DB_CREDENTIALS_URL: path.join(sources, 'application.sqlite'),
    CONTROLTOWER_KEY_DATABASE_PATH: path.join(sources, 'key-registry.sqlite'),
    CONTROLTOWER_SAP_EXECUTION_LEDGER_PATH: path.join(sources, 'execution-ledger.sqlite'),
  }
  mkdirSync(env.CONTROLTOWER_SECURITY_REPORT_DIRECTORY)
  mkdirSync(env.CONTROLTOWER_AUDIT_CHECKPOINT_DIRECTORY)
  writeFileSync(
    path.join(env.CONTROLTOWER_SECURITY_REPORT_DIRECTORY, 'security-report-1.json'),
    JSON.stringify({ overallStatus: 'HEALTHY' })
  )
  writeFileSync(
    path.join(env.CONTROLTOWER_AUDIT_CHECKPOINT_DIRECTORY, 'audit-checkpoint-1.json'),
    JSON.stringify({ sequence: 1 })
  )
  return {
    root,
    env,
    getUsbDeviceStatus: async () => ({
      status: 'CONNECTED',
      devices: [{ drive: 'E:', sizeBytes: 8000, freeBytes: 4000 }],
    }),
  }
}

test('waits for Windows host confirmation before accepting an external USB copy', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'controltower-usb-handoff-test-'))
  const requestDirectory = path.join(root, 'requests')
  const filename = 'controltower-backup-20260102T030405Z.ctbak'
  const archive = Buffer.from('encrypted archive fixture')

  try {
    const pendingCopy = requestUsbArchiveCopy({
      filename,
      archive,
      env: { CONTROLTOWER_BACKUP_USB_REQUEST_DIRECTORY: requestDirectory },
    })

    let requestPath
    for (let attempt = 0; attempt < 100; attempt += 1) {
      requestPath = readdirSync(requestDirectory)
        .map(name => path.join(requestDirectory, name))
        .find(name => /^request-[0-9a-f-]{36}\.json$/i.test(path.basename(name)))
      if (requestPath) break
      await new Promise(resolve => setTimeout(resolve, 10))
    }

    assert.ok(requestPath, 'backup copy request was not published')
    const request = JSON.parse(readFileSync(requestPath, 'utf8'))
    const result = {
      schemaVersion: 1,
      requestID: request.requestID,
      filename: request.filename,
      sha256: request.sha256,
      status: 'PASS',
      detail: 'Host copy verified.',
    }
    writeFileSync(
      path.join(requestDirectory, `result-${request.requestID}.json`),
      JSON.stringify(result),
    )

    assert.deepEqual(await pendingCopy, result)
    assert.deepEqual(readdirSync(requestDirectory), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('creates a password-protected standard ZIP PostgreSQL export and verifies its contents', async () => {
  const statements = []
  let released = false
  const client = {
    async query(sql, values) {
      statements.push({ sql, values })
      if (sql.startsWith('SELECT n.nspname AS table_schema')) {
        return { rows: [{ table_schema: 'public', table_name: 'requests' }] }
      }
      if (sql.startsWith('SELECT COALESCE(SUM(pg_total_relation_size')) {
        return { rows: [{ total_bytes: '1200' }] }
      }
      if (sql.includes('to_jsonb(source)')) {
        return values[1] === 0
          ? { rows: [{ row_json: '{"id":7,"amount":12345678901234567890}' }] }
          : { rows: [] }
      }
      return { rows: [] }
    },
    release() {
      released = true
    },
  }
  const result = await createHostedBackupExport({
    env: { CONTROLTOWER_BACKUP_PASSWORD: BACKUP_PASSWORD },
    now: () => new Date('2026-01-02T03:04:05.000Z'),
    pool: { connect: async () => client },
    postgresMode: () => true,
  })

  const archive = Buffer.from(result.archiveBase64, 'base64')
  const zipReader = new ZipReader(new Uint8ArrayReader(archive))
  const zipEntries = await zipReader.getEntries()
  const entryNames = zipEntries.map(entry => entry.filename)
  assert.ok(zipEntries.every(entry => entry.encrypted))
  const manifestBytes = await zipEntries
    .find(entry => entry.filename === 'postgres-export-manifest.json')
    .getData(new Uint8ArrayWriter(), { password: BACKUP_PASSWORD })
  const exportManifest = JSON.parse(Buffer.from(manifestBytes).toString('utf8'))
  const tableBytes = await zipEntries
    .find(entry => entry.filename === exportManifest.tables[0].entry)
    .getData(new Uint8ArrayWriter(), { password: BACKUP_PASSWORD })
  const tableLines = Buffer.from(tableBytes).toString('utf8').trim().split('\n')
  const preview = await previewPasswordProtectedZipArchive(archive, BACKUP_PASSWORD)
  await zipReader.close()

  assert.equal(archive.subarray(0, 4).toString('hex'), '504b0304')
  assert.match(result.filename, /^controltower-backup-20260102T030405Z-[0-9]+\.zip$/)
  assert.equal(result.sizeBytes, archive.length)
  assert.equal(result.sha256, createHash('sha256').update(archive).digest('hex'))
  assert.deepEqual(entryNames, [
    'postgres-export-manifest.json',
    'postgres/table-000001.jsonl',
  ])
  assert.deepEqual(exportManifest.tables, [
    { schema: 'public', table: 'requests', entry: 'postgres/table-000001.jsonl', rowCount: 1 },
  ])
  assert.equal(tableLines[0], '{"id":7,"amount":12345678901234567890}')
  assert.equal(preview.entries.find(entry => entry.name === exportManifest.tables[0].entry).kind, 'TEXT')
  assert.match(
    preview.entries.find(entry => entry.name === exportManifest.tables[0].entry).preview,
    /12345678901234567890/
  )
  await assert.rejects(
    previewPasswordProtectedZipArchive(archive, 'Wrong!ControlTower-Backup-2026'),
    /password is incorrect or the ZIP archive is damaged/
  )
  const plainZipWriter = new ZipWriter(new Uint8ArrayWriter())
  await plainZipWriter.add(
    'unprotected.json',
    new Uint8ArrayReader(Buffer.from('{"not":"encrypted"}'))
  )
  const unencryptedArchive = Buffer.from(await plainZipWriter.close())
  await assert.rejects(
    previewPasswordProtectedZipArchive(unencryptedArchive, BACKUP_PASSWORD),
    /password is incorrect or the ZIP archive is damaged/
  )

  const root = mkdtempSync(path.join(tmpdir(), 'controltower-zip-compatibility-'))
  try {
    const archivePath = path.join(root, result.filename)
    writeFileSync(archivePath, archive)
    const compatibility = spawnSync(path7z, ['t', `-p${BACKUP_PASSWORD}`, archivePath], {
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
    })
    assert.equal(compatibility.status, 0, compatibility.stderr || compatibility.stdout)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  assert.ok(statements.some(statement => statement.sql === 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'))
  assert.ok(statements.some(statement => statement.sql === 'ROLLBACK'))
  assert.equal(released, true)
})

test('rejects hosted exports when PostgreSQL or an encryption password is unavailable', async () => {
  await assert.rejects(
    createHostedBackupExport({
      env: { CONTROLTOWER_BACKUP_PASSWORD: BACKUP_PASSWORD },
      pool: { connect: async () => { throw new Error('must not connect') } },
      postgresMode: () => false,
    }),
    error => error instanceof BackupServiceError && error.status === 409
  )
  await assert.rejects(
    createHostedBackupExport({
      env: { CONTROLTOWER_BACKUP_PASSWORD: 'short' },
      pool: { connect: async () => { throw new Error('must not connect') } },
      postgresMode: () => true,
    }),
    error => error instanceof BackupServiceError && error.status === 503
  )
})

test('rejects hosted exports above the PostgreSQL snapshot size limit', async () => {
  let released = false
  const client = {
    async query(sql) {
      if (sql.startsWith('SELECT n.nspname AS table_schema')) {
        return { rows: [{ table_schema: 'public', table_name: 'requests' }] }
      }
      if (sql.startsWith('SELECT COALESCE(SUM(pg_total_relation_size')) {
        return { rows: [{ total_bytes: String(26 * 1024 * 1024) }] }
      }
      return { rows: [] }
    },
    release() {
      released = true
    },
  }

  await assert.rejects(
    createHostedBackupExport({
      env: { CONTROLTOWER_BACKUP_PASSWORD: BACKUP_PASSWORD },
      pool: { connect: async () => client },
      postgresMode: () => true,
    }),
    error => error instanceof BackupServiceError && error.status === 413
  )
  assert.equal(released, true)
})

test('creates encrypted, integrity-verified local and USB archives from operational sources', async () => {
  const { root, env, getUsbDeviceStatus } = createFixture()
  try {
    const result = await createVerifiedBackups({
      env,
      getUsbDeviceStatus,
      now: () => new Date('2026-01-02T03:04:05.000Z'),
    })
    const localPath = path.join(env.CONTROLTOWER_BACKUP_LOCAL_DIR, result.localArchive)
    const usbPath = path.join(env.CONTROLTOWER_BACKUP_USB_DIR, result.usbArchive)
    const localArchive = readFileSync(localPath)
    const usbArchive = readFileSync(usbPath)
    const manifest = verifyEncryptedBackupArchive(localArchive, BACKUP_PASSWORD)
    const preview = previewEncryptedBackupArchive(localArchive, BACKUP_PASSWORD)
    const entryNames = manifest.entries.map(entry => entry.name)

    assert.equal(result.overallStatus, 'HEALTHY')
    assert.equal(result.localArchive, result.usbArchive)
    assert.equal(localArchive.equals(usbArchive), true)
    assert.ok(entryNames.includes('application.sqlite'))
    assert.equal(
      preview.entries.find(entry => entry.name === 'application.sqlite').kind,
      'SQLITE'
    )
    assert.ok(entryNames.includes('signing-key-registry.sqlite'))
    assert.ok(entryNames.includes('execution-ledger.sqlite'))
    assert.ok(entryNames.includes('security-monitor/security-report-1.json'))
    assert.ok(entryNames.includes('audit-checkpoints/audit-checkpoint-1.json'))
    assert.equal(manifest.entries.some(entry => entry.name.includes('.cdsrc-private.json')), false)
    assert.equal(getBackupStatus(env).available, true)
    assert.equal(getBackupStatus(env).checks.find(check => check.name === 'SCHEDULED_TASK').status, 'NOT_CONFIGURED')
    assert.throws(
      () => verifyEncryptedBackupArchive(localArchive, 'Wrong!ControlTower-Backup-2026'),
      /password is incorrect or the archive is damaged/
    )

    const tampered = Buffer.from(localArchive)
    tampered[tampered.length - 1] ^= 1
    assert.throws(() => verifyEncryptedBackupArchive(tampered, BACKUP_PASSWORD))

    const recoveryDirectory = path.join(root, 'recovered')
    const recovered = recoverEncryptedBackupArchive(
      localArchive,
      BACKUP_PASSWORD,
      recoveryDirectory
    )
    assert.equal(recovered.entries, manifest.entries.length)
    const restoredDatabase = new DatabaseSync(
      path.join(recoveryDirectory, 'application.sqlite')
    )
    try {
      assert.equal(
        restoredDatabase.prepare('SELECT value FROM backup_fixture').get().value,
        'operational-data'
      )
    } finally {
      restoredDatabase.close()
    }
    assert.throws(
      () => recoverEncryptedBackupArchive(localArchive, BACKUP_PASSWORD, recoveryDirectory),
      /destination already exists/
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('creates only the local archive when removable drive E: is not connected', async () => {
  const { root, env } = createFixture()
  try {
    const result = await createVerifiedBackups({
      env,
      getUsbDeviceStatus: async () => ({
        status: 'NOT_CONNECTED',
        devices: [],
        detail: 'No Windows removable drives were detected.',
      }),
      now: () => new Date('2026-01-02T03:04:05.000Z'),
    })

    assert.equal(result.overallStatus, 'HEALTHY')
    assert.ok(result.localArchive)
    assert.equal(result.usbArchive, null)
    assert.equal(
      existsSync(path.join(env.CONTROLTOWER_BACKUP_LOCAL_DIR, result.localArchive)),
      true
    )
    assert.equal(existsSync(env.CONTROLTOWER_BACKUP_USB_DIR), false)
    const usbCheck = result.checks.find(check => check.name === 'USB_BACKUP')
    assert.equal(usbCheck.status, 'SKIPPED')
    assert.match(usbCheck.detail, /Drive E: was not detected/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('does not write to the configured USB destination when only another drive is detected', async () => {
  const { root, env } = createFixture()
  try {
    const result = await createVerifiedBackups({
      env,
      getUsbDeviceStatus: async () => ({
        status: 'CONNECTED',
        devices: [{ drive: 'F:', sizeBytes: 8000, freeBytes: 4000 }],
      }),
      now: () => new Date('2026-01-02T03:04:05.000Z'),
    })

    assert.equal(result.overallStatus, 'HEALTHY')
    assert.ok(result.localArchive)
    assert.equal(result.usbArchive, null)
    assert.equal(existsSync(env.CONTROLTOWER_BACKUP_USB_DIR), false)
    assert.match(
      result.checks.find(check => check.name === 'USB_BACKUP').detail,
      /Drive E: was not detected \(detected: F:\)/
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('refuses backup creation when encryption or destination configuration is missing', async () => {
  const { root, env } = createFixture()
  try {
    const incomplete = { ...env, CONTROLTOWER_BACKUP_PASSWORD: '' }
    assert.equal(getBackupConfigurationStatus(incomplete).configured, false)
    await assert.rejects(
      createVerifiedBackups({ env: incomplete }),
      error => error instanceof BackupServiceError && error.status === 503
    )
    assert.equal(existsSync(env.CONTROLTOWER_BACKUP_LOCAL_DIR), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('retention removes only old verified ControlTower archives', async () => {
  const { root, env, getUsbDeviceStatus } = createFixture()
  try {
    const first = await createVerifiedBackups({
      env,
      getUsbDeviceStatus,
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    })
    const oldArchiveTime = new Date('2025-11-01T00:00:00.000Z')
    for (const directory of [env.CONTROLTOWER_BACKUP_LOCAL_DIR, env.CONTROLTOWER_BACKUP_USB_DIR]) {
      utimesSync(path.join(directory, first.localArchive), oldArchiveTime, oldArchiveTime)
      const fakeOldArchive = path.join(directory, 'controltower-backup-20250101T000000Z.ctbak')
      writeFileSync(fakeOldArchive, 'not an authenticated ControlTower archive')
      utimesSync(fakeOldArchive, oldArchiveTime, oldArchiveTime)
      writeFileSync(path.join(directory, 'unrelated.txt'), 'preserve')
    }

    const second = await createVerifiedBackups({
      env,
      getUsbDeviceStatus,
      now: () => new Date('2026-02-20T00:00:00.000Z'),
    })

    for (const directory of [env.CONTROLTOWER_BACKUP_LOCAL_DIR, env.CONTROLTOWER_BACKUP_USB_DIR]) {
      assert.equal(existsSync(path.join(directory, first.localArchive)), false)
      assert.equal(existsSync(path.join(directory, 'controltower-backup-20250101T000000Z.ctbak')), true)
      assert.equal(readFileSync(path.join(directory, 'unrelated.txt'), 'utf8'), 'preserve')
      assert.equal(existsSync(path.join(directory, second.localArchive)), true)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('requires a strong backup password', () => {
  const status = getBackupConfigurationStatus({
    CONTROLTOWER_BACKUP_LOCAL_DIR: 'D:\\Backups',
    CONTROLTOWER_BACKUP_USB_DIR: 'E:\\Backups',
    CONTROLTOWER_BACKUP_PASSWORD: 'too-short',
    CONTROLTOWER_BACKUP_RETENTION_DAYS: '30',
  })
  assert.equal(status.configured, false)
  assert.match(status.reason, /backup password \(at least 16 characters\)/)
})

test('requires distinct local and USB backup destinations', () => {
  const status = getBackupConfigurationStatus({
    CONTROLTOWER_BACKUP_LOCAL_DIR: 'D:\\Backups',
    CONTROLTOWER_BACKUP_USB_DIR: 'd:\\backups',
    CONTROLTOWER_BACKUP_PASSWORD: BACKUP_PASSWORD,
    CONTROLTOWER_BACKUP_RETENTION_DAYS: '30',
  })
  assert.equal(status.configured, false)
  assert.match(status.reason, /different local and USB destination folders/)
})
