import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { testCredential } from './helpers/test-auth.mjs'
import { verifyEncryptedBackupArchive } from '../srv/lib/backup-service.js'

const baseURL = process.env.CONTROLTOWER_API_URL
if (!baseURL) throw new Error('Set CONTROLTOWER_API_URL to an isolated CAP test service.')

async function createBackup(credential) {
  const response = await fetch(`${baseURL}/createVerifiedBackups`, {
    method: 'POST',
    headers: {
      Authorization: credential,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  })
  return { status: response.status, payload: await response.json() }
}

async function main() {
  const forbidden = await createBackup(testCredential('UNPRIVILEGED_TEST_USER'))
  assert.equal(forbidden.status, 403, 'Unprivileged users must not create backup archives')

  const generated = await createBackup(testCredential('ADMINISTRATOR_TEST_USER'))
  assert.equal(generated.status, 200, JSON.stringify(generated.payload))
  assert.equal(generated.payload.overallStatus, 'HEALTHY')
  assert.ok(generated.payload.localArchive)
  assert.ok(generated.payload.usbArchive)

  const localDirectory = process.env.CONTROLTOWER_BACKUP_LOCAL_DIR
  const usbDirectory = process.env.CONTROLTOWER_BACKUP_USB_DIR
  const localArchives = readdirSync(localDirectory).filter(name => name.endsWith('.ctbak'))
  const usbArchives = readdirSync(usbDirectory).filter(name => name.endsWith('.ctbak'))
  assert.ok(localArchives.includes(generated.payload.localArchive))
  assert.ok(usbArchives.includes(generated.payload.usbArchive))
  const localArchive = readFileSync(path.join(localDirectory, generated.payload.localArchive))
  const usbArchive = readFileSync(path.join(usbDirectory, generated.payload.usbArchive))
  assert.deepEqual(localArchive, usbArchive)
  const manifest = verifyEncryptedBackupArchive(
    localArchive,
    process.env.CONTROLTOWER_BACKUP_PASSWORD
  )
  assert.ok(manifest.entries.length > 0)

  const dashboardResponse = await fetch(`${baseURL}/getSecurityDashboard()`, {
    headers: {
      Authorization: testCredential('ADMINISTRATOR_TEST_USER'),
      Accept: 'application/json',
    },
  })
  assert.equal(dashboardResponse.status, 200)
  const envelope = await dashboardResponse.json()
  const dashboard = typeof envelope.value === 'string'
    ? JSON.parse(envelope.value)
    : envelope.value
  assert.equal(dashboard.backup.available, true)
  assert.equal(dashboard.backup.overallStatus, 'HEALTHY')
  assert.equal(dashboard.backup.checks.find(check => check.name === 'USB_BACKUP').status, 'PASS')
  assert.equal(existsSync(path.join(localDirectory, '.cdsrc-private.json')), false)

  console.log(JSON.stringify({
    unprivilegedStatus: forbidden.status,
    backupStatus: generated.payload.overallStatus,
    localArchiveCreated: true,
    usbArchiveVerified: true,
    dashboardStatus: dashboard.backup.overallStatus,
  }, null, 2))
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
