import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const readJSON = path => JSON.parse(
  readFileSync(new URL(path, root), 'utf8')
)
const app = readJSON('package.json')
const security = readJSON('xs-security.json')
const appRouter = readJSON('app/router/xs-app.json')
const mta = readFileSync(new URL('mta.yaml', root), 'utf8')
const localConfigPath = new URL('.cdsrc-private.json', root)

test('keeps mock auth and SQLite local while production uses XSUAA and HANA', () => {
  assert.equal(app.cds.requires['[development]'].db.kind, 'sqlite')
  assert.equal(app.cds.requires['[production]'].db.kind, 'hana')
  assert.equal(app.cds.requires['[production]'].auth, 'xsuaa')
  assert.equal(app.cds.requires.auth, undefined)
  if (existsSync(localConfigPath)) {
    const local = readJSON('.cdsrc-private.json')
    assert.equal(local.requires.auth, undefined)
    assert.equal(local.requires['[development]'].auth.kind, 'mocked')
  }
})

test('exposes only declared authorization roles through XSUAA role templates', () => {
  const expectedRoles = [
    'Administrator',
    'ApprovalManager',
    'ExecutionIssuer',
    'ReceiptConsumer',
    'Requester',
  ]
  const roles = security['role-templates'].map(role => role.name).sort()
  assert.deepEqual(roles, expectedRoles)
  assert.equal(security['tenant-mode'], 'dedicated')
  assert.match(mta, /\$XSAPPNAME\.Requester/)
})

test('routes authenticated API and UI traffic through the BTP App Router', () => {
  const apiRoute = appRouter.routes.find(route => route.source.startsWith('^/odata/'))
  const uiRoute = appRouter.routes.find(route => route.localDir === 'resources')
  assert.equal(apiRoute.authenticationType, 'xsuaa')
  assert.equal(apiRoute.csrfProtection, true)
  assert.equal(uiRoute.authenticationType, 'xsuaa')
  assert.match(mta, /service: hana/)
  assert.match(mta, /service: xsuaa/)
  assert.match(mta, /CONTROLTOWER_APPROVER_ASSIGNMENT/)
  assert.match(mta, /path: app\/router/)
  assert.match(mta, /npm --prefix \.\.\/\.\.\/frontend\/react-dashboard ci/)
  assert.match(mta, /- "\*\.bak"/)
  assert.match(mta, /- "\*\*\/\*\.bak"/)
})
