import assert from 'node:assert/strict'
import test from 'node:test'
import cds from '@sap/cds'
import { getExecutionIssuerCandidates } from '../srv/lib/auth0-execution-issuer-directory.js'

const auth0Env = {
  AUTH0_DOMAIN: 'tenant.example.test',
  AUTH0_AUDIENCE: 'https://controltower-api.example.test',
  AUTH0_MANAGEMENT_CLIENT_ID: 'management-client',
  AUTH0_MANAGEMENT_CLIENT_SECRET: 'management-secret',
}

test('lists and deduplicates users whose Auth0 role grants the CONTROLTOWER issuer permission', async () => {
  const calls = []
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(input)
    calls.push({ url, options })
    if (url.pathname === '/oauth/token') {
      return Response.json({ access_token: 'management-token' })
    }

    const page = Number(url.searchParams.get('page'))
    if (url.pathname === '/api/v2/roles') {
      return Response.json(page === 0
        ? [
            { id: 'issuer-role' },
            { id: 'requester-role' },
            { id: 'another-issuer-role' },
            { id: 'wrong-audience-role' },
          ]
        : [])
    }
    if (url.pathname.endsWith('/issuer-role/permissions')) {
      return Response.json(page === 0
        ? [{
            permission_name: 'controltower:execution-issuer',
            resource_server_identifier: auth0Env.AUTH0_AUDIENCE,
          }]
        : [])
    }
    if (url.pathname.endsWith('/requester-role/permissions')) {
      return Response.json(page === 0
        ? [{
            permission_name: 'controltower:requester',
            resource_server_identifier: auth0Env.AUTH0_AUDIENCE,
          }]
        : [])
    }
    if (url.pathname.endsWith('/another-issuer-role/permissions')) {
      return Response.json(page === 0
        ? [{
            permission_name: 'controltower:execution-issuer',
            resource_server_identifier: auth0Env.AUTH0_AUDIENCE,
          }]
        : [])
    }
    if (url.pathname.endsWith('/wrong-audience-role/permissions')) {
      return Response.json(page === 0
        ? [{
            permission_name: 'controltower:execution-issuer',
            resource_server_identifier: 'https://other-api.example.test',
          }]
        : [])
    }
    if (url.pathname.endsWith('/issuer-role/users')) {
      return Response.json(page === 0
        ? [{ user_id: 'auth0|z' }, { user_id: 'auth0|a' }]
        : [])
    }
    if (url.pathname.endsWith('/another-issuer-role/users')) {
      return Response.json(page === 0
        ? [
            { user_id: 'auth0|a' },
            { user_id: 'auth0|' + 'x'.repeat(121) },
            { user_id: 'auth0|blocked', blocked: true },
          ]
        : [])
    }

    throw new Error(`Unexpected Auth0 Management API request: ${url.pathname}`)
  }

  const candidates = await getExecutionIssuerCandidates({
    env: auth0Env,
    fetchImpl,
  })

  assert.deepEqual(candidates, ['auth0|a', 'auth0|z'])
  const tokenRequest = calls.find(call => call.url.pathname === '/oauth/token')
  assert.equal(tokenRequest.options.method, 'POST')
  assert.match(tokenRequest.options.body, /read:roles read:users read:role_members/)
})

test('uses configured local mocked users only in mocked-auth development', async () => {
  const candidates = await getExecutionIssuerCandidates({
    mockedAuth: true,
    mockUsers: {
      issuer: { roles: ['ExecutionIssuer'] },
      normalizedIssuer: { roles: { ExecutionIssuer: 1 } },
      admin: { roles: ['Administrator'] },
      wildcard: false,
    },
    fetchImpl: async () => {
      throw new Error('Mocked local users must not call Auth0')
    },
  })

  assert.deepEqual(candidates, ['issuer', 'normalizedIssuer'])
})

test('fails explicitly when the Auth0 Management API configuration is incomplete', async () => {
  await assert.rejects(
    getExecutionIssuerCandidates({
      env: {},
      fetchImpl: async () => {
        throw new Error('Auth0 must not be called without configuration')
      },
    }),
    /AUTH0_MANAGEMENT_CLIENT_ID and AUTH0_MANAGEMENT_CLIENT_SECRET/
  )
})

test('exposes issuer discovery only to Administrators in the CAP model', async () => {
  const model = await cds.load(['db', 'srv'])
  const action = model.definitions['ControlTowerService.getExecutionIssuerCandidates']
  assert.equal(action['@requires'], 'Administrator')
})
