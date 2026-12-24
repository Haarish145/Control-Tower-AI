const { DatabaseSync } = require('node:sqlite')

const databasePath = process.argv[2] || 'db.sqlite'
const db = new DatabaseSync(databasePath)
const requestTable = 'controltower_db_ActionRequest'
const requestView = 'ControlTowerService_Requests'

try {
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;')

  const table = db.prepare(
    "SELECT type FROM sqlite_master WHERE name = ?"
  ).get(requestTable)
  if (!table || table.type !== 'table') {
    throw new Error(`Required SQLite table ${requestTable} was not found`)
  }

  const tableColumns = db.prepare(
    `PRAGMA table_info("${requestTable}")`
  ).all()
  if (!tableColumns.some(column => column.name === 'assignedExecutionIssuer')) {
    db.exec(
      `ALTER TABLE "${requestTable}" ADD COLUMN "assignedExecutionIssuer" NVARCHAR(120)`
    )
  }

  const existingView = db.prepare(
    "SELECT type FROM sqlite_master WHERE name = ?"
  ).get(requestView)
  if (existingView && existingView.type !== 'view') {
    throw new Error(`${requestView} exists but is not a view`)
  }
  if (existingView) {
    db.exec(`DROP VIEW "${requestView}"`)
  }

  const viewColumns = db.prepare(
    `PRAGMA table_info("${requestTable}")`
  ).all()
  const projection = viewColumns
    .map(column => `ActionRequest_0."${column.name.replaceAll('"', '""')}"`)
    .join(',\n  ')
  db.exec(`
    CREATE VIEW "${requestView}" AS
    SELECT
      ${projection}
    FROM "${requestTable}" AS ActionRequest_0
  `)

  db.exec('COMMIT')

  const exposedColumns = db.prepare(
    `PRAGMA table_info("${requestView}")`
  ).all()
  const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check
  const assignmentColumnExists = exposedColumns.some(
    column => column.name === 'assignedExecutionIssuer'
  )

  console.log(`ASSIGNED_ISSUER_COLUMN=${assignmentColumnExists ? 'present' : 'missing'}`)
  console.log(`INTEGRITY=${integrity}`)
  if (!assignmentColumnExists || integrity !== 'ok') process.exitCode = 1
} catch (error) {
  try { db.exec('ROLLBACK') } catch {}
  console.error(error.message)
  process.exitCode = 1
} finally {
  db.close()
}
