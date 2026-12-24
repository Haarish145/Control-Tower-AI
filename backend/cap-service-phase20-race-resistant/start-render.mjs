import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { configureCapPostgresEnvironment } from './render-database-config.mjs'

const backendDirectory = path.dirname(fileURLToPath(import.meta.url))
const requiredVariables = [
  'DATABASE_URL',
  'AUTH0_DOMAIN',
  'AUTH0_AUDIENCE',
  'CONTROLTOWER_RECEIPT_PRIVATE_KEY_B64',
  'CONTROLTOWER_RECEIPT_PUBLIC_KEY_B64',
  'CONTROLTOWER_AUDIT_CHECKPOINT_PRIVATE_KEY_B64',
  'CONTROLTOWER_AUDIT_CHECKPOINT_PUBLIC_KEY_B64',
]
const missingVariables = requiredVariables.filter(
  name => !process.env[name]?.trim()
)

if (missingVariables.length) {
  console.error(`Missing required Render environment variables: ${missingVariables.join(', ')}`)
  process.exit(1)
}

process.env.NODE_ENV = 'production'
process.env.CDS_ENV = 'render'
process.env.CONTROLTOWER_PERSISTENCE = 'postgres'
configureCapPostgresEnvironment()

const { default: cds } = await import('@sap/cds')
await cds.plugins
const database = await cds.connect.to('db')
cds.db = database
try {
  await cds.deploy('*').to(database)
} finally {
  await database.disconnect()
  cds.db = undefined
}

const migration = spawnSync(
  process.execPath,
  [path.join(backendDirectory, 'migrate-postgres-sidecars.mjs')],
  {
    cwd: backendDirectory,
    env: process.env,
    stdio: 'inherit',
  },
)

if (migration.error) throw migration.error
if (migration.status !== 0) {
  process.exit(migration.status ?? 1)
}

const server = spawn(
  process.execPath,
  [
    path.join(backendDirectory, 'node_modules', '@sap', 'cds', 'bin', 'serve.js'),
    '--port',
    process.env.PORT || '4004',
  ],
  {
    cwd: backendDirectory,
    env: process.env,
    stdio: 'inherit',
  },
)

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.kill(signal))
}

server.on('error', error => {
  console.error(`Could not start CAP: ${error.message}`)
  process.exitCode = 1
})
server.on('exit', (code, signal) => {
  process.exitCode = signal ? 1 : code ?? 1
})
