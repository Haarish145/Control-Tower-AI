import test from 'node:test'
import assert from 'node:assert/strict'
import { testCredential } from './helpers/test-auth.mjs'

const baseURL = process.env.CONTROLTOWER_API_URL
if (!baseURL) throw new Error('Set CONTROLTOWER_API_URL to an isolated CAP test service.')
const authorization = testCredential('ADMINISTRATOR_TEST_USER')

test('authenticated security dashboard reports live USB detection status', async () => {
  const response = await fetch(`${baseURL}/getSecurityDashboard()`, {
    headers: {
      Authorization: authorization,
      Accept: 'application/json',
    },
  })
  const text = await response.text()
  assert.equal(response.status, 200, `Dashboard returned HTTP ${response.status}: ${text}`)

  const payload = JSON.parse(text)
  const dashboard = typeof payload.value === 'string'
    ? JSON.parse(payload.value)
    : payload.value
  assert.ok(dashboard?.report)
  assert.ok(dashboard?.usbDevice)
  assert.ok([
    'CONNECTED',
    'NOT_CONNECTED',
    'UNAVAILABLE',
  ].includes(dashboard.usbDevice.status))
  assert.ok(Number.isFinite(Date.parse(dashboard.usbDevice.checkedAt)))
  assert.equal(
    dashboard.sourceAvailability.removableStorage,
    dashboard.usbDevice.status !== 'UNAVAILABLE'
  )
  if (!dashboard.sourceAvailability.securityReport) {
    assert.equal(dashboard.report.overallStatus, 'UNKNOWN')
    assert.equal(dashboard.report.passed, 0)
    assert.equal(dashboard.report.failed, 0)
    assert.equal(dashboard.report.total, 0)
    assert.deepEqual(dashboard.report.checks, [])
  }

  for (const device of dashboard.usbDevice.devices) {
    assert.match(device.drive, /^[A-Z]:$/)
    assert.equal('volumeLabel' in device, false)
  }

  console.log(JSON.stringify({
    usbStatus: dashboard.usbDevice.status,
    drives: dashboard.usbDevice.devices.map(device => device.drive),
  }))
})
