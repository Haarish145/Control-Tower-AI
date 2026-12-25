const EXECUTION_ISSUER_PERMISSION = 'controltower:execution-issuer'
const MAX_PAGES = 100
const PAGE_SIZE = 100
const REQUEST_TIMEOUT_MS = 10000

function auth0ManagementConfiguration(env) {
  const domain = env.AUTH0_DOMAIN?.trim()
  const audience = env.AUTH0_AUDIENCE?.trim()
  const clientId = env.AUTH0_MANAGEMENT_CLIENT_ID?.trim()
  const clientSecret = env.AUTH0_MANAGEMENT_CLIENT_SECRET?.trim()

  if (!domain || !audience || !clientId || !clientSecret) {
    throw new Error(
      'Auth0 issuer directory is not configured; set AUTH0_MANAGEMENT_CLIENT_ID and AUTH0_MANAGEMENT_CLIENT_SECRET'
    )
  }

  const domainURL = new URL(
    domain.includes('://') ? domain : `https://${domain}`
  )
  if (
    domainURL.protocol !== 'https:' ||
    domainURL.pathname !== '/' ||
    domainURL.search ||
    domainURL.hash
  ) {
    throw new Error('AUTH0_DOMAIN must be an HTTPS Auth0 domain without a path')
  }

  return {
    audience,
    clientId,
    clientSecret,
    domainURL,
  }
}

async function requestJSON(fetchImpl, url, options, endpointName) {
  const response = await fetchImpl(url, {
    ...options,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`Auth0 Management API request for ${endpointName} failed with HTTP ${response.status}`)
  }

  try {
    return await response.json()
  } catch {
    throw new Error(`Auth0 Management API returned invalid JSON for ${endpointName}`)
  }
}

async function getManagementToken(fetchImpl, configuration) {
  const tokenURL = new URL('/oauth/token', configuration.domainURL)
  const payload = await requestJSON(fetchImpl, tokenURL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: configuration.clientId,
      client_secret: configuration.clientSecret,
      audience: new URL('/api/v2/', configuration.domainURL).href,
      grant_type: 'client_credentials',
      scope: 'read:roles read:users read:role_members',
    }),
  }, 'access token')

  if (typeof payload.access_token !== 'string' || !payload.access_token) {
    throw new Error('Auth0 Management API did not return an access token')
  }
  return payload.access_token
}

async function listAllPages(fetchImpl, apiURL, accessToken, endpoint) {
  const results = []

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = new URL(endpoint, apiURL)
    url.searchParams.set('per_page', String(PAGE_SIZE))
    url.searchParams.set('page', String(page))
    const items = await requestJSON(fetchImpl, url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    }, endpoint)

    if (!Array.isArray(items)) {
      throw new Error(`Auth0 Management API returned an invalid list for ${endpoint}`)
    }

    results.push(...items)
    if (items.length < PAGE_SIZE) return results
  }

  throw new Error(`Auth0 Management API result exceeded the ${MAX_PAGES * PAGE_SIZE} item safety limit`)
}

function mockedExecutionIssuerIDs(mockUsers) {
  if (!mockUsers || typeof mockUsers !== 'object') return []
  return Object.entries(mockUsers)
    .filter(([userID, user]) =>
      userID !== '*' &&
      userID.length <= 120 &&
      user &&
      (
        Array.isArray(user.roles)
          ? user.roles.includes('ExecutionIssuer')
          : user.roles?.ExecutionIssuer === 1
      )
    )
    .map(([userID]) => userID)
    .sort((left, right) => left.localeCompare(right))
}

export async function getExecutionIssuerCandidates({
  env = process.env,
  fetchImpl = globalThis.fetch,
  mockedAuth = false,
  mockUsers,
} = {}) {
  if (mockedAuth) return mockedExecutionIssuerIDs(mockUsers)

  const configuration = auth0ManagementConfiguration(env)
  const accessToken = await getManagementToken(fetchImpl, configuration)
  const apiURL = new URL('/api/v2/', configuration.domainURL)
  const roles = await listAllPages(fetchImpl, apiURL, accessToken, 'roles')
  const eligibleRoleIDs = []

  for (const role of roles) {
    if (typeof role.id !== 'string' || !role.id) continue
    const permissions = await listAllPages(
      fetchImpl,
      apiURL,
      accessToken,
      `roles/${encodeURIComponent(role.id)}/permissions`
    )
    if (permissions.some(permission =>
      permission.permission_name === EXECUTION_ISSUER_PERMISSION &&
      permission.resource_server_identifier === configuration.audience
    )) {
      eligibleRoleIDs.push(role.id)
    }
  }

  const userIDs = new Set()
  for (const roleID of eligibleRoleIDs) {
    const users = await listAllPages(
      fetchImpl,
      apiURL,
      accessToken,
      `roles/${encodeURIComponent(roleID)}/users`
    )
    for (const user of users) {
      if (
        typeof user.user_id === 'string' &&
        user.user_id.length > 0 &&
        user.user_id.length <= 120 &&
        user.blocked !== true
      ) {
        userIDs.add(user.user_id)
      }
    }
  }

  return [...userIDs].sort((left, right) => left.localeCompare(right))
}
