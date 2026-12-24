export function configureCapPostgresEnvironment(env = process.env) {
  let databaseURL
  try {
    databaseURL = new URL(env.DATABASE_URL)
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL')
  }

  if (!['postgres:', 'postgresql:'].includes(databaseURL.protocol)) {
    throw new Error('DATABASE_URL must use the postgres or postgresql protocol')
  }

  let database
  let user
  let password
  try {
    database = decodeURIComponent(databaseURL.pathname.replace(/^\/+/, ''))
    user = decodeURIComponent(databaseURL.username)
    password = decodeURIComponent(databaseURL.password)
  } catch {
    throw new Error('DATABASE_URL contains invalid percent-encoding')
  }
  if (!databaseURL.hostname || !database || !user || !password) {
    throw new Error('DATABASE_URL must include a host, database, user, and password')
  }

  const credentials = {
    host: databaseURL.hostname,
    port: Number(databaseURL.port || 5432),
    user,
    password,
    database,
    ssl: true,
  }

  env.CDS_REQUIRES_DB_KIND = 'postgres'
  env.CDS_REQUIRES_DB_CREDENTIALS_HOST = credentials.host
  env.CDS_REQUIRES_DB_CREDENTIALS_PORT = String(credentials.port)
  env.CDS_REQUIRES_DB_CREDENTIALS_USER = credentials.user
  env.CDS_REQUIRES_DB_CREDENTIALS_PASSWORD = credentials.password
  env.CDS_REQUIRES_DB_CREDENTIALS_DATABASE = credentials.database
  env.CDS_REQUIRES_DB_CREDENTIALS_SSL = 'true'
  if (databaseURL.searchParams.get('channel_binding') === 'require') {
    env.CDS_REQUIRES_DB_CLIENT = JSON.stringify({ enableChannelBinding: true })
  }
  delete env.CDS_REQUIRES_DB_CREDENTIALS_URL

  return credentials
}
