import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const migrationScript = fileURLToPath(
  new URL('../migrate-execution-assignment.cjs', import.meta.url)
)

test('execution-assignment migration preserves requests and is idempotent', () => {
  const directory = mkdtempSync(join(tmpdir(), 'controltower-assignment-'))
  const databasePath = join(directory, 'db.sqlite')
  let migratedDatabase

  try {
    const database = new DatabaseSync(databasePath)
    database.exec(`
      CREATE TABLE controltower_db_ActionRequest (
        ID TEXT PRIMARY KEY,
        requestedBy TEXT
      );
      INSERT INTO controltower_db_ActionRequest (ID, requestedBy)
        VALUES ('legacy-request', 'legacy-admin');
      CREATE VIEW ControlTowerService_Requests AS
        SELECT ID, requestedBy FROM controltower_db_ActionRequest;
    `)
    database.close()

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const migration = spawnSync(process.execPath, [migrationScript, databasePath], {
        encoding: 'utf8',
      })
      assert.equal(migration.status, 0, migration.stderr)
      assert.match(migration.stdout, /ASSIGNED_ISSUER_COLUMN=present/)
      assert.match(migration.stdout, /INTEGRITY=ok/)
    }

    migratedDatabase = new DatabaseSync(databasePath)
    const request = migratedDatabase.prepare(`
      SELECT ID, requestedBy, assignedExecutionIssuer
      FROM ControlTowerService_Requests
      WHERE ID = 'legacy-request'
    `).get()
    assert.equal(request.ID, 'legacy-request')
    assert.equal(request.requestedBy, 'legacy-admin')
    assert.equal(request.assignedExecutionIssuer, null)
  } finally {
    migratedDatabase?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
