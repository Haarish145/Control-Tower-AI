import { readFileSync } from 'node:fs'

const config = JSON.parse(
  readFileSync(new URL('../../.cdsrc-private.json', import.meta.url), 'utf8')
)
const authConfig = config.requires?.['[development]']?.auth
  ?? config.requires?.auth

export function testCredential(username) {
  const password = authConfig?.users?.[username]?.password
  if (!password) {
    throw new Error(`Missing local test credential for ${username}`)
  }

  return 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')
}
