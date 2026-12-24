import assert from 'node:assert/strict'
import test from 'node:test'
import { configureCapPostgresEnvironment } from '../render-database-config.mjs'

test('maps an encoded Neon URL into CAP PostgreSQL fields and requires TLS', () => {
  const env = {
    DATABASE_URL: 'postgresql://demo%40user:p%40ss%3Aword@db.example.test:6543/demo%2Fdb?sslmode=require&channel_binding=require',
    CDS_REQUIRES_DB_CREDENTIALS_URL: 'must-be-removed',
  }

  const credentials = configureCapPostgresEnvironment(env)

  assert.deepEqual(credentials, {
    host: 'db.example.test',
    port: 6543,
    user: 'demo@user',
    password: 'p@ss:word',
    database: 'demo/db',
    ssl: true,
  })
  assert.equal(env.CDS_REQUIRES_DB_KIND, 'postgres')
  assert.equal(env.CDS_REQUIRES_DB_CREDENTIALS_HOST, 'db.example.test')
  assert.equal(env.CDS_REQUIRES_DB_CREDENTIALS_SSL, 'true')
  assert.deepEqual(JSON.parse(env.CDS_REQUIRES_DB_CLIENT), {
    enableChannelBinding: true,
  })
  assert.equal(env.CDS_REQUIRES_DB_CREDENTIALS_URL, undefined)
})

test('rejects invalid or incomplete PostgreSQL URLs without exposing their values', () => {
  for (const value of [
    'not a URL',
    'https://db.example.test/database',
    'postgresql://db.example.test/',
  ]) {
    const env = { DATABASE_URL: value }
    assert.throws(() => configureCapPostgresEnvironment(env), error =>
      error.message.startsWith('DATABASE_URL')
    )
  }
})
