import test from 'node:test'
import assert from 'node:assert/strict'
import { getNeonPitrStatus } from '../srv/lib/neon-pitr-status.js'

const env = {
  NEON_API_KEY: 'test-neon-api-key',
  NEON_PROJECT_ID: 'aged-wildflower-123456',
}

function response(project, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ project }),
  }
}

test('reports configured Neon point-in-time history without claiming a restore test', async () => {
  let requestedURL
  let authorization
  const status = await getNeonPitrStatus({
    env,
    useCache: false,
    fetchImpl: async (url, options) => {
      requestedURL = url
      authorization = options.headers.Authorization
      return response({
        id: env.NEON_PROJECT_ID,
        history_retention_seconds: 21600,
      })
    },
  })

  assert.equal(requestedURL, 'https://console.neon.tech/api/v2/projects/aged-wildflower-123456')
  assert.equal(authorization, `Bearer ${env.NEON_API_KEY}`)
  assert.equal(status.available, true)
  assert.equal(status.status, 'PITR_ENABLED')
  assert.equal(status.historyRetentionSeconds, 21600)
  assert.equal(status.historyRetentionLabel, '6 hours')
  assert.match(status.detail, /restore drill has not been performed/)
})

test('reports disabled PITR as unavailable', async () => {
  const status = await getNeonPitrStatus({
    env,
    useCache: false,
    fetchImpl: async () => response({
      id: env.NEON_PROJECT_ID,
      history_retention_seconds: 0,
    }),
  })

  assert.equal(status.available, false)
  assert.equal(status.status, 'PITR_DISABLED')
})

test('does not contact Neon when required settings are missing', async () => {
  let called = false
  const status = await getNeonPitrStatus({
    env: {},
    fetchImpl: async () => {
      called = true
      return response({})
    },
  })

  assert.equal(called, false)
  assert.equal(status.status, 'NOT_CONFIGURED')
})

test('reports provider authorization errors without exposing response content', async () => {
  const status = await getNeonPitrStatus({
    env,
    useCache: false,
    fetchImpl: async () => response({}, 403),
  })

  assert.equal(status.available, false)
  assert.equal(status.status, 'API_ERROR')
  assert.match(status.detail, /HTTP 403/)
  assert.equal(status.detail.includes(env.NEON_API_KEY), false)
})

test('rejects project responses that do not match the configured project', async () => {
  const status = await getNeonPitrStatus({
    env,
    useCache: false,
    fetchImpl: async () => response({
      id: 'different-project',
      history_retention_seconds: 21600,
    }),
  })

  assert.equal(status.available, false)
  assert.equal(status.status, 'INVALID_RESPONSE')
})
