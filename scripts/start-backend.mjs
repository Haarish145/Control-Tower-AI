import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const backend = join(root, 'backend', 'cap-service-phase20-race-resistant')
const serviceEntry = join(backend, 'node_modules', '@sap', 'cds', 'bin', 'serve.js')

if (!existsSync(serviceEntry)) {
  throw new Error(`CAP service entry point is missing: ${serviceEntry}`)
}

const args = process.argv.slice(2)
if (!args.some(argument => argument === '--port' || argument.startsWith('--port='))) {
  args.push('--port', '4004')
}

const service = spawn(process.execPath, [serviceEntry, ...args], {
  cwd: backend,
  env: process.env,
  stdio: 'inherit',
  windowsHide: true,
})

service.once('error', error => {
  console.error(`Unable to start CAP service: ${error.message}`)
  process.exitCode = 1
})

service.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0)
})
