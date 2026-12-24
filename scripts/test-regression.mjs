import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const backend = join(root, 'backend', 'cap-service-phase20-race-resistant')
const backendDatabase = join(backend, 'db.sqlite')
const keyDatabase = join(backend, 'data', 'controltower-key-registry.sqlite')
const temporaryDirectory = mkdtempSync(join(tmpdir(), 'controltower-regression-'))
let testServer

function runNpm(args, env = process.env) {
  const npmExecPath = process.env.npm_execpath
  const command = npmExecPath
    ? process.execPath
    : process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const commandArgs = npmExecPath ? [npmExecPath, ...args] : args
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    env,
    stdio: 'inherit',
    shell: !npmExecPath && process.platform === 'win32',
  })

  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`npm ${args.join(' ')} failed with exit code ${result.status}`)
  }
}

function snapshotDatabase(sourcePath, destinationPath) {
  if (!existsSync(sourcePath)) {
    throw new Error(`Required local database is missing: ${sourcePath}`)
  }

  const database = new DatabaseSync(sourcePath)
  const escapedDestination = destinationPath.replace(/'/g, "''")
  try {
    database.exec(`VACUUM INTO '${escapedDestination}'`)
  } finally {
    database.close()
  }
}

async function findAvailablePort() {
  const server = createServer()
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const { port } = server.address()
  await new Promise((resolveClose, reject) => {
    server.close(error => error ? reject(error) : resolveClose())
  })
  return port
}

function delay(milliseconds) {
  return new Promise(resolveDelay => setTimeout(resolveDelay, milliseconds))
}

async function waitForServer(server, metadataUrl, readOutput) {
  const deadline = Date.now() + 30000
  let lastError

  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`Isolated CAP service exited early.\n${readOutput()}`)
    }

    try {
      const response = await fetch(metadataUrl, {
        signal: AbortSignal.timeout(1000),
      })
      if ([200, 401, 403].includes(response.status)) return
      lastError = new Error(`Metadata returned HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    }

    await delay(250)
  }

  throw new Error(
    `Isolated CAP service did not become ready: ${lastError?.message ?? 'timeout'}\n${readOutput()}`
  )
}

async function stopServer(server) {
  if (!server || server.exitCode !== null) return

  const exited = new Promise(resolveExit => server.once('exit', resolveExit))
  server.kill()
  await Promise.race([exited, delay(5000)])
}

async function run() {
  try {
    const independentTests = [
      'compile',
      'test:execution-assignment',
      'test:receipt-inbox-migration',
      'test:admin-operations',
      'test:usb-monitor',
      'test:approval-assignment',
      'test:btp-config',
      'test:security',
      'test:security-monitor',
      'test:backup-service',
      'test:sap-simulator',
      'test:ai-proposal',
    ]

    for (const script of independentTests) {
      console.log(`\n> npm run ${script}`)
      runNpm(['run', script])
    }

    const testDatabase = join(temporaryDirectory, 'db.sqlite')
    const testKeyDatabase = join(temporaryDirectory, 'controltower-key-registry.sqlite')
    const testExecutionLedger = join(temporaryDirectory, 'sap-execution-ledger.sqlite')
    snapshotDatabase(backendDatabase, testDatabase)
    snapshotDatabase(keyDatabase, testKeyDatabase)
    const receiptInboxMigration = spawnSync(
      process.execPath,
      [join(backend, 'migrate-receipt-inbox.cjs'), testDatabase],
      { cwd: backend, encoding: 'utf8' },
    )
    if (receiptInboxMigration.error) throw receiptInboxMigration.error
    if (receiptInboxMigration.status !== 0) {
      throw new Error(`Receipt inbox migration failed.\n${receiptInboxMigration.stderr}`)
    }
    console.log(receiptInboxMigration.stdout.trim())
    const adminOperationsMigration = spawnSync(
      process.execPath,
      [join(backend, 'migrate-admin-operations.cjs'), testDatabase],
      { cwd: backend, encoding: 'utf8' },
    )
    if (adminOperationsMigration.error) throw adminOperationsMigration.error
    if (adminOperationsMigration.status !== 0) {
      throw new Error(`Admin operations migration failed.\n${adminOperationsMigration.stderr}`)
    }
    console.log(adminOperationsMigration.stdout.trim())

    const port = await findAvailablePort()
    const apiUrl = `http://127.0.0.1:${port}/odata/v4/control-tower`
    const testEnvironment = {
      ...process.env,
      NODE_ENV: 'development',
      CDS_REQUIRES_DB_CREDENTIALS_URL: testDatabase,
      CONTROLTOWER_KEY_DATABASE_PATH: testKeyDatabase,
      CONTROLTOWER_SAP_EXECUTION_LEDGER_PATH: testExecutionLedger,
      CONTROLTOWER_SECURITY_REPORT_DIRECTORY: join(temporaryDirectory, 'security-monitor'),
      CONTROLTOWER_BACKUP_REPORT_DIRECTORY: join(temporaryDirectory, 'backup-status'),
      CONTROLTOWER_BACKUP_LOCAL_DIR: join(temporaryDirectory, 'backup-local'),
      CONTROLTOWER_BACKUP_USB_DIR: join(temporaryDirectory, 'backup-usb'),
      CONTROLTOWER_BACKUP_PASSWORD: 'Regression!ControlTower-Backup-2026',
      CONTROLTOWER_ADMIN_REMINDER_SCHEDULER: 'false',
      CONTROLTOWER_ADMIN_EMAILS: '',
      CONTROLTOWER_SMTP_HOST: '',
      CONTROLTOWER_SMTP_PORT: '',
      CONTROLTOWER_SMTP_USER: '',
      CONTROLTOWER_SMTP_PASSWORD: '',
      CONTROLTOWER_SMTP_FROM: '',
      CONTROLTOWER_BACKUP_RETENTION_DAYS: '30',
      CONTROLTOWER_AUDIT_CHECKPOINT_DIRECTORY: join(temporaryDirectory, 'audit-checkpoints'),
      CONTROLTOWER_API_URL: apiUrl,
    }
    const serviceEntry = join(backend, 'node_modules', '@sap', 'cds', 'bin', 'serve.js')
    if (!existsSync(serviceEntry)) {
      throw new Error(`CAP service entry point is missing: ${serviceEntry}`)
    }

    console.log('\nStarting CAP against temporary regression databases.')
    testServer = spawn(process.execPath, [serviceEntry, '--port', String(port)], {
      cwd: backend,
      env: testEnvironment,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let serverOutput = ''
    const captureOutput = chunk => {
      serverOutput = `${serverOutput}${chunk.toString()}`.slice(-12000)
    }
    testServer.stdout.on('data', captureOutput)
    testServer.stderr.on('data', captureOutput)

    await waitForServer(
      testServer,
      `${apiUrl}/$metadata`,
      () => serverOutput
    )

    try {
      for (const script of [
        'test:usb-dashboard-live',
        'test:security-monitor-live',
        'test:backup-live',
        'test:kill-switch',
        'test:policy',
        'test:ai-proposal-live',
        'test:e2e',
      ]) {
        console.log(`\n> npm run ${script} (isolated CAP service)`)
        runNpm(['run', script], testEnvironment)
      }
    } finally {
      await stopServer(testServer)
      testServer = undefined
    }

    for (const script of ['test:frontend', 'build', 'build:btp']) {
      console.log(`\n> npm run ${script}`)
      runNpm(['run', script])
    }
  } finally {
    await stopServer(testServer)
    rmSync(temporaryDirectory, { recursive: true, force: true })
  }
}

run().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
