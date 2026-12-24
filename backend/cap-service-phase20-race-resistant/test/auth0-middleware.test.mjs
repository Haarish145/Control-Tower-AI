import assert from 'node:assert/strict'
import test from 'node:test'
import {
  auth0Configuration,
  mapAuth0PermissionsToRoles,
  userFromClaims,
} from '../srv/auth/auth0-middleware.js'

test('maps only configured Auth0 API permissions to CONTROLTOWER roles', () => {
  assert.deepEqual(
    mapAuth0PermissionsToRoles([
      'controltower:administrator',
      'controltower:requester',
      'unknown:permission',
      42,
      'controltower:administrator',
    ]),
    ['Administrator', 'Requester'],
  )
})

test('does not trust an Auth0 roles claim as a CONTROLTOWER permission', () => {
  assert.deepEqual(mapAuth0PermissionsToRoles(undefined), [])
  assert.deepEqual(mapAuth0PermissionsToRoles(['Administrator']), [])
})

test('creates an authenticated CAP user from the verified subject and permissions', () => {
  const user = userFromClaims({
    sub: 'auth0|operator-1',
    email: 'operator@example.test',
    permissions: ['controltower:approval-manager'],
  })

  assert.equal(user.id, 'auth0|operator-1')
  assert.equal(user.is('authenticated-user'), true)
  assert.equal(user.is('ApprovalManager'), true)
  assert.equal(user.is('Administrator'), false)
  assert.equal(user.attr.email, 'operator@example.test')
})

test('requires HTTPS Auth0 issuer and complete backend configuration', () => {
  assert.equal(auth0Configuration({}), null)
  assert.throws(
    () => auth0Configuration({
      AUTH0_DOMAIN: 'tenant.example.test',
      AUTH0_AUDIENCE: 'https://api.example.test',
      AUTH0_ISSUER: 'http://tenant.example.test/',
    }),
    /HTTPS issuer URL/,
  )
})
