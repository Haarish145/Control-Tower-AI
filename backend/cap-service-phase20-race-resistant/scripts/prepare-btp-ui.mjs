import { execFileSync } from 'node:child_process'
import { access, cp, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workspaceRoot = path.resolve(backendRoot, '..', '..')
const frontendRoot = path.join(workspaceRoot, 'frontend', 'react-dashboard')
const frontendDist = path.join(frontendRoot, 'dist')
const routerResources = path.join(backendRoot, 'app', 'router', 'resources')
const npmCommand = process.platform === 'win32'
  ? process.env.ComSpec ?? 'cmd.exe'
  : 'npm'
const runNpm = args => execFileSync(
  npmCommand,
  process.platform === 'win32'
    ? ['/d', '/s', '/c', `npm ${args.join(' ')}`]
    : args,
  { cwd: frontendRoot, stdio: 'inherit' }
)

runNpm(['run', 'build'])

await access(path.join(frontendDist, 'index.html'))
await rm(routerResources, { recursive: true, force: true })
await mkdir(routerResources, { recursive: true })
await cp(frontendDist, routerResources, { recursive: true })

console.log('Production React assets copied to the App Router resources directory.')
