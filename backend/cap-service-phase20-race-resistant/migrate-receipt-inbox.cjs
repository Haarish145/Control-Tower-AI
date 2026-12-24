const { DatabaseSync } = require('node:sqlite')

const databasePath = process.argv[2] || 'db.sqlite'
const db = new DatabaseSync(databasePath)
const inboxTable = 'controltower_db_AuthorizationReceiptInbox'
const inboxView = 'ControlTowerService_AuthorizationReceiptInbox'

try {
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;')

  const existingTable = db.prepare(
    'SELECT type FROM sqlite_master WHERE name = ?'
  ).get(inboxTable)
  if (existingTable && existingTable.type !== 'table') {
    throw new Error(`${inboxTable} exists but is not a table`)
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS "${inboxTable}" (
      ID NVARCHAR(36) NOT NULL,
      createdAt TIMESTAMP_TEXT,
      createdBy NVARCHAR(255),
      modifiedAt TIMESTAMP_TEXT,
      modifiedBy NVARCHAR(255),
      request_ID NVARCHAR(36),
      jti NVARCHAR(36) NOT NULL,
      receipt NCLOB,
      status NVARCHAR(20) NOT NULL,
      sourceIssuer NVARCHAR(120) NOT NULL,
      receivedAt TIMESTAMP_TEXT,
      expiresAt TIMESTAMP_TEXT NOT NULL,
      executionID NVARCHAR(36),
      consumedAt TIMESTAMP_TEXT,
      consumedBy NVARCHAR(120),
      failureReason NVARCHAR(500),
      PRIMARY KEY(ID),
      CONSTRAINT controltower_db_AuthorizationReceiptInbox_uniqueJti UNIQUE (jti)
    )
  `)

  const tableColumns = db.prepare(
    `PRAGMA table_info("${inboxTable}")`
  ).all()
  const requiredColumns = [
    'ID', 'createdAt', 'createdBy', 'modifiedAt', 'modifiedBy',
    'request_ID', 'jti', 'receipt', 'status', 'sourceIssuer',
    'receivedAt', 'expiresAt', 'executionID', 'consumedAt',
    'consumedBy', 'failureReason',
  ]
  const missingColumns = requiredColumns.filter(
    column => !tableColumns.some(tableColumn => tableColumn.name === column)
  )
  if (missingColumns.length) {
    throw new Error(`${inboxTable} is missing columns: ${missingColumns.join(', ')}`)
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS
      controltower_db_AuthorizationReceiptInbox_uniqueJti_idx
      ON "${inboxTable}" (jti)
  `)

  const existingView = db.prepare(
    'SELECT type FROM sqlite_master WHERE name = ?'
  ).get(inboxView)
  if (existingView && existingView.type !== 'view') {
    throw new Error(`${inboxView} exists but is not a view`)
  }
  if (existingView) {
    db.exec(`DROP VIEW "${inboxView}"`)
  }
  db.exec(`
    CREATE VIEW "${inboxView}" AS
    SELECT
      AuthorizationReceiptInbox_0.ID,
      AuthorizationReceiptInbox_0.createdAt,
      AuthorizationReceiptInbox_0.createdBy,
      AuthorizationReceiptInbox_0.modifiedAt,
      AuthorizationReceiptInbox_0.modifiedBy,
      AuthorizationReceiptInbox_0.request_ID,
      AuthorizationReceiptInbox_0.jti,
      AuthorizationReceiptInbox_0.receipt,
      AuthorizationReceiptInbox_0.status,
      AuthorizationReceiptInbox_0.sourceIssuer,
      AuthorizationReceiptInbox_0.receivedAt,
      AuthorizationReceiptInbox_0.expiresAt,
      AuthorizationReceiptInbox_0.executionID,
      AuthorizationReceiptInbox_0.consumedAt,
      AuthorizationReceiptInbox_0.consumedBy,
      AuthorizationReceiptInbox_0.failureReason
    FROM "${inboxTable}" AS AuthorizationReceiptInbox_0
  `)

  db.exec('COMMIT')

  const view = db.prepare(
    'SELECT type FROM sqlite_master WHERE name = ?'
  ).get(inboxView)
  const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check
  console.log(`RECEIPT_INBOX_TABLE=${inboxTable}`)
  console.log(`RECEIPT_INBOX_VIEW=${view?.type === 'view' ? 'present' : 'missing'}`)
  console.log(`INTEGRITY=${integrity}`)
  if (!view || view.type !== 'view' || integrity !== 'ok') process.exitCode = 1
} catch (error) {
  try { db.exec('ROLLBACK') } catch {}
  console.error(error.message)
  process.exitCode = 1
} finally {
  db.close()
}
