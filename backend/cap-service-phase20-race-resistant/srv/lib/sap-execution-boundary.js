import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { verifyAuthorizationReceipt } from './receipt-service.js'
import { generateTransactionHash } from './transaction-integrity.js'
import { getPostgresPool, isPostgresPersistence } from './postgres-persistence.js'

const DB_PATH = process.env.CONTROLTOWER_SAP_EXECUTION_LEDGER_PATH
  ? resolve(process.env.CONTROLTOWER_SAP_EXECUTION_LEDGER_PATH)
  : resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../sap-execution-ledger.sqlite'
    )

const DEFAULT_MAX_AMOUNT = 100000
const SUPPORTED_ACTIONS = new Set(['PURCHASE'])

function configuredMaxAmount() {
  const configured = process.env.SAP_SIMULATOR_MAX_AMOUNT
  if (configured === undefined) return DEFAULT_MAX_AMOUNT
  const amount = Number(configured)
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('SAP_SIMULATOR_MAX_AMOUNT must be a positive number')
  }
  return amount
}

function configuredBlockedSuppliers() {
  const configured = process.env.SAP_SIMULATOR_BLOCKED_SUPPLIERS
  if (configured === undefined) return []
  return configured.split(',').map(value => value.trim()).filter(Boolean)
}

export function validateBusinessTransaction(
  transaction,
  {
    maxAmount = configuredMaxAmount(),
    blockedSupplierIDs = configuredBlockedSuppliers(),
  } = {}
) {
  if (!transaction || typeof transaction !== 'object') {
    return { valid: false, status: 'INVALID_TRANSACTION', reason: 'Transaction is required.' }
  }

  if (!transaction.ID || !transaction.requestedBy || !transaction.agent_ID) {
    return {
      valid: false,
      status: 'INVALID_TRANSACTION',
      reason: 'Request ID, requester and agent ID are required.',
    }
  }

  if (!SUPPORTED_ACTIONS.has(transaction.actionType)) {
    return {
      valid: false,
      status: 'UNSUPPORTED_ACTION',
      reason: `The simulator does not support action type ${transaction.actionType || '(empty)'}.`,
    }
  }

  const amount = Number(transaction.amount)
  if (!Number.isFinite(amount) || amount <= 0) {
    return { valid: false, status: 'INVALID_AMOUNT', reason: 'Amount must be a positive number.' }
  }
  if (amount > maxAmount) {
    return {
      valid: false,
      status: 'BUDGET_EXCEEDED',
      reason: `Amount exceeds the simulator limit of ${maxAmount}.`,
    }
  }

  if (!/^[A-Z]{3}$/.test(transaction.currency || '')) {
    return {
      valid: false,
      status: 'INVALID_CURRENCY',
      reason: 'Currency must be a three-letter uppercase code.',
    }
  }

  let payload
  try {
    payload = typeof transaction.payload === 'string'
      ? JSON.parse(transaction.payload)
      : transaction.payload
  } catch {
    return { valid: false, status: 'INVALID_PAYLOAD', reason: 'Payload must contain valid JSON.' }
  }

  const supplierID = payload && typeof payload === 'object'
    ? payload.supplierID
    : undefined
  if (supplierID && blockedSupplierIDs.includes(supplierID)) {
    return {
      valid: false,
      status: 'SUPPLIER_BLOCKED',
      reason: 'The simulator rejected a supplier on its blocked-supplier list.',
    }
  }

  return { valid: true, status: 'VALIDATED', reason: 'Simulator business checks passed.' }
}

function openLedger() {
  const db = new DatabaseSync(DB_PATH)
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS sap_execution_ledger (
      execution_id TEXT PRIMARY KEY,
      jti TEXT NOT NULL UNIQUE,
      request_id TEXT NOT NULL,
      transaction_hash TEXT NOT NULL UNIQUE,
      action_type TEXT NOT NULL,
      authorization_type TEXT NOT NULL,
      executed_at TEXT NOT NULL,
      execution_status TEXT NOT NULL
    );
  `)
  return db
}

export async function executeAuthorizedTransaction({ receipt, transaction }) {
  let claims
  try {
    claims = await verifyAuthorizationReceipt(receipt)
  } catch {
    return {
      accepted: false,
      status: 'INVALID_RECEIPT',
      reason: 'Authorization receipt could not be verified.',
    }
  }

  const requestID = transaction?.ID ?? transaction?.requestID
  if (!transaction || !requestID) {
    return {
      accepted: false,
      status: 'INVALID_TRANSACTION',
      reason: 'Transaction and request ID are required.',
    }
  }
  if (claims.requestID !== requestID) {
    return {
      accepted: false,
      status: 'REQUEST_ID_MISMATCH',
      reason: 'Receipt request ID does not match the transaction.',
      requestID,
    }
  }
  if (claims.actionType !== transaction.actionType) {
    return {
      accepted: false,
      status: 'ACTION_TYPE_MISMATCH',
      reason: 'Receipt action type does not match the transaction.',
      requestID,
    }
  }

  const transactionHash = generateTransactionHash(transaction)
  if (claims.transactionHash !== transactionHash) {
    return {
      accepted: false,
      status: 'TRANSACTION_HASH_MISMATCH',
      reason: 'Receipt fingerprint does not match the transaction.',
      requestID,
      transactionHash,
    }
  }

  const businessValidation = validateBusinessTransaction(transaction)
  if (!businessValidation.valid) {
    return {
      accepted: false,
      status: businessValidation.status,
      reason: businessValidation.reason,
      requestID,
      transactionHash,
      jti: claims.jti,
    }
  }

  if (isPostgresPersistence()) {
    const pool = getPostgresPool()
    const client = await pool.connect()
    let transactionOpen = false
    try {
      await client.query('BEGIN')
      transactionOpen = true
      const executionID = randomUUID()
      const executedAt = new Date().toISOString()
      await client.query(
        `INSERT INTO controltower_simulator_execution_ledger (
          execution_id, jti, request_id, transaction_hash,
          action_type, authorization_type, executed_at, execution_status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          executionID,
          claims.jti,
          requestID,
          transactionHash,
          claims.actionType,
          claims.authorizationType,
          executedAt,
          'SIMULATED',
        ],
      )
      await client.query('COMMIT')
      transactionOpen = false

      return {
        accepted: true,
        status: 'SIMULATED',
        reason: 'Receipt, transaction fingerprint and simulator business checks passed. No SAP system was called.',
        requestID,
        executionID,
        transactionHash,
        actionType: claims.actionType,
        jti: claims.jti,
      }
    } catch (error) {
      if (transactionOpen) await client.query('ROLLBACK')
      if (error.code === '23505') {
        const byJTI = await pool.query(
          'SELECT execution_id FROM controltower_simulator_execution_ledger WHERE jti = $1',
          [claims.jti],
        )
        if (byJTI.rowCount) {
          return {
            accepted: false,
            status: 'REPLAY_DETECTED',
            reason: 'This receipt has already been used at the simulator boundary.',
            requestID,
            jti: claims.jti,
          }
        }

        const byTransaction = await pool.query(
          'SELECT execution_id FROM controltower_simulator_execution_ledger WHERE transaction_hash = $1',
          [transactionHash],
        )
        if (byTransaction.rowCount) {
          return {
            accepted: false,
            status: 'DUPLICATE_TRANSACTION',
            reason: 'This transaction fingerprint has already been executed.',
            requestID,
            transactionHash,
          }
        }
      }
      throw error
    } finally {
      client.release()
    }
  }

  const db = openLedger()
  try {
    db.exec('BEGIN IMMEDIATE')
    try {
      const executionID = randomUUID()
      const executedAt = new Date().toISOString()
      db.prepare(`
        INSERT INTO sap_execution_ledger (
          execution_id, jti, request_id, transaction_hash,
          action_type, authorization_type, executed_at, execution_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        executionID,
        claims.jti,
        requestID,
        transactionHash,
        claims.actionType,
        claims.authorizationType,
        executedAt,
        'SIMULATED'
      )
      db.exec('COMMIT')

      return {
        accepted: true,
        status: 'SIMULATED',
        reason: 'Receipt, transaction fingerprint and simulator business checks passed. No SAP system was called.',
        requestID,
        executionID,
        transactionHash,
        actionType: claims.actionType,
        jti: claims.jti,
      }
    } catch (error) {
      db.exec('ROLLBACK')
      if (error.code === 'ERR_SQLITE_ERROR') {
        const byJTI = db.prepare(
          'SELECT execution_id FROM sap_execution_ledger WHERE jti = ?'
        ).get(claims.jti)
        if (byJTI) {
          return {
            accepted: false,
            status: 'REPLAY_DETECTED',
            reason: 'This receipt has already been used at the simulator boundary.',
            requestID,
            jti: claims.jti,
          }
        }

        const byTransaction = db.prepare(
          'SELECT execution_id FROM sap_execution_ledger WHERE transaction_hash = ?'
        ).get(transactionHash)
        if (byTransaction) {
          return {
            accepted: false,
            status: 'DUPLICATE_TRANSACTION',
            reason: 'This transaction fingerprint has already been executed.',
            requestID,
            transactionHash,
          }
        }
      }
      throw error
    }
  } finally {
    db.close()
  }
}
