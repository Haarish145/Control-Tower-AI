const { DatabaseSync } = require('node:sqlite')

const databasePath = process.argv[2] || 'db.sqlite'
const db = new DatabaseSync(databasePath)

function columnsFor(tableName) {
  return db.prepare(`PRAGMA table_info("${tableName}")`).all()
}

function addColumnIfMissing(tableName, columnName, columnType) {
  const object = db.prepare(
    'SELECT type FROM sqlite_master WHERE name = ?'
  ).get(tableName)
  if (!object || object.type !== 'table') {
    throw new Error(`Required SQLite table ${tableName} was not found`)
  }

  if (!columnsFor(tableName).some(column => column.name === columnName)) {
    db.exec(`ALTER TABLE "${tableName}" ADD COLUMN "${columnName}" ${columnType}`)
  }
}

function refreshProjection(sourceTable, projectionName, alias) {
  const sourceColumns = columnsFor(sourceTable)
  const existingProjection = db.prepare(
    'SELECT type FROM sqlite_master WHERE name = ?'
  ).get(projectionName)

  if (existingProjection?.type === 'table') {
    const projectionColumns = columnsFor(projectionName)
    for (const column of sourceColumns) {
      if (!projectionColumns.some(existing => existing.name === column.name)) {
        db.exec(
          `ALTER TABLE "${projectionName}" ADD COLUMN "${column.name.replaceAll('"', '""')}" ${column.type || 'TEXT'}`
        )
      }
    }
    return
  }

  if (existingProjection?.type === 'view') {
    db.exec(`DROP VIEW "${projectionName}"`)
  }

  const projection = sourceColumns
    .map(column => `${alias}."${column.name.replaceAll('"', '""')}"`)
    .join(',\n      ')
  db.exec(`
    CREATE VIEW "${projectionName}" AS
    SELECT ${projection}
    FROM "${sourceTable}" AS ${alias}
  `)
}

try {
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;')

  addColumnIfMissing(
    'controltower_db_ActionRequest',
    'executionIssuerAssignedAt',
    'TIMESTAMP_TEXT'
  )
  addColumnIfMissing(
    'controltower_db_ApprovalRequests',
    'decidedBy',
    'NVARCHAR(120)'
  )
  addColumnIfMissing(
    'controltower_db_PolicyEvaluation',
    'policySnapshot',
    'NCLOB'
  )

  db.exec(`
    CREATE TABLE IF NOT EXISTS controltower_db_AdminWorkflowReminder (
      ID NVARCHAR(36) NOT NULL PRIMARY KEY,
      createdAt TIMESTAMP_TEXT,
      createdBy NVARCHAR(255),
      modifiedAt TIMESTAMP_TEXT,
      modifiedBy NVARCHAR(255),
      reminderKey NVARCHAR(180) NOT NULL UNIQUE,
      request_ID NVARCHAR(36) NOT NULL,
      workflow NVARCHAR(40) NOT NULL,
      reminderNumber INTEGER NOT NULL,
      receivedAt TIMESTAMP_TEXT NOT NULL,
      expiresAt TIMESTAMP_TEXT NOT NULL,
      recipient NVARCHAR(120),
      title NVARCHAR(200) NOT NULL,
      message NVARCHAR(1000) NOT NULL,
      emailStatus NVARCHAR(20) NOT NULL,
      emailError NVARCHAR(500)
    )
  `)

  for (const [table, column, type] of [
    ['controltower_db_AdminWorkflowReminder', 'ID', 'NVARCHAR(36)'],
    ['controltower_db_AdminWorkflowReminder', 'reminderKey', 'NVARCHAR(180)'],
    ['controltower_db_AdminWorkflowReminder', 'request_ID', 'NVARCHAR(36)'],
    ['controltower_db_AdminWorkflowReminder', 'workflow', 'NVARCHAR(40)'],
    ['controltower_db_AdminWorkflowReminder', 'reminderNumber', 'INTEGER'],
    ['controltower_db_AdminWorkflowReminder', 'receivedAt', 'TIMESTAMP_TEXT'],
    ['controltower_db_AdminWorkflowReminder', 'expiresAt', 'TIMESTAMP_TEXT'],
    ['controltower_db_AdminWorkflowReminder', 'title', 'NVARCHAR(200)'],
    ['controltower_db_AdminWorkflowReminder', 'message', 'NVARCHAR(1000)'],
    ['controltower_db_AdminWorkflowReminder', 'emailStatus', 'NVARCHAR(20)'],
  ]) {
    if (!columnsFor(table).some(existing => existing.name === column)) {
      throw new Error(`${table} is missing required column ${column} (${type})`)
    }
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_workflow_reminder_key
      ON controltower_db_AdminWorkflowReminder(reminderKey);
    CREATE INDEX IF NOT EXISTS idx_admin_workflow_reminder_expiry
      ON controltower_db_AdminWorkflowReminder(expiresAt);
    UPDATE controltower_db_ActionRequest
      SET executionIssuerAssignedAt = COALESCE(modifiedAt, createdAt)
      WHERE assignedExecutionIssuer IS NOT NULL
        AND executionIssuerAssignedAt IS NULL;
  `)

  refreshProjection(
    'controltower_db_ActionRequest',
    'ControlTowerService_Requests',
    'ActionRequest_0'
  )
  refreshProjection(
    'controltower_db_ApprovalRequests',
    'ControlTowerService_ApprovalRequests',
    'ApprovalRequests_0'
  )
  refreshProjection(
    'controltower_db_PolicyEvaluation',
    'ControlTowerService_PolicyEvaluations',
    'PolicyEvaluation_0'
  )

  db.exec('COMMIT')

  const requestViewColumns = columnsFor('ControlTowerService_Requests')
  const approvalViewColumns = columnsFor('ControlTowerService_ApprovalRequests')
  const policyViewColumns = columnsFor('ControlTowerService_PolicyEvaluations')
  const reminderColumns = columnsFor('controltower_db_AdminWorkflowReminder')
  const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check
  const valid =
    requestViewColumns.some(column => column.name === 'executionIssuerAssignedAt') &&
    approvalViewColumns.some(column => column.name === 'decidedBy') &&
    policyViewColumns.some(column => column.name === 'policySnapshot') &&
    reminderColumns.some(column => column.name === 'expiresAt') &&
    integrity === 'ok'

  console.log(`ADMIN_REMINDER_TABLE=${valid ? 'present' : 'invalid'}`)
  console.log(`ADMIN_OPERATIONS_COLUMNS=${valid ? 'present' : 'invalid'}`)
  console.log(`INTEGRITY=${integrity}`)
  if (!valid) process.exitCode = 1
} catch (error) {
  try { db.exec('ROLLBACK') } catch {}
  console.error(error.message)
  process.exitCode = 1
} finally {
  db.close()
}
