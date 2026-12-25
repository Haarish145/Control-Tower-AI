export const USB_COMPANION_URL = 'http://127.0.0.1:4317/v1/usb/status'

const unavailableStatus = detail => ({
  status: 'UNAVAILABLE',
  detail,
  devices: [],
  checkedAt: new Date().toISOString(),
  detectionSource: 'LOCAL_COMPANION',
})

export async function getUsbCompanionStatus(
  fetchImpl = globalThis.fetch,
  url = USB_COMPANION_URL
) {
  let response
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      mode: 'cors',
    })
  } catch {
    return unavailableStatus(
      'Local companion is not reachable or this dashboard origin is not allowed. Start npm run usb:companion on this PC and allow the dashboard origin.'
    )
  }

  let payload
  try {
    payload = await response.json()
  } catch {
    return unavailableStatus('The local USB companion returned invalid JSON.')
  }
  if (!response.ok) {
    return unavailableStatus(
      payload?.detail || 'The local USB companion did not accept this dashboard.'
    )
  }

  const checkedAt = new Date(payload?.checkedAt)
  if (
    !['CONNECTED', 'NOT_CONNECTED', 'UNAVAILABLE'].includes(payload?.status) ||
    !Number.isFinite(checkedAt.getTime()) ||
    !Array.isArray(payload.devices)
  ) {
    return unavailableStatus('The local USB companion returned an invalid status.')
  }

  const devices = []
  for (const device of payload.devices) {
    if (
      !device ||
      typeof device.drive !== 'string' ||
      !/^[A-Z]:$/.test(device.drive) ||
      (device.sizeBytes !== null &&
        (!Number.isFinite(device.sizeBytes) || device.sizeBytes < 0)) ||
      (device.freeBytes !== null &&
        (!Number.isFinite(device.freeBytes) || device.freeBytes < 0))
    ) {
      return unavailableStatus(
        'The local USB companion returned invalid device metadata.'
      )
    }
    devices.push({
      drive: device.drive,
      sizeBytes: device.sizeBytes,
      freeBytes: device.freeBytes,
    })
  }

  return {
    status: payload.status,
    detail: typeof payload.detail === 'string' ? payload.detail : null,
    devices: payload.status === 'UNAVAILABLE' ? [] : devices,
    checkedAt: checkedAt.toISOString(),
    detectionSource: 'LOCAL_COMPANION',
  }
}
