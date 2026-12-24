const APPROVAL_MANAGER_ROLE_ASSIGNMENT = 'ROLE:ApprovalManager'

export function assignedApproverForRequest({
  configured = process.env.CONTROLTOWER_APPROVER_ASSIGNMENT,
} = {}) {
  if (configured) return configured
  return APPROVAL_MANAGER_ROLE_ASSIGNMENT
}

export function isAssignedApprover(approval, user) {
  if (approval.assignedApprover === APPROVAL_MANAGER_ROLE_ASSIGNMENT) {
    return typeof user?.is === 'function' && user.is('ApprovalManager')
  }

  return approval.assignedApprover === user?.id
}
