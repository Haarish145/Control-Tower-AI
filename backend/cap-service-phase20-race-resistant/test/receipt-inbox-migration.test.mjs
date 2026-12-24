import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const migrationScript = fileURLToPath(
  new URL('../migrate-receipt-inbox.cjs', import.meta.url)
)

test('receipt inbox migration creates its table and projection idempotently', () => {
  const directory = mkdtempSync(join(tmpdir(), 'controltower-receipt-inbox-'))
  const databasePath = join(directory, 'db.sqlite')
  let database

  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const migration = spawnSync(process.execPath, [migrationScript, databasePath], {
        encoding: 'utf8',
      })
      assert.equal(migration.status, 0, migration.stderr)
      assert.match(migration.stdout, /RECEIPT_INBOX_VIEW=present/)
      assert.match(migration.stdout, /INTEGRITY=ok/)
    }

    database = new DatabaseSync(databasePath)
    const inboxView = database.prepare(
      "SELECT type FROM sqlite_master WHERE name = 'ControlTowerService_AuthorizationReceiptInbox'"
    ).get()
    assert.equal(inboxView.type, 'view')

    database.prepare(`
      INSERT INTO controltower_db_AuthorizationReceiptInbox
        (ID, jti, status, sourceIssuer, expiresAt)
      VALUES (?, ?, ?, ?, ?)
    `).run('inbox-1', 'receipt-jti-1', 'PENDING', 'issuer-1', '2026-12-18T00:02:00.000Z')
    database.exec('DROP VIEW ControlTowerService_AuthorizationReceiptInbox')
    database.close()
    database = undefined

    const repair = spawnSync(process.execPath, [migrationScript, databasePath], {
      encoding: 'utf8',
    })
    assert.equal(repair.status, 0, repair.stderr)

    database = new DatabaseSync(databasePath)
    const entry = database.prepare(`
      SELECT ID, jti, status
      FROM ControlTowerService_AuthorizationReceiptInbox
      WHERE ID = ?
    `).get('inbox-1')
    assert.equal(entry.ID, 'inbox-1')
    assert.equal(entry.jti, 'receipt-jti-1')
    assert.equal(entry.status, 'PENDING')
    assert.throws(() => database.prepare(`
      INSERT INTO controltower_db_AuthorizationReceiptInbox
        (ID, jti, status, sourceIssuer, expiresAt)
      VALUES (?, ?, ?, ?, ?)
    `).run('inbox-2', 'receipt-jti-1', 'PENDING', 'issuer-1', '2026-12-18T00:02:00.000Z'))
  } finally {
    database?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
