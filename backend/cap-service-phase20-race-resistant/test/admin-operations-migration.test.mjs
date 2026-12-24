import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const migrationScript = fileURLToPath(
  new URL('../migrate-admin-operations.cjs', import.meta.url)
)

test('admin operations migration adds fields and reminder retention table idempotently', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'controltower-admin-migration-'))
  const databasePath = path.join(directory, 'application.sqlite')
  const database = new DatabaseSync(databasePath)

  try {
    database.exec(`
      CREATE TABLE controltower_db_ActionRequest (
        ID NVARCHAR(36) PRIMARY KEY,
        createdAt TIMESTAMP_TEXT,
        modifiedAt TIMESTAMP_TEXT,
        assignedExecutionIssuer NVARCHAR(120)
      );
      CREATE TABLE controltower_db_ApprovalRequests (
        ID NVARCHAR(36) PRIMARY KEY,
        status NVARCHAR(20)
      );
      CREATE TABLE controltower_db_PolicyEvaluation (
        ID NVARCHAR(36) PRIMARY KEY,
        request_ID NVARCHAR(36),
        policyVersion NVARCHAR(20)
      );
      INSERT INTO controltower_db_ActionRequest
        (ID, createdAt, modifiedAt, assignedExecutionIssuer)
        VALUES ('legacy-request', '2026-01-01', '2026-01-02', 'issuer-1');
    `)
    database.close()

    for (let run = 0; run < 2; run += 1) {
      const migration = spawnSync(process.execPath, [migrationScript, databasePath], {
        encoding: 'utf8',
      })
      assert.equal(migration.status, 0, migration.stderr)
      assert.match(migration.stdout, /ADMIN_REMINDER_TABLE=present/)
      assert.match(migration.stdout, /INTEGRITY=ok/)
    }

    const migratedDatabase = new DatabaseSync(databasePath)
    const requestColumns = migratedDatabase.prepare(
      'PRAGMA table_info(controltower_db_ActionRequest)'
    ).all()
    const approvalColumns = migratedDatabase.prepare(
      'PRAGMA table_info(controltower_db_ApprovalRequests)'
    ).all()
    const policyColumns = migratedDatabase.prepare(
      'PRAGMA table_info(controltower_db_PolicyEvaluation)'
    ).all()
    const backfilledAssignment = migratedDatabase.prepare(
      'SELECT executionIssuerAssignedAt FROM controltower_db_ActionRequest WHERE ID = ?'
    ).get('legacy-request')
    const reminderColumns = migratedDatabase.prepare(
      'PRAGMA table_info(controltower_db_AdminWorkflowReminder)'
    ).all()

    assert.ok(requestColumns.some(column => column.name === 'executionIssuerAssignedAt'))
    assert.ok(approvalColumns.some(column => column.name === 'decidedBy'))
    assert.ok(policyColumns.some(column => column.name === 'policySnapshot'))
    assert.equal(backfilledAssignment.executionIssuerAssignedAt, '2026-01-02')
    assert.ok(reminderColumns.some(column => column.name === 'expiresAt'))
    assert.equal(
      migratedDatabase.prepare(
        "SELECT type FROM sqlite_master WHERE name = 'ControlTowerService_Requests'"
      ).get().type,
      'view'
    )
    migratedDatabase.close()
  } finally {
    try { database.close() } catch {}
    rmSync(directory, { recursive: true, force: true })
  }
})
