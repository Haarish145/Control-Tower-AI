const { randomUUID } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')

const db = new DatabaseSync('db.sqlite')

try {
  db.exec(`
    PRAGMA busy_timeout = 5000;
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS controltower_db_ControlPolicy (
      ID TEXT PRIMARY KEY,
      createdAt TEXT,
      createdBy TEXT,
      modifiedAt TEXT,
      modifiedBy TEXT,
      actionType TEXT,
      policyVersion TEXT,
      status TEXT,
      effectiveFrom TEXT,
      effectiveTo TEXT,
      currency TEXT,
      minimumAmount NUMERIC,
      maximumAmount NUMERIC,
      approvalAboveAmount NUMERIC,
      blocked INTEGER DEFAULT 0,
      reason TEXT
    );
    CREATE TABLE IF NOT EXISTS controltower_db_PolicyEvaluation (
      ID TEXT PRIMARY KEY,
      createdAt TEXT,
      createdBy TEXT,
      modifiedAt TEXT,
      modifiedBy TEXT,
      request_ID TEXT,
      policy_ID TEXT,
      policyVersion TEXT,
      decision TEXT,
      reason TEXT,
      transactionHash TEXT,
      evaluatedAt TEXT
    );
    CREATE TABLE IF NOT EXISTS ControlTowerService_ControlPolicies (
      ID TEXT PRIMARY KEY,
      createdAt TEXT,
      createdBy TEXT,
      modifiedAt TEXT,
      modifiedBy TEXT,
      actionType TEXT,
      policyVersion TEXT,
      status TEXT,
      effectiveFrom TEXT,
      effectiveTo TEXT,
      currency TEXT,
      minimumAmount NUMERIC,
      maximumAmount NUMERIC,
      approvalAboveAmount NUMERIC,
      blocked INTEGER DEFAULT 0,
      reason TEXT
    );
    CREATE TABLE IF NOT EXISTS ControlTowerService_PolicyEvaluations (
      ID TEXT PRIMARY KEY,
      createdAt TEXT,
      createdBy TEXT,
      modifiedAt TEXT,
      modifiedBy TEXT,
      request_ID TEXT,
      policy_ID TEXT,
      policyVersion TEXT,
      decision TEXT,
      reason TEXT,
      transactionHash TEXT,
      evaluatedAt TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_control_policy_lookup
      ON controltower_db_ControlPolicy(actionType,status,currency,effectiveFrom,effectiveTo);
    CREATE INDEX IF NOT EXISTS idx_policy_evaluation_request
      ON controltower_db_PolicyEvaluation(request_ID, evaluatedAt);
    CREATE INDEX IF NOT EXISTS idx_control_policy_service_lookup
      ON ControlTowerService_ControlPolicies(actionType,status,currency,effectiveFrom,effectiveTo);
    CREATE INDEX IF NOT EXISTS idx_policy_evaluation_service_request
      ON ControlTowerService_PolicyEvaluations(request_ID, evaluatedAt);
  `)

  const existing = db.prepare(`
    SELECT ID FROM controltower_db_ControlPolicy
    WHERE actionType = 'PURCHASE' AND policyVersion = 'POLICY-V1' AND status = 'ACTIVE'
  `).get()

  if (!existing) {
    db.prepare(`
      INSERT INTO controltower_db_ControlPolicy (
        ID, createdAt, actionType, policyVersion, status,
        effectiveFrom, currency, minimumAmount, maximumAmount,
        approvalAboveAmount, blocked, reason
      ) VALUES (?, ?, 'PURCHASE', 'POLICY-V1', 'ACTIVE',
        '2026-01-01', 'INR', 0.01, 100000.00, 50000.00, 0,
        'Default INR purchase policy: approval is required above INR 50000.')
    `).run(randomUUID(), new Date().toISOString())
  }

  const exactPolicy = db.prepare(
    "SELECT ID FROM ControlTowerService_ControlPolicies WHERE policyVersion='POLICY-V1' AND actionType='PURCHASE'"
  ).get()
  if (!exactPolicy) {
    const policy = db.prepare(`
      SELECT * FROM controltower_db_ControlPolicy
      WHERE actionType='PURCHASE' AND policyVersion='POLICY-V1' AND status='ACTIVE'
      LIMIT 1
    `).get()
    if (policy) {
      db.prepare(`
        INSERT INTO ControlTowerService_ControlPolicies (
          ID,createdAt,createdBy,modifiedAt,modifiedBy,actionType,policyVersion,status,
          effectiveFrom,effectiveTo,currency,minimumAmount,maximumAmount,
          approvalAboveAmount,blocked,reason
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        policy.ID,policy.createdAt,policy.createdBy,policy.modifiedAt,policy.modifiedBy,
        policy.actionType,policy.policyVersion,policy.status,policy.effectiveFrom,
        policy.effectiveTo,policy.currency,policy.minimumAmount,policy.maximumAmount,
        policy.approvalAboveAmount,policy.blocked,policy.reason
      )
    }
  }

  db.exec('COMMIT')

  const policyCount = db.prepare(
    'SELECT COUNT(*) AS count FROM controltower_db_ControlPolicy'
  ).get().count
  const policy = db.prepare(
    "SELECT policyVersion,status,currency,maximumAmount,approvalAboveAmount FROM controltower_db_ControlPolicy WHERE actionType='PURCHASE' ORDER BY createdAt DESC LIMIT 1"
  ).get()
  const result = db.prepare('PRAGMA integrity_check').get()

  console.log(`POLICY_COUNT=${policyCount}`)
  console.log(`PURCHASE_POLICY=${JSON.stringify(policy)}`)
  console.log(`INTEGRITY=${result.integrity_check}`)
  if (policyCount < 1 || result.integrity_check !== 'ok') process.exitCode = 1
} catch (error) {
  try { db.exec('ROLLBACK') } catch {}
  console.error(error.message)
  process.exitCode = 1
} finally {
  db.close()
}
