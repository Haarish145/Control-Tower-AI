import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assignedApproverForRequest,
  isAssignedApprover,
} from '../srv/lib/approval-assignment.js'

test('uses the Approval Manager role queue by default in every environment', () => {
  assert.equal(assignedApproverForRequest({ nodeEnv: 'production' }), 'ROLE:ApprovalManager')
  assert.equal(assignedApproverForRequest({ nodeEnv: 'development' }), 'ROLE:ApprovalManager')
  assert.equal(
    assignedApproverForRequest({
      configured: 'approver@example.com',
      nodeEnv: 'production',
    }),
    'approver@example.com'
  )
})

test('only an assigned user or an approval manager can decide a matching approval', () => {
  const namedApproval = { assignedApprover: 'manager-1' }
  assert.equal(isAssignedApprover(namedApproval, { id: 'manager-1' }), true)
  assert.equal(
    isAssignedApprover(namedApproval, {
      id: 'manager-2',
      is: () => true,
    }),
    false
  )

  const roleApproval = { assignedApprover: 'ROLE:ApprovalManager' }
  assert.equal(
    isAssignedApprover(roleApproval, {
      id: 'AM',
      is: role => role === 'ApprovalManager',
    }),
    true
  )
  assert.equal(
    isAssignedApprover(roleApproval, {
      id: 'another-user',
      is: () => false,
    }),
    false
  )
})
