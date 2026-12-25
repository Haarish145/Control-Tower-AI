import { createHash } from 'node:crypto'

const NEON_API_BASE = 'https://console.neon.tech/api/v2'
const CACHE_TTL_MS = 60_000
let cachedResult

function unavailable(status, detail, checkedAt = new Date().toISOString()) {
  return {
    available: false,
    status,
    historyRetentionSeconds: null,
    checkedAt,
    detail,
  }
}

function describeRetention(seconds) {
  if (seconds % 86400 === 0 && seconds >= 86400) {
    const days = seconds / 86400
    return `${days} day${days === 1 ? '' : 's'}`
  }
  if (seconds % 3600 === 0 && seconds >= 3600) {
    const hours = seconds / 3600
    return `${hours} hour${hours === 1 ? '' : 's'}`
  }
  if (seconds % 60 === 0 && seconds >= 60) {
    const minutes = seconds / 60
    return `${minutes} minute${minutes === 1 ? '' : 's'}`
  }
  return `${seconds} second${seconds === 1 ? '' : 's'}`
}

export async function getNeonPitrStatus({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  useCache = true,
} = {}) {
  const apiKey = env.NEON_API_KEY?.trim()
  const projectId = env.NEON_PROJECT_ID?.trim()
  const checkedAt = new Date().toISOString()

  if (!apiKey || !projectId) {
    return unavailable(
      'NOT_CONFIGURED',
      'Set NEON_API_KEY and NEON_PROJECT_ID in the Render backend environment to check Neon point-in-time recovery.',
      checkedAt
    )
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(projectId)) {
    return unavailable(
      'INVALID_CONFIGURATION',
      'NEON_PROJECT_ID has an invalid format.',
      checkedAt
    )
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('A fetch implementation is required to check Neon PITR status.')
  }

  const cacheKey = createHash('sha256')
    .update(`${projectId}\0${apiKey}`)
    .digest('hex')
  const currentTime = now()
  if (
    useCache &&
    cachedResult?.cacheKey === cacheKey &&
    currentTime < cachedResult.expiresAt
  ) {
    return cachedResult.result
  }

  let response
  try {
    response = await fetchImpl(
      `${NEON_API_BASE}/projects/${encodeURIComponent(projectId)}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(5000),
      }
    )
  } catch {
    return unavailable(
      'API_UNAVAILABLE',
      'Could not reach the Neon API. Check Render outbound connectivity and try again.',
      checkedAt
    )
  }

  if (!response.ok) {
    return unavailable(
      'API_ERROR',
      `Neon API returned HTTP ${response.status}; verify the API key and project access.`,
      checkedAt
    )
  }

  let payload
  try {
    payload = await response.json()
  } catch {
    return unavailable(
      'INVALID_RESPONSE',
      'Neon API returned an invalid project response.',
      checkedAt
    )
  }

  const project = payload?.project
  const retention = project?.history_retention_seconds
  if (
    project?.id !== projectId ||
    !Number.isSafeInteger(retention) ||
    retention < 0
  ) {
    return unavailable(
      'INVALID_RESPONSE',
      'Neon project details did not include the expected project ID and history retention setting.',
      checkedAt
    )
  }

  const available = retention > 0
  const result = {
    available,
    status: available ? 'PITR_ENABLED' : 'PITR_DISABLED',
    historyRetentionSeconds: retention,
    historyRetentionLabel: available ? describeRetention(retention) : null,
    checkedAt,
    detail: available
      ? `Neon reports ${describeRetention(retention)} of point-in-time history. This verifies provider configuration only; a restore drill has not been performed.`
      : 'Neon reports a zero-second history window, so point-in-time recovery is disabled.',
  }

  if (useCache) {
    cachedResult = {
      cacheKey,
      expiresAt: currentTime + CACHE_TTL_MS,
      result,
    }
  }
  return result
}
