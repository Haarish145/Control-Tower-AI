import pg from 'pg'

const { Pool } = pg
let pool

export function isPostgresPersistence() {
  return process.env.CONTROLTOWER_PERSISTENCE === 'postgres'
}

export function getPostgresPool() {
  if (!isPostgresPersistence()) {
    throw new Error('PostgreSQL persistence is not enabled')
  }

  const connectionString = process.env.DATABASE_URL
    || process.env.CDS_REQUIRES_DB_CREDENTIALS_URL
  if (!connectionString) {
    throw new Error('PostgreSQL connection is not configured')
  }

  if (!pool) {
    pool = new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    })
  }
  return pool
}

export async function closePostgresPool() {
  if (!pool) return
  const currentPool = pool
  pool = undefined
  await currentPool.end()
}
