import assert from 'node:assert/strict'
import { testCredential } from './helpers/test-auth.mjs'

const baseURL = process.env.CONTROLTOWER_API_URL
if (!baseURL) throw new Error('Set CONTROLTOWER_API_URL to an isolated CAP test service.')

async function postAction(action, credential) {
  const response = await fetch(`${baseURL}/${action}`, {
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
  const forbidden = await postAction(
    'runSecurityMonitor',
    testCredential('UNPRIVILEGED_TEST_USER')
  )
  assert.equal(forbidden.status, 403, 'Unprivileged users must not run the security monitor')

  const generated = await postAction(
    'runSecurityMonitor',
    testCredential('ADMINISTRATOR_TEST_USER')
  )
  assert.equal(generated.status, 200, JSON.stringify(generated.payload))
  assert.equal(generated.payload.overallStatus, 'HEALTHY')
  assert.equal(generated.payload.total, 2)
  assert.equal(generated.payload.passed, 2)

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
  assert.equal(dashboard.sourceAvailability.securityReport, true)
  assert.equal(dashboard.sourceAvailability.alertState, true)

  console.log(JSON.stringify({
    unprivilegedStatus: forbidden.status,
    generatedStatus: generated.payload.overallStatus,
    reportAvailable: dashboard.sourceAvailability.securityReport,
    alertStateAvailable: dashboard.sourceAvailability.alertState,
  }, null, 2))
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
