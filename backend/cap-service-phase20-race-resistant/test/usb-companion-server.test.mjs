import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createUsbCompanionServer,
  parseUsbCompanionAllowedOrigins,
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

test('serves read-only device status only to an allowed origin on loopback', async () => {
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
