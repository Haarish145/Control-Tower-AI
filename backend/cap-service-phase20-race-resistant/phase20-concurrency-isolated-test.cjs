const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const suppliedFixtureDirectory = process.env.CONTROLTOWER_TEST_FIXTURE_DIR;
const fixtureDirectory = suppliedFixtureDirectory ||
  fs.mkdtempSync(path.join(os.tmpdir(), 'controltower-concurrency-'));
const fixture = path.resolve(fixtureDirectory, 'phase20-concurrency-isolated-test.sqlite');

async function run() {
  if (fs.existsSync(fixture)) fs.rmSync(fixture, { force: true });
  const setup = new DatabaseSync(fixture);
  setup.exec(
    'CREATE TABLE ReceiptConsumptions (ID TEXT PRIMARY KEY,jti TEXT NOT NULL);' +
    'CREATE UNIQUE INDEX uniqueJti ON ReceiptConsumptions(jti);'
  );
  setup.close();

  const jti = '00000000-0000-4000-8000-000000000002';
  const attempt = id => new Promise(resolve => setImmediate(() => {
    const db = new DatabaseSync(fixture);
    try {
      db.prepare('INSERT INTO ReceiptConsumptions (ID,jti) VALUES (?,?)').run(id, jti);
      resolve('SUCCESS');
    } catch (error) {
      resolve(`REJECTED:${error.code}`);
    } finally {
      db.close();
    }
  }));

  const results = await Promise.all([attempt('concurrent-1'), attempt('concurrent-2')]);
  const db = new DatabaseSync(fixture, { readOnly: true });
  const successCount = results.filter(result => result === 'SUCCESS').length;
  const rejectedCount = results.filter(result => result.startsWith('REJECTED:')).length;
  const rowCount = db.prepare('SELECT COUNT(*) AS count FROM ReceiptConsumptions').get().count;
  const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
  db.close();

  console.log('RESULTS=', results);
  console.log('SUCCESS_COUNT=', successCount);
  console.log('REJECTED_COUNT=', rejectedCount);
  console.log('ROW_COUNT=', rowCount);
  console.log('INTEGRITY=', integrity);
  if (successCount !== 1 || rejectedCount !== 1 || rowCount !== 1 || integrity !== 'ok') {
    process.exitCode = 1;
  }
}

run()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    if (!suppliedFixtureDirectory) {
      fs.rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  });
