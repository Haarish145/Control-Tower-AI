const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const suppliedFixtureDirectory = process.env.CONTROLTOWER_TEST_FIXTURE_DIR;
const fixtureDirectory = suppliedFixtureDirectory ||
  fs.mkdtempSync(path.join(os.tmpdir(), 'controltower-replay-'));
const fixture = path.resolve(fixtureDirectory, 'phase20-replay-isolated-test.sqlite');

try {
  if (fs.existsSync(fixture)) fs.rmSync(fixture, { force: true });
  const db = new DatabaseSync(fixture);
  db.exec(
    'CREATE TABLE ReceiptConsumptions (ID TEXT PRIMARY KEY, jti TEXT NOT NULL);' +
    'CREATE UNIQUE INDEX uniqueJti ON ReceiptConsumptions(jti);'
  );
  const insert = db.prepare('INSERT INTO ReceiptConsumptions (ID,jti) VALUES (?,?)');
  const jti = '00000000-0000-4000-8000-000000000001';
  insert.run('test-1', jti);
  console.log('FIRST_INSERT=SUCCESS');

  let rejected = false;
  try {
    insert.run('test-2', jti);
    console.log('DUPLICATE_INSERT=UNEXPECTED_SUCCESS');
  } catch (error) {
    rejected = true;
    console.log('DUPLICATE_INSERT=REJECTED');
    console.log(`ERROR_CODE=${error.code}`);
  }

  const rowCount = db.prepare('SELECT COUNT(*) AS count FROM ReceiptConsumptions').get().count;
  const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
  console.log(`ROW_COUNT=${rowCount}`);
  console.log(`INTEGRITY=${integrity}`);
  db.close();
  if (!rejected || rowCount !== 1 || integrity !== 'ok') process.exitCode = 1;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (!suppliedFixtureDirectory) {
    fs.rmSync(fixtureDirectory, { recursive: true, force: true });
  }
}
