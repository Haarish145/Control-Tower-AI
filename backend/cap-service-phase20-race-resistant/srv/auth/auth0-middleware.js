import cds from '@sap/cds'
import { createRemoteJWKSet, errors, jwtVerify } from 'jose'

const PERMISSION_ROLES = Object.freeze({
  'controltower:administrator': 'Administrator',
  'controltower:requester': 'Requester',
  'controltower:approval-manager': 'ApprovalManager',
  'controltower:execution-issuer': 'ExecutionIssuer',
  'controltower:receipt-consumer': 'ReceiptConsumer',
})

const jwksByIssuer = new Map()

function auth0Configuration(env = process.env) {
  const domain = env.AUTH0_DOMAIN?.trim()
  const audience = env.AUTH0_AUDIENCE?.trim()
  if (!domain || !audience) return null

  const issuer = env.AUTH0_ISSUER?.trim() || `https://${domain.replace(/^https?:\/\//, '').replace(/\/+$/, '')}/`
  const issuerURL = new URL(issuer)
  if (issuerURL.protocol !== 'https:' || issuerURL.pathname !== '/') {
    throw new Error('AUTH0_ISSUER must be an HTTPS issuer URL with no path')
  }

  return { issuer: issuerURL.href, audience }
}

export function mapAuth0PermissionsToRoles(permissions) {
  if (!Array.isArray(permissions)) return []
  return [...new Set(
    permissions
      .filter(permission => typeof permission === 'string')
      .map(permission => PERMISSION_ROLES[permission])
      .filter(Boolean)
  )]
}

function userFromClaims(claims) {
  if (typeof claims.sub !== 'string' || !claims.sub.trim() || claims.sub.length > 120) {
    throw new Error('Auth0 subject is missing or invalid')
  }

  const roles = mapAuth0PermissionsToRoles(claims.permissions)
  return new cds.User({
    id: claims.sub,
    roles: ['authenticated-user', ...roles],
    attr: {
      ...(typeof claims.email === 'string' ? { email: claims.email } : {}),
      ...(typeof claims.name === 'string' ? { name: claims.name } : {}),
    },
  })
}

function jwksForIssuer(issuer) {
  let jwks = jwksByIssuer.get(issuer)
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL('.well-known/jwks.json', issuer))
    jwksByIssuer.set(issuer, jwks)
  }
  return jwks
}

export default async function auth0Middleware(req, res, next) {
  if (req.method === 'GET' && req.path === '/healthz') {
    return res.status(200).json({ status: 'ok' })
  }

  const authorization = req.headers.authorization
  const match = typeof authorization === 'string'
    ? authorization.match(/^Bearer ([^\s]+)$/i)
    : null
  if (!match) {
    cds.context.user = cds.User.anonymous
    return next()
  }

  let config
  try {
    config = auth0Configuration()
  } catch (error) {
    return next(error)
  }
  if (!config) {
    return res.status(503).json({ error: 'Auth0 authentication is not configured' })
  }

  try {
    const { payload } = await jwtVerify(match[1], jwksForIssuer(config.issuer), {
      issuer: config.issuer,
      audience: config.audience,
      algorithms: ['RS256'],
    })
    cds.context.user = userFromClaims(payload)
    return next()
  } catch (error) {
    if (error instanceof errors.JOSEError) {
      return res.status(401).json({ error: 'Bearer token is invalid or expired' })
    }
    return next(error)
  }
}

export { auth0Configuration, userFromClaims }
