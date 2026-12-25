import test from 'node:test'
import assert from 'node:assert/strict'
import { getUsbCompanionStatus } from '../src/usb-companion.js'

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
