import test from 'node:test'
import assert from 'node:assert/strict'
import {
  getUsbDeviceStatus,
  parseRemovableDriveList,
} from '../srv/lib/usb-device-monitor.js'

const fixedNow = () => new Date('2026-12-16T17:50:00.000Z')

test('parses Windows removable-drive metadata without volume labels', () => {
  assert.deepEqual(
    parseRemovableDriveList('[{"drive":"e:","sizeBytes":8000,"freeBytes":4000}]'),
    [{ drive: 'E:', sizeBytes: 8000, freeBytes: 4000 }]
  )
})

test('reports connected removable drives from the Windows host', async () => {
  let command
  const result = await getUsbDeviceStatus({
    platform: 'win32',
    now: fixedNow,
    runCommand: async (...args) => {
      command = args
      return {
        stdout: '[{"drive":"E:","sizeBytes":8000,"freeBytes":4000}]',
      }
    },
  })

  assert.equal(result.status, 'CONNECTED')
  assert.equal(result.devices[0].drive, 'E:')
  assert.equal(result.checkedAt, '2026-12-16T17:50:00.000Z')
  assert.equal(command[0], 'powershell.exe')
  assert.ok(command[1].includes('-NoProfile'))
  assert.equal(command[2].timeout, 5000)
})

test('distinguishes no removable device from an unavailable Windows monitor', async () => {
  const result = await getUsbDeviceStatus({
    platform: 'win32',
    now: fixedNow,
    runCommand: async () => ({ stdout: '[]' }),
  })

  assert.equal(result.status, 'NOT_CONNECTED')
  assert.deepEqual(result.devices, [])

  const unconfiguredHost = await getUsbDeviceStatus({
    platform: 'linux',
    now: fixedNow,
  })
  assert.equal(unconfiguredHost.status, 'UNAVAILABLE')
  assert.match(unconfiguredHost.detail, /local USB companion/)

  const missingHostReport = await getUsbDeviceStatus({
    platform: 'linux',
    now: fixedNow,
    hostStatusFile: 'missing-status.json',
    readHostStatusFile: () => {
      const error = new Error('missing')
      error.code = 'ENOENT'
      throw error
    },
  })
  assert.equal(missingHostReport.status, 'UNAVAILABLE')
  assert.match(missingHostReport.detail, /host reporter and report path/)
})

test('uses the fresh Windows host report for Linux-container device status', async () => {
  const result = await getUsbDeviceStatus({
    platform: 'linux',
    now: fixedNow,
    hostStatusFile: 'host-status.json',
    readHostStatusFile: () => JSON.stringify({
      schemaVersion: 1,
      status: 'CONNECTED',
      checkedAt: '2026-12-16T17:49:55.000Z',
      devices: [{ drive: 'E:', sizeBytes: 8000, freeBytes: 4000 }],
      detail: 'Windows removable drive detected.',
    }),
  })

  assert.equal(result.status, 'CONNECTED')
  assert.equal(result.detectionSource, 'WINDOWS_HOST')
  assert.deepEqual(result.devices, [
    { drive: 'E:', sizeBytes: 8000, freeBytes: 4000 },
  ])
  assert.equal(result.checkedAt, '2026-12-16T17:49:55.000Z')
})

test('reports an ejected USB from the host even when Docker retains its bind mount', async () => {
  const result = await getUsbDeviceStatus({
    platform: 'linux',
    now: fixedNow,
    hostStatusFile: 'host-status.json',
    readHostStatusFile: () => JSON.stringify({
      schemaVersion: 1,
      status: 'NOT_CONNECTED',
      checkedAt: '2026-12-16T17:49:58.000Z',
      devices: [],
      detail: 'No Windows removable drives were detected.',
    }),
  })

  assert.equal(result.status, 'NOT_CONNECTED')
  assert.deepEqual(result.devices, [])
})

test('rejects stale Windows host reports instead of showing an outdated connection', async () => {
  const result = await getUsbDeviceStatus({
    platform: 'linux',
    now: fixedNow,
    hostStatusFile: 'host-status.json',
    readHostStatusFile: () => JSON.stringify({
      schemaVersion: 1,
      status: 'CONNECTED',
      checkedAt: '2026-12-16T17:49:00.000Z',
      devices: [{ drive: 'E:', sizeBytes: 8000, freeBytes: 4000 }],
    }),
  })

  assert.equal(result.status, 'UNAVAILABLE')
  assert.match(result.detail, /report is stale/)
})

test('fails explicitly when the Windows device query returns malformed data', async () => {
  const previousError = console.error
  console.error = () => {}

  try {
    const result = await getUsbDeviceStatus({
      platform: 'win32',
      now: fixedNow,
      runCommand: async () => ({ stdout: 'not-json' }),
    })
    assert.equal(result.status, 'UNAVAILABLE')
    assert.match(result.detail, /detection failed/)
  } finally {
    console.error = previousError
  }
})

test('rejects invalid drive identifiers and capacities', () => {
  assert.throws(
    () => parseRemovableDriveList('[{"drive":"\\\\\\\\server"}]'),
    /invalid drive identifier/
  )
  assert.throws(
    () => parseRemovableDriveList('[{"drive":"E:","sizeBytes":-1}]'),
    /invalid capacity/
  )
})
