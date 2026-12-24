const { DatabaseSync } = require('node:sqlite')

const db = new DatabaseSync('db.sqlite')

try {
  db.exec(`
    PRAGMA busy_timeout = 5000;
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS ControlTowerService_AgentSuspensions (
      ID TEXT PRIMARY KEY,
      createdAt TEXT,
      createdBy TEXT,
      modifiedAt TEXT,
      modifiedBy TEXT,
      agent_ID TEXT,
      status TEXT,
      reason TEXT,
      suspendedAt TEXT,
      suspendedBy TEXT,
      reactivatedAt TEXT,
      reactivatedBy TEXT
    );
    DROP TABLE IF EXISTS controltower_db_AgentSuspension;
    CREATE INDEX IF NOT EXISTS idx_agent_suspension_agent
      ON ControlTowerService_AgentSuspensions(agent_ID);
    CREATE INDEX IF NOT EXISTS idx_agent_suspension_status
      ON ControlTowerService_AgentSuspensions(status);
    COMMIT;
  `)

  const table = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='ControlTowerService_AgentSuspensions'"
  ).get()
  const result = db.prepare('PRAGMA integrity_check').get()
  console.log(`TABLE=${table?.name ?? 'MISSING'}`)
  console.log(`INTEGRITY=${result.integrity_check}`)
  if (!table || result.integrity_check !== 'ok') process.exitCode = 1
} catch (error) {
  try { db.exec('ROLLBACK') } catch {}
  console.error(error.message)
  process.exitCode = 1
} finally {
  db.close()
}
