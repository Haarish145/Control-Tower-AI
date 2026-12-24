import {
  createHash,
  createPrivateKey,
  createPublicKey,
  createSign,
  createVerify,
} from 'node:crypto'
import { getPostgresPool } from './srv/lib/postgres-persistence.js'

function decodeKey(envName) {
  const encoded = process.env[envName]
  if (!encoded) throw new Error(`${envName} is required`)
  return Buffer.from(encoded, 'base64').toString('utf8')
}

function verifyReceiptKeyPair(privateKeyPem, publicKeyPem) {
  const privateKey = createPrivateKey(privateKeyPem)
  const publicKey = createPublicKey(publicKeyPem)
  if (privateKey.asymmetricKeyType !== 'rsa' || publicKey.asymmetricKeyType !== 'rsa') {
    throw new Error('Receipt signing keys must use RSA')
  }

  const challenge = Buffer.from('CONTROLTOWER receipt signing key pair check')
  const signer = createSign('RSA-SHA256')
  signer.update(challenge)
  signer.end()
  const signature = signer.sign(privateKey)
  const verifier = createVerify('RSA-SHA256')
  verifier.update(challenge)
  verifier.end()
  if (!verifier.verify(publicKey, signature)) {
    throw new Error('Receipt signing public and private keys do not match')
  }

  return createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex')
}

function verifyAuditCheckpointKeyPair() {
  const privateKeyPem = decodeKey('CONTROLTOWER_AUDIT_CHECKPOINT_PRIVATE_KEY_B64')
  const publicKeyPem = decodeKey('CONTROLTOWER_AUDIT_CHECKPOINT_PUBLIC_KEY_B64')
  const privateKey = createPrivateKey(privateKeyPem)
  const publicKey = createPublicKey(publicKeyPem)
  if (privateKey.asymmetricKeyType !== 'rsa' || publicKey.asymmetricKeyType !== 'rsa') {
    throw new Error('Audit checkpoint signing keys must use RSA')
  }

  const challenge = Buffer.from('CONTROLTOWER audit checkpoint key pair check')
  const signer = createSign('RSA-SHA256')
  signer.update(challenge)
  signer.end()
  const signature = signer.sign(privateKey)
  const verifier = createVerify('RSA-SHA256')
  verifier.update(challenge)
  verifier.end()
  if (!verifier.verify(publicKey, signature)) {
    throw new Error('Audit checkpoint signing public and private keys do not match')
  }
}

const pool = getPostgresPool()

try {
  verifyAuditCheckpointKeyPair()

  await pool.query(`
    CREATE TABLE IF NOT EXISTS controltower_signing_keys (
      key_id TEXT PRIMARY KEY,
      public_key_pem TEXT NOT NULL,
      public_key_path TEXT,
      private_key_path TEXT,
      revoked BOOLEAN NOT NULL DEFAULT FALSE,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS controltower_registry_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS controltower_key_management_audit (
      event_id UUID PRIMARY KEY,
      key_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      performed_by TEXT NOT NULL,
      event_time TIMESTAMPTZ NOT NULL,
      result TEXT NOT NULL,
      details TEXT,
      previous_hash TEXT NOT NULL,
      event_hash TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS controltower_simulator_execution_ledger (
      execution_id UUID PRIMARY KEY,
      jti TEXT NOT NULL UNIQUE,
      request_id TEXT NOT NULL,
      transaction_hash TEXT NOT NULL UNIQUE,
      action_type TEXT NOT NULL,
      authorization_type TEXT NOT NULL,
      executed_at TIMESTAMPTZ NOT NULL,
      execution_status TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS controltower_audit_checkpoints (
      sequence_number BIGINT PRIMARY KEY,
      checkpoint_id UUID NOT NULL UNIQUE,
      document_json TEXT NOT NULL,
      file_hash CHAR(64) NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS controltower_audit_checkpoint_events (
      event_id CHAR(64) PRIMARY KEY,
      sequence_number BIGINT NOT NULL
        REFERENCES controltower_audit_checkpoints(sequence_number)
        ON DELETE RESTRICT
    );
    CREATE TABLE IF NOT EXISTS controltower_security_reports (
      id BIGSERIAL PRIMARY KEY,
      filename TEXT NOT NULL UNIQUE,
      generated_at TIMESTAMPTZ NOT NULL,
      report_json JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS controltower_security_alert_state (
      singleton_id SMALLINT PRIMARY KEY CHECK (singleton_id = 1),
      state_json JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS controltower_security_alert_history (
      id BIGSERIAL PRIMARY KEY,
      event_time TIMESTAMPTZ NOT NULL,
      event_json JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS controltower_backup_status (
      singleton_id SMALLINT PRIMARY KEY CHECK (singleton_id = 1),
      status_json JSONB NOT NULL
    );
  `)

  const privateKeyPem = decodeKey('CONTROLTOWER_RECEIPT_PRIVATE_KEY_B64')
  const publicKeyPem = decodeKey('CONTROLTOWER_RECEIPT_PUBLIC_KEY_B64')
  const keyID = verifyReceiptKeyPair(privateKeyPem, publicKeyPem)
  const existingKey = await pool.query(
    'SELECT public_key_pem FROM controltower_signing_keys WHERE key_id = $1',
    [keyID],
  )

  if (!existingKey.rowCount) {
    const activeSetting = await pool.query(
      'SELECT setting_value FROM controltower_registry_settings WHERE setting_key = $1',
      ['activeSigningKeyID'],
    )
    if (activeSetting.rowCount) {
      throw new Error('Configured receipt signing key does not match the active PostgreSQL key')
    }

    await pool.query(
      `INSERT INTO controltower_signing_keys
        (key_id, public_key_pem, public_key_path, private_key_path)
       VALUES ($1, $2, NULL, NULL)
       ON CONFLICT (key_id) DO NOTHING`,
      [keyID, publicKeyPem],
    )
  } else if (existingKey.rows[0].public_key_pem !== publicKeyPem) {
    throw new Error('Configured receipt public key does not match its PostgreSQL registry entry')
  }

  await pool.query(
    `INSERT INTO controltower_registry_settings (setting_key, setting_value)
     VALUES ($1, $2)
     ON CONFLICT (setting_key) DO NOTHING`,
    ['activeSigningKeyID', keyID],
  )
} finally {
  await pool.end()
}
