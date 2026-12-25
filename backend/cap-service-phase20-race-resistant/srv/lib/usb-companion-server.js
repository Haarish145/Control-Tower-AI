import { createServer } from 'node:http'
import { getUsbDeviceStatus } from './usb-device-monitor.js'

const STATUS_PATH = '/v1/usb/status'
const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost'])

export function parseUsbCompanionAllowedOrigins(value) {
  const entries = String(value ?? '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean)

  if (!entries.length) {
    throw new Error(
      'Set CONTROLTOWER_USB_COMPANION_ALLOWED_ORIGINS to an exact HTTPS origin for the dashboard before starting the companion.'
    )
  }

  const origins = new Set()
  for (const entry of entries) {
    let url
    try {
      url = new URL(entry)
    } catch {
      throw new Error(`Invalid USB companion dashboard origin: ${entry}`)
    }

    const localHttpOrigin =
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(url.hostname)
    if (
      url.origin !== entry ||
      url.username ||
      url.password ||
      (url.protocol !== 'https:' && !localHttpOrigin)
    ) {
      throw new Error(
        `USB companion origin must be an exact HTTPS origin (or local HTTP origin): ${entry}`
      )
    }
    origins.add(url.origin)
  }

  return origins
}

function jsonResponse(response, statusCode, value) {
  response.writeHead(statusCode, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify(value))
}

function isLoopbackHost(hostHeader, port) {
  if (typeof hostHeader !== 'string') return false
  try {
    const host = new URL(`http://${hostHeader}`)
    return (
      ALLOWED_HOSTS.has(host.hostname) &&
      Number(host.port) === Number(port) &&
      !host.username &&
      !host.password
    )
  } catch {
    return false
  }
}

function publicDeviceStatus(status) {
  const checkedAt = new Date(status.checkedAt)
  if (
    !['CONNECTED', 'NOT_CONNECTED', 'UNAVAILABLE'].includes(status.status) ||
    !Number.isFinite(checkedAt.getTime()) ||
    !Array.isArray(status.devices)
  ) {
    throw new Error('USB monitor returned an invalid status.')
  }

  const devices = status.devices.map(device => {
    if (
      !device ||
      !/^[A-Z]:$/.test(device.drive) ||
      (device.sizeBytes !== null &&
        (!Number.isFinite(device.sizeBytes) || device.sizeBytes < 0)) ||
      (device.freeBytes !== null &&
        (!Number.isFinite(device.freeBytes) || device.freeBytes < 0))
    ) {
      throw new Error('USB monitor returned invalid removable-drive metadata.')
    }
    return {
      drive: device.drive,
      sizeBytes: device.sizeBytes,
      freeBytes: device.freeBytes,
    }
  })

  return {
    status: status.status,
    detail: typeof status.detail === 'string' ? status.detail : null,
    devices: status.status === 'UNAVAILABLE' ? [] : devices,
    checkedAt: checkedAt.toISOString(),
    detectionSource: 'LOCAL_COMPANION',
  }
}

export function createUsbCompanionServer({
  allowedOrigins,
  readStatus = () => getUsbDeviceStatus({ platform: 'win32' }),
} = {}) {
  if (!(allowedOrigins instanceof Set) || allowedOrigins.size === 0) {
    throw new TypeError('USB companion requires an explicit dashboard origin allowlist.')
  }
  if (typeof readStatus !== 'function') {
    throw new TypeError('USB companion requires a status reader.')
  }

  return createServer(async (request, response) => {
    const address = response.socket.localAddress
    const port = response.socket.localPort
    if (
      !['127.0.0.1', '::ffff:127.0.0.1'].includes(address) &&
      address !== '::1'
    ) {
      return jsonResponse(response, 403, { detail: 'Loopback access only.' })
    }
    if (!isLoopbackHost(request.headers.host, port)) {
      return jsonResponse(response, 403, { detail: 'Loopback host header required.' })
    }

    const origin = request.headers.origin
    if (typeof origin !== 'string' || !allowedOrigins.has(origin)) {
      return jsonResponse(response, 403, {
        detail: 'Dashboard origin is not allow-listed for the local USB companion.',
      })
    }

    response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
    response.setHeader('Access-Control-Allow-Headers', 'Accept')
    response.setHeader('Access-Control-Max-Age', '60')
    response.setHeader('Vary', 'Origin')
    if (request.headers['access-control-request-private-network'] === 'true') {
      response.setHeader('Access-Control-Allow-Private-Network', 'true')
    }

    let pathname
    try {
      pathname = new URL(request.url, 'http://127.0.0.1').pathname
    } catch {
      return jsonResponse(response, 400, { detail: 'Invalid request URL.' })
    }
    if (pathname !== STATUS_PATH) {
      return jsonResponse(response, 404, { detail: 'Not found.' })
    }

    if (request.method === 'OPTIONS') {
      if (request.headers['access-control-request-method'] !== 'GET') {
        return jsonResponse(response, 405, { detail: 'Only GET is allowed.' })
      }
      response.writeHead(204)
      return response.end()
    }
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET, OPTIONS')
      return jsonResponse(response, 405, { detail: 'Only GET is allowed.' })
    }

    try {
      const status = await readStatus()
      return jsonResponse(response, 200, publicDeviceStatus(status))
    } catch (error) {
      console.error('[CONTROLTOWER USB COMPANION] Status query failed:', error.message)
      return jsonResponse(response, 500, {
        status: 'UNAVAILABLE',
        detail: 'USB detection failed on the local companion.',
        devices: [],
        checkedAt: new Date().toISOString(),
        detectionSource: 'LOCAL_COMPANION',
      })
    }
  })
}
