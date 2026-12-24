import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { recoverEncryptedBackupArchive } from '../srv/lib/backup-service.js'

function promptForPassword() {
  const input = process.stdin
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    throw new Error('Run this recovery command in an interactive terminal to enter the password securely.')
  }

  return new Promise((resolve, reject) => {
    let password = ''
    let settled = false

    const finish = (error, value) => {
      if (settled) return
      settled = true
      input.removeListener('data', onData)
      input.setRawMode(false)
      input.pause()
      process.stdout.write('\n')
      if (error) reject(error)
      else resolve(value)
    }

    const onData = chunk => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\u0003' || character === '\u0004') {
          finish(new Error('Recovery cancelled.'))
          return
        }
        if (character === '\r' || character === '\n') {
          finish(null, password)
          return
        }
        if (character === '\u007f' || character === '\b') {
          password = Array.from(password).slice(0, -1).join('')
        } else if (character >= ' ') {
          password += character
        }
      }
    }

    input.setRawMode(true)
    input.resume()
    process.stdout.write('Backup password (input hidden): ')
    input.on('data', onData)
  })
}

async function main() {
  const [archiveArgument, outputArgument, ...extraArguments] = process.argv.slice(2)
  if (!archiveArgument || !outputArgument || extraArguments.length > 0) {
    throw new Error(
      'Usage: node scripts/recover-backup.mjs <archive.ctbak> <new-output-folder>'
    )
  }

  const archivePath = path.resolve(archiveArgument)
  const archiveStat = statSync(archivePath)
  if (!archiveStat.isFile()) throw new Error('The archive path must name a file.')
  if (archiveStat.size > 400 * 1024 * 1024) {
    throw new Error('The backup archive exceeds the 400 MB recovery limit.')
  }

  const password = await promptForPassword()
  const result = recoverEncryptedBackupArchive(
    readFileSync(archivePath),
    password,
    outputArgument
  )
  console.log(`Recovered and verified ${result.entries} entries into ${result.directory}`)
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
