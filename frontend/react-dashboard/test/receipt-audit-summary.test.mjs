import assert from 'node:assert/strict'
import test from 'node:test'
import { createReceiptAuditSummary } from '../src/receipt-audit-summary.js'

test('creates an audit summary without including the signed receipt token', () => {
  const signedToken = 'sample-signed-jwt-that-must-not-be-exported'
  const summary = createReceiptAuditSummary({
    ID: 'consumption-1',
    request_ID: 'request-1',
    consumptionStatus: 'CONSUMED',
    transactionHash: 'a'.repeat(64),
    createdBy: 'receipt-consumer',
    consumedAt: '2026-12-24T10:00:00.000Z',
    receiptExpiresAt: '2026-12-24T10:02:00.000Z',
    receipt: signedToken,
  }, '2026-12-24T10:01:00.000Z')

  assert.equal(summary.consumptionID, 'consumption-1')
  assert.equal(summary.requestID, 'request-1')
  assert.equal(summary.status, 'CONSUMED')
  assert.equal(summary.generatedAt, '2026-12-24T10:01:00.000Z')
  assert.equal(Object.hasOwn(summary, 'receipt'), false)
  assert.equal(JSON.stringify(summary).includes(signedToken), false)
})
