import test from 'node:test'
import assert from 'node:assert/strict'
import {
  executeAuthorizedTransaction,
  validateBusinessTransaction,
} from '../srv/lib/sap-execution-boundary.js'

const validTransaction = {
  ID: 'request-1',
  requestedBy: 'test-user',
  agent_ID: 'agent-1',
  actionType: 'PURCHASE',
  payload: JSON.stringify({ purpose: 'unit test' }),
  amount: '60000.00',
  currency: 'INR',
}

test('accepts a well-formed transaction within the configured demo limit', () => {
  assert.equal(
    validateBusinessTransaction(validTransaction, { maxAmount: 100000 }).status,
    'VALIDATED'
  )
})

test('fails closed when amount exceeds the simulator limit', () => {
  const result = validateBusinessTransaction(validTransaction, { maxAmount: 50000 })
  assert.equal(result.status, 'BUDGET_EXCEEDED')
  assert.equal(result.valid, false)
})

test('rejects a supplier on the simulator blocked list', () => {
  const transaction = {
    ...validTransaction,
    payload: JSON.stringify({ supplierID: 'SUPPLIER-7' }),
  }
  const result = validateBusinessTransaction(transaction, {
    maxAmount: 100000,
    blockedSupplierIDs: ['SUPPLIER-7'],
  })
  assert.equal(result.status, 'SUPPLIER_BLOCKED')
})

test('does not apply a fabricated blocked-supplier entry by default', () => {
  const previous = process.env.SAP_SIMULATOR_BLOCKED_SUPPLIERS
  delete process.env.SAP_SIMULATOR_BLOCKED_SUPPLIERS

  try {
    const transaction = {
      ...validTransaction,
      payload: JSON.stringify({ supplierID: 'SUPPLIER-7' }),
    }
    assert.equal(
      validateBusinessTransaction(transaction, { maxAmount: 100000 }).status,
      'VALIDATED'
    )
  } finally {
    if (previous === undefined) {
      delete process.env.SAP_SIMULATOR_BLOCKED_SUPPLIERS
    } else {
      process.env.SAP_SIMULATOR_BLOCKED_SUPPLIERS = previous
    }
  }
})

test('rejects unsupported action types and malformed payloads', () => {
  assert.equal(
    validateBusinessTransaction({ ...validTransaction, actionType: 'DELETE' }).status,
    'UNSUPPORTED_ACTION'
  )
  assert.equal(
    validateBusinessTransaction({ ...validTransaction, payload: '{' }).status,
    'INVALID_PAYLOAD'
  )
})

test('rejects an invalid receipt before any simulator execution', async () => {
  const result = await executeAuthorizedTransaction({
    receipt: 'not-a-signed-receipt',
    transaction: validTransaction,
  })
  assert.equal(result.status, 'INVALID_RECEIPT')
  assert.equal(result.accepted, false)
})
