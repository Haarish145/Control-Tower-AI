import assert from 'node:assert/strict'
import test from 'node:test'
import { isLocalDevelopmentMode } from '../src/environment.js'

test('uses local authentication for a production-built local Docker frontend', () => {
  assert.equal(isLocalDevelopmentMode({ dev: false, appMode: 'local' }), true)
})

test('uses local authentication during Vite development', () => {
  assert.equal(isLocalDevelopmentMode({ dev: true, appMode: undefined }), true)
})

test('does not use local authentication for a production deployment', () => {
  assert.equal(isLocalDevelopmentMode({ dev: false, appMode: 'production' }), false)
})
