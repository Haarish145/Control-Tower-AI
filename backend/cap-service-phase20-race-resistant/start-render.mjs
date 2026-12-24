import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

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
process.env.CDS_REQUIRES_DB_KIND = 'postgres'
process.env.CDS_REQUIRES_DB_CREDENTIALS_URL = process.env.DATABASE_URL

const deploy = spawnSync(
  process.execPath,
  [path.join(backendDirectory, 'node_modules', '@sap', 'cds', 'bin', 'deploy.js')],
  {
    cwd: backendDirectory,
    env: process.env,
    stdio: 'inherit',
  },
)

if (deploy.error) throw deploy.error
if (deploy.status !== 0) {
  process.exit(deploy.status ?? 1)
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
