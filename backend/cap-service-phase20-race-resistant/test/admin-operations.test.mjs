import assert from 'node:assert/strict'
import test from 'node:test'
import cds from '@sap/cds'
import {
  collectOverdueWorkflowReminders,
  getAdminEmailConfiguration,
} from '../srv/lib/admin-workflow-reminders.js'
import { createAdminOperationsOverview } from '../srv/lib/admin-operations-overview.js'

const now = Date.parse('2026-12-24T12:00:00.000Z')
const hoursAgo = hours => new Date(now - hours * 60 * 60 * 1000).toISOString()

test('exposes the Administrator operations endpoint only to Administrators', async () => {
  const model = await cds.load(['db', 'srv'])
  const action = model.definitions['ControlTowerService.getAdminOperationsOverview']
  assert.equal(action['@requires'], 'Administrator')
})

test('creates once-daily reminders for pending approval, issuer and receipt stages', () => {
  const reminders = collectOverdueWorkflowReminders({
    now,
    approvals: [
      {
        ID: 'approval-1',
        request_ID: 'request-1',
        assignedApprover: 'ROLE:ApprovalManager',
        status: 'PENDING',
        requestedAt: hoursAgo(49),
      },
      {
        ID: 'approval-2',
        request_ID: 'request-2',
        status: 'APPROVED',
        requestedAt: hoursAgo(72),
        decidedAt: hoursAgo(20),
      },
    ],
    requests: [
      {
        ID: 'request-2',
        controlDecision: 'APPROVAL_REQUIRED',
        assignedExecutionIssuer: 'issuer-1',
        executionIssuerAssignedAt: hoursAgo(72),
        createdAt: hoursAgo(80),
      },
      {
        ID: 'request-3',
        controlDecision: 'ALLOW',
        assignedExecutionIssuer: 'issuer-2',
        executionIssuerAssignedAt: hoursAgo(49),
      },
      {
        ID: 'request-4',
        controlDecision: 'ALLOW',
        assignedExecutionIssuer: 'issuer-3',
        executionIssuerAssignedAt: hoursAgo(80),
      },
    ],
    executionEvents: [
      { requestID: 'request-4', eventType: 'SIMULATOR_EXECUTED' },
    ],
    receiptInbox: [
      {
        ID: 'inbox-1',
        request_ID: 'request-5',
        status: 'PENDING',
        receivedAt: hoursAgo(25),
        expiresAt: hoursAgo(24),
      },
    ],
  })

  assert.deepEqual(
    reminders.map(({ workflow, requestID, reminderNumber }) => [
      workflow,
      requestID,
      reminderNumber,
    ]),
    [
      ['APPROVAL', 'request-1', 2],
      ['EXECUTION_ISSUER', 'request-3', 2],
      ['RECEIPT_CONSUMER', 'request-5', 1],
    ]
  )
  assert.match(reminders[2].message, /receipt has expired/i)
})

test('does not remind early or for the exact receipt that was consumed', () => {
  const reminders = collectOverdueWorkflowReminders({
    now,
    approvals: [{
      ID: 'approval-new',
      request_ID: 'request-new',
      status: 'PENDING',
      requestedAt: hoursAgo(23),
    }],
    receiptInbox: [{
      ID: 'inbox-consumed',
      request_ID: 'request-consumed',
      status: 'EXPIRED',
      jti: 'consumed-jti',
      receivedAt: hoursAgo(48),
      expiresAt: hoursAgo(47),
    }, {
      ID: 'inbox-new',
      request_ID: 'request-with-new-receipt',
      status: 'PENDING',
      jti: 'new-jti',
      receivedAt: hoursAgo(25),
      expiresAt: hoursAgo(24),
    }],
    consumptions: [
      { request_ID: 'request-consumed', jti: 'consumed-jti' },
      { request_ID: 'request-with-new-receipt', jti: 'older-jti' },
    ],
  })

  assert.deepEqual(
    reminders.map(({ workflow, requestID }) => [workflow, requestID]),
    [['RECEIPT_CONSUMER', 'request-with-new-receipt']]
  )
})

test('requires valid administrator and SMTP email configuration', () => {
  assert.equal(getAdminEmailConfiguration({}).configured, false)

  const configuration = getAdminEmailConfiguration({
    CONTROLTOWER_SMTP_HOST: 'mail.example.com',
    CONTROLTOWER_SMTP_PORT: '587',
    CONTROLTOWER_SMTP_USER: 'controltower',
    CONTROLTOWER_SMTP_PASSWORD: 'private-test-value',
    CONTROLTOWER_SMTP_FROM: 'controltower@example.com',
    CONTROLTOWER_ADMIN_EMAILS: 'admin@example.com,security@example.com',
    CONTROLTOWER_SMTP_SECURE: 'false',
  })
  assert.equal(configuration.configured, true)
  assert.deepEqual(configuration.recipients, [
    'admin@example.com',
    'security@example.com',
  ])
  assert.equal(configuration.secure, false)
  assert.equal(configuration.auth.pass, 'private-test-value')

  const invalidConfiguration = getAdminEmailConfiguration({
    CONTROLTOWER_SMTP_HOST: 'mail.example.com',
    CONTROLTOWER_SMTP_PORT: '587',
    CONTROLTOWER_SMTP_FROM: 'not-an-email',
    CONTROLTOWER_ADMIN_EMAILS: 'admin@example.com',
  })
  assert.equal(invalidConfiguration.configured, false)
  assert.match(invalidConfiguration.error, /sender address is invalid/i)
})

test('returns admin workflow details without signed JWTs or receipt JTIs', () => {
  const signedToken = 'private-test-signed-receipt'
  const receiptJti = 'private-test-receipt-jti'
  const overview = createAdminOperationsOverview({
    generatedAt: '2026-12-24T12:00:00.000Z',
    requests: [{
      ID: 'request-1',
      createdAt: hoursAgo(10),
      requestedBy: 'requester-1',
      actionType: 'PURCHASE',
      evaluationDecision: 'APPROVAL_REQUIRED',
    }],
    policyEvaluations: [{
      ID: 'policy-evaluation-1',
      request_ID: 'request-1',
      policyVersion: 'POLICY-V2',
      policySnapshot: '{"maximumAmount":1000}',
    }],
    receiptInbox: [{
      ID: 'receipt-inbox-1',
      request_ID: 'request-1',
      status: 'PENDING',
      receipt: signedToken,
      jti: receiptJti,
    }],
    receiptConsumptions: [{
      ID: 'consumption-1',
      request_ID: 'request-1',
      jti: receiptJti,
      receipt: signedToken,
      consumptionStatus: 'CONSUMED',
    }],
  })

  const serialized = JSON.stringify(overview)
  assert.equal(overview.records[0].policyEvaluations[0].policySnapshot, '{"maximumAmount":1000}')
  assert.equal(serialized.includes(signedToken), false)
  assert.equal(serialized.includes(receiptJti), false)
})

test('limits the Administrator activity view to 30 days without mutating source records', () => {
  const sourceRequests = [
    { ID: 'recent-request', createdAt: hoursAgo(24) },
    {
      ID: 'old-request',
      createdAt: new Date(now - 31 * 24 * 60 * 60 * 1000).toISOString(),
    },
  ]
  const overview = createAdminOperationsOverview({
    generatedAt: new Date(now),
    requests: sourceRequests,
  })

  assert.equal(overview.retentionDays, 30)
  assert.deepEqual(overview.records.map(record => record.request.ID), ['recent-request'])
  assert.equal(sourceRequests.length, 2)
})
