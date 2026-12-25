import { testCredential } from './helpers/test-auth.mjs'

const base = process.env.CONTROLTOWER_API_URL
if (!base) throw new Error('Set CONTROLTOWER_API_URL to an isolated CAP test service.')

function credential(username) {
  return testCredential(username)
}

async function call(username, path, method = 'GET', body) {
  const response = await fetch(base + path, {
    method,
    headers: {
      Authorization: credential(username),
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  const text = await response.text()
  let payload
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    payload = text
  }

  if (!response.ok) {
    throw new Error(`${method} ${path}: HTTP ${response.status}: ${text}`)
  }
  return payload
}

async function expectForbidden(username, path, body, method = 'POST') {
  const response = await fetch(base + path, {
    method,
    headers: {
      Authorization: credential(username),
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  if (response.status !== 403) {
    const text = await response.text()
    throw new Error(`${path}: expected HTTP 403, received ${response.status}: ${text}`)
  }

  return response.status
}

async function main() {
  const agentCatalog = await call(
    'REQUESTER_TEST_USER',
    '/Agents?$select=ID,agentName,status,owner&$orderby=agentName',
  )
  if (
    !Array.isArray(agentCatalog.value) ||
    agentCatalog.value.some(agent =>
      Object.keys(agent).some(field => !['ID', 'agentName'].includes(field))
    )
  ) {
    throw new Error('Requester agent catalog response must contain a value array')
  }
  const unauthorizedAgentCatalogHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/Agents?$select=ID,agentName,status',
    undefined,
    'GET',
  )
  const requesterAgentMutationHTTP = await expectForbidden(
    'REQUESTER_TEST_USER',
    '/Agents',
    { agentName: 'Requester Must Not Register Agents' },
  )

  const administratorRequestCreateHTTP = await expectForbidden(
    'ADMINISTRATOR_TEST_USER',
    '/Requests',
    {
      agent_ID: '2da7e5e0-60ca-485d-8b34-cf5c9829c607',
      actionType: 'PURCHASE',
      payload: JSON.stringify({ purpose: 'Administrator must not submit requests' }),
      amount: '100.00',
      currency: 'INR',
    },
  )

  const unauthorizedRequestCreateHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/Requests',
    {
      requestedBy: 'UNPRIVILEGED_TEST_USER',
      agent_ID: '2da7e5e0-60ca-485d-8b34-cf5c9829c607',
      actionType: 'PURCHASE',
      payload: JSON.stringify({ purpose: 'Unauthorized request creation check' }),
      amount: '100.00',
      currency: 'INR',
    },
  )
  const unauthorizedRequestReadHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/Requests?$top=1',
    undefined,
    'GET',
  )
  const unauthorizedApprovalReadHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/ApprovalRequests?$top=1',
    undefined,
    'GET',
  )

  const personalDashboardPayload = await call(
    'UNPRIVILEGED_TEST_USER',
    '/getSecurityDashboard()',
  )
  const personalDashboard = JSON.parse(personalDashboardPayload.value)
  if (
    personalDashboard.dataMode !== 'PERSONAL' ||
    personalDashboard.currentUser.id !== 'UNPRIVILEGED_TEST_USER' ||
    personalDashboard.keys.keys.length !== 0 ||
    personalDashboard.checkpoints.history.length !== 0 ||
    personalDashboard.usbDevice.devices.length !== 0 ||
    personalDashboard.sourceAvailability.keyRegistry
  ) {
    throw new Error('Unprivileged dashboard exposed system-wide data')
  }

  const administratorDashboardPayload = await call(
    'ADMINISTRATOR_TEST_USER',
    '/getSecurityDashboard()',
  )
  const administratorDashboard = JSON.parse(administratorDashboardPayload.value)
  if (!administratorDashboard.currentUser.roles.includes('Administrator')) {
    throw new Error('Administrator dashboard did not include administrator access')
  }
  const unauthorizedAdminOperationsHTTP = await expectForbidden(
    'REQUESTER_TEST_USER',
    '/getAdminOperationsOverview',
    {},
  )

  const unauthorizedAuthorizationHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/authorizeExecution',
    { approvalID: '00000000-0000-4000-8000-000000000001' },
  )
  const unauthorizedExecutionQueueHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/getExecutionIssuerQueue',
    {},
  )
  const unauthorizedExecutionHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/executeAtSAP',
    { requestID: 'not-a-request', receipt: 'not-a-receipt' },
  )

  const requesterAgents = await call(
    'REQUESTER_TEST_USER',
    '/Agents?$select=ID,agentName',
  )
  if (!Array.isArray(requesterAgents.value) || !requesterAgents.value.length) {
    throw new Error('Requester could not read the limited active-agent catalog')
  }
  const requesterIssuerAtCreateHTTP = await expectForbidden(
    'REQUESTER_TEST_USER',
    '/Requests',
    {
      assignedExecutionIssuer: 'EXECUTION_ISSUER_TEST_USER',
      agent_ID: '2da7e5e0-60ca-485d-8b34-cf5c9829c607',
      actionType: 'PURCHASE',
      payload: JSON.stringify({ purpose: 'Requester cannot assign an issuer' }),
      amount: '100.00',
      currency: 'INR',
    },
  )
  const requesterIDInjectionHTTP = await expectForbidden(
    'REQUESTER_TEST_USER',
    '/Requests',
    {
      ID: '00000000-0000-4000-8000-000000000001',
      agent_ID: '2da7e5e0-60ca-485d-8b34-cf5c9829c607',
      actionType: 'PURCHASE',
      payload: JSON.stringify({ purpose: 'Requester cannot choose request identity' }),
      amount: '100.00',
      currency: 'INR',
    },
  )

  const createdRequest = await call('REQUESTER_TEST_USER', '/Requests', 'POST', {
    agent_ID: '2da7e5e0-60ca-485d-8b34-cf5c9829c607',
    actionType: 'PURCHASE',
    payload: JSON.stringify({
      purpose: 'FULL_E2E_ACCEPTANCE',
      acceptance: true,
    }),
    amount: '60000.00',
    currency: 'INR',
  })

  const requestID = createdRequest.ID
  if (!requestID) throw new Error('Request creation did not return an ID')
  const requesterRequests = await call('REQUESTER_TEST_USER', '/Requests?$top=50')
  if (
    !requesterRequests.value.some(item => item.ID === requestID) ||
    requesterRequests.value.some(item => item.requestedBy !== 'REQUESTER_TEST_USER')
  ) {
    throw new Error('Requester request list did not stay scoped to the authenticated user')
  }
  const requesterAssignmentMutationHTTP = await expectForbidden(
    'REQUESTER_TEST_USER',
    `/Requests(${requestID})`,
    { assignedExecutionIssuer: 'EXECUTION_ISSUER_TEST_USER' },
    'PATCH',
  )
  const requesterAssignmentActionHTTP = await expectForbidden(
    'REQUESTER_TEST_USER',
    '/assignExecutionIssuer',
    { requestID, issuerID: 'EXECUTION_ISSUER_TEST_USER' },
  )
  const administratorRequests = await call('ADMINISTRATOR_TEST_USER', '/Requests?$top=1&$orderby=createdAt desc')
  if (!administratorRequests.value.some(item => item.ID === requestID)) {
    throw new Error('Administrator could not view the requester-submitted request')
  }
  const assignmentMutationHTTP = await expectForbidden(
    'ADMINISTRATOR_TEST_USER',
    `/Requests(${requestID})`,
    { assignedExecutionIssuer: 'OTHER_EXECUTION_ISSUER' },
    'PATCH',
  )

  const [policy, risk] = await Promise.all([
    call('REQUESTER_TEST_USER', '/evaluateRequest', 'POST', { requestID }),
    call('REQUESTER_TEST_USER', '/evaluateRisk', 'POST', { requestID }),
  ])
  const control = await call('REQUESTER_TEST_USER', '/evaluateControl', 'POST', { requestID })
  await call('ADMINISTRATOR_TEST_USER', '/assignExecutionIssuer', 'POST', {
    requestID,
    issuerID: 'EXECUTION_ISSUER_TEST_USER',
  })

  const issuerQueueBeforeManagerApprovalResponse = await call(
    'EXECUTION_ISSUER_TEST_USER',
    '/getExecutionIssuerQueue',
    'POST',
    {},
  )
  const issuerQueueBeforeManagerApproval = JSON.parse(
    issuerQueueBeforeManagerApprovalResponse.value,
  )
  const waitingForManagerApproval = issuerQueueBeforeManagerApproval.find(
    item => item.requestID === requestID,
  )
  if (
    !waitingForManagerApproval ||
    waitingForManagerApproval.workflowStatus !== 'WAITING_FOR_APPROVAL' ||
    waitingForManagerApproval.canAuthorize !== false
  ) {
    throw new Error('Assigned issuer was not shown that the request is waiting for manager approval')
  }

  const approvals = await call('PROCUREMENT_MANAGER_01', '/ApprovalRequests?$top=20&$orderby=requestedAt desc')
  if (approvals.value.some(item =>
    item.assignedApprover !== 'PROCUREMENT_MANAGER_01' &&
    item.assignedApprover !== 'ROLE:ApprovalManager'
  )) {
    throw new Error('Approval manager received an unassigned approval')
  }
  const approval = approvals.value.find(item =>
    item.request_ID === requestID &&
    item.status === 'PENDING'
  )
  if (!approval) throw new Error('Combined control did not create a pending approval')
  const administratorApprovalHTTP = await expectForbidden(
    'ADMINISTRATOR_TEST_USER',
    '/approveApproval',
    {
      approvalID: approval.ID,
      approverID: 'ADMINISTRATOR_TEST_USER',
      comments: 'Administrator must not approve requests',
    },
  )
  if (control.approvalID !== approval.ID) {
    throw new Error('Combined control did not return the created approval ID')
  }
  if (control.assignedApprover !== approval.assignedApprover) {
    throw new Error('Combined control did not return the assigned approval manager')
  }
  const approvalReview = await call(
    'PROCUREMENT_MANAGER_01',
    '/getApprovalReview',
    'POST',
    { approvalID: approval.ID },
  )
  if (
    approvalReview.requestID !== requestID ||
    approvalReview.approvalStatus !== 'PENDING' ||
    approvalReview.actionType !== 'PURCHASE' ||
    Number(approvalReview.amount) !== 60000 ||
    approvalReview.currency !== 'INR' ||
    approvalReview.purpose !== 'FULL_E2E_ACCEPTANCE' ||
    approvalReview.assignedExecutionIssuer !== 'EXECUTION_ISSUER_TEST_USER'
  ) {
    throw new Error('Approval review did not return the assigned request details')
  }
  const managerRequestReadHTTP = await expectForbidden(
    'PROCUREMENT_MANAGER_01',
    '/Requests?$top=1',
    undefined,
    'GET',
  )

  const unauthorizedApprovalHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/approveApproval',
    {
      approvalID: approval.ID,
      approverID: 'UNPRIVILEGED_TEST_USER',
      comments: 'Automated unauthorized approval check',
    },
  )
  const unauthorizedApprovalReviewHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/getApprovalReview',
    { approvalID: approval.ID },
  )

  const approved = await call('PROCUREMENT_MANAGER_01', '/approveApproval', 'POST', {
    approvalID: approval.ID,
    approverID: 'PROCUREMENT_MANAGER_01',
    comments: 'Automated end-to-end acceptance approval',
  })

  const issuerQueueBeforeAuthorizationResponse = await call(
    'EXECUTION_ISSUER_TEST_USER',
    '/getExecutionIssuerQueue',
    'POST',
    {},
  )
  const issuerQueueBeforeAuthorization = JSON.parse(
    issuerQueueBeforeAuthorizationResponse.value,
  )
  const queuedExecution = issuerQueueBeforeAuthorization.find(
    item => item.requestID === requestID,
  )
  if (
    !queuedExecution ||
    queuedExecution.approvalID !== approval.ID ||
    queuedExecution.canAuthorize !== true ||
    queuedExecution.purpose !== 'FULL_E2E_ACCEPTANCE'
  ) {
    throw new Error('Assigned execution issuer did not receive the approved request in their queue')
  }

  const authorized = await call('EXECUTION_ISSUER_TEST_USER', '/authorizeExecution', 'POST', {
    approvalID: approval.ID,
  })
  const receipt = authorized.receipt
  if (!receipt) throw new Error('Execution authorization did not return a receipt')
  const issuerQueueAfterAuthorizationResponse = await call(
    'EXECUTION_ISSUER_TEST_USER',
    '/getExecutionIssuerQueue',
    'POST',
    {},
  )
  const issuerQueueAfterAuthorization = JSON.parse(
    issuerQueueAfterAuthorizationResponse.value,
  )
  if (issuerQueueAfterAuthorization.some(item => item.requestID === requestID)) {
    throw new Error('Authorized request remained in the awaiting-authorization queue')
  }
  const issuerAuthorizations = await call(
    'EXECUTION_ISSUER_TEST_USER',
    '/ExecutionAuthorizations?$top=50',
  )
  if (
    issuerAuthorizations.value.some(item => item.createdBy !== 'EXECUTION_ISSUER_TEST_USER') ||
    !issuerAuthorizations.value.some(item =>
      item.ID === authorized.authorizationID &&
      item.createdBy === 'EXECUTION_ISSUER_TEST_USER'
    )
  ) {
    throw new Error('Execution issuer did not receive only their assigned authorization')
  }
  const unauthorizedAuthorizationReadHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/ExecutionAuthorizations?$top=1',
    undefined,
    'GET',
  )

  const unauthorizedReceiptConsumptionHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/consumeAuthorizationReceipt',
    { receipt },
  )
  const administratorReceiptConsumptionHTTP = await expectForbidden(
    'ADMINISTRATOR_TEST_USER',
    '/consumeAuthorizationReceipt',
    { receipt },
  )
  const unauthorizedReceiptInboxHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/getReceiptConsumerQueue',
    {},
  )
  const sapExecution = await call('EXECUTION_ISSUER_TEST_USER', '/executeAtSAP', 'POST', {
    requestID,
    receipt,
  })
  if (sapExecution.accepted !== true || sapExecution.status !== 'SIMULATED') {
    throw new Error('SAP simulator did not accept the authorized request')
  }
  const simulatorAuditDashboardResponse = await call(
    'ADMINISTRATOR_TEST_USER',
    '/getSecurityDashboard()',
  )
  const simulatorAuditDashboard = JSON.parse(simulatorAuditDashboardResponse.value)
  if (!simulatorAuditDashboard.checkpoints.history.some(checkpoint =>
    checkpoint.checkpointID === sapExecution.auditCheckpointID &&
    checkpoint.chainStatus === 'VALID' &&
    checkpoint.events.some(event =>
      event.eventType === 'SIMULATOR_EXECUTED' &&
      event.requestID === requestID
    )
  )) {
    throw new Error('Simulator execution did not create a valid signed audit checkpoint')
  }
  const receiptInboxResponse = await call(
    'RECEIPT_CONSUMER_TEST_USER',
    '/getReceiptConsumerQueue',
    'POST',
    {},
  )
  const receiptInbox = JSON.parse(receiptInboxResponse.value)
  if (!receiptInbox.some(item =>
    item.requestID === requestID &&
    item.canConsume === true &&
    item.receipt === receipt
  )) {
    throw new Error('Successful simulator receipt did not appear in the Receipt Consumer inbox')
  }
  const unauthorizedReceiptInboxReadHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/AuthorizationReceiptInbox?$top=1',
    undefined,
    'GET',
  )
  const sapReplay = await call('EXECUTION_ISSUER_TEST_USER', '/executeAtSAP', 'POST', {
    requestID,
    receipt,
  })

  const consumed = await call('RECEIPT_CONSUMER_TEST_USER', '/consumeAuthorizationReceipt', 'POST', { receipt })
  const inboxAfterConsumptionResponse = await call(
    'RECEIPT_CONSUMER_TEST_USER',
    '/getReceiptConsumerQueue',
    'POST',
    {},
  )
  const inboxAfterConsumption = JSON.parse(inboxAfterConsumptionResponse.value)
  if (inboxAfterConsumption.some(item => item.requestID === requestID && item.canConsume)) {
    throw new Error('Consumed receipt remained selectable in the pending inbox')
  }
  const receiptRecords = await call(
    'RECEIPT_CONSUMER_TEST_USER',
    '/ReceiptConsumptions?$top=50',
  )
  if (
    receiptRecords.value.some(item => item.createdBy !== 'RECEIPT_CONSUMER_TEST_USER') ||
    !receiptRecords.value.some(item =>
      item.jti === consumed.jti &&
      item.createdBy === 'RECEIPT_CONSUMER_TEST_USER'
    )
  ) {
    throw new Error('Receipt consumer did not receive only their own receipt record')
  }
  const consumptionAuditDashboardResponse = await call(
    'ADMINISTRATOR_TEST_USER',
    '/getSecurityDashboard()',
  )
  const consumptionAuditDashboard = JSON.parse(consumptionAuditDashboardResponse.value)
  if (!consumptionAuditDashboard.checkpoints.history.some(checkpoint =>
    checkpoint.checkpointID === consumed.auditCheckpointID &&
    checkpoint.chainStatus === 'VALID' &&
    checkpoint.events.some(event =>
      event.eventType === 'RECEIPT_CONSUMED' &&
      event.requestID === requestID
    )
  )) {
    throw new Error('Receipt consumption did not create a valid signed audit checkpoint')
  }
  const adminOperationsResponse = await call(
    'ADMINISTRATOR_TEST_USER',
    '/getAdminOperationsOverview',
    'POST',
    {},
  )
  const adminOperations = JSON.parse(adminOperationsResponse.value)
  const adminRequestRecord = adminOperations.records.find(
    record => record.request.ID === requestID
  )
  if (
    !adminRequestRecord ||
    !adminRequestRecord.approvals.some(item => item.decidedBy === 'PROCUREMENT_MANAGER_01') ||
    !adminRequestRecord.receiptConsumptions.some(item =>
      item.consumedBy === 'RECEIPT_CONSUMER_TEST_USER'
    )
  ) {
    throw new Error('Administrator operations overview did not show role-by-role workflow results')
  }
  const serializedAdminRequestRecord = JSON.stringify(adminRequestRecord)
  if (
    serializedAdminRequestRecord.includes(receipt) ||
    serializedAdminRequestRecord.includes(consumed.jti)
  ) {
    throw new Error('Administrator operations overview exposed a signed receipt or receipt JTI')
  }
  const receiptConsumerSummaryAccessHTTP = await expectForbidden(
    'RECEIPT_CONSUMER_TEST_USER',
    '/getAdminOperationsOverview',
    {},
  )
  const unauthorizedReceiptReadHTTP = await expectForbidden(
    'UNPRIVILEGED_TEST_USER',
    '/ReceiptConsumptions?$top=1',
    undefined,
    'GET',
  )
  let replay
  try {
    const replayPayload = await call('RECEIPT_CONSUMER_TEST_USER', '/consumeAuthorizationReceipt', 'POST', { receipt })
    replay = {
      rejected: replayPayload.consumed === false && replayPayload.status === 'REPLAY_DETECTED',
      status: replayPayload.status,
    }
  } catch (error) {
    replay = { rejected: true, error: error.message }
  }

  const allowedRequest = await call('REQUESTER_TEST_USER', '/Requests', 'POST', {
    agent_ID: '2da7e5e0-60ca-485d-8b34-cf5c9829c607',
    actionType: 'PURCHASE',
    payload: JSON.stringify({ purpose: 'DIRECT_ISSUER_ALLOW_50000' }),
    amount: '50000.00',
    currency: 'INR',
  })
  const allowedPolicy = await call(
    'REQUESTER_TEST_USER',
    '/evaluateRequest',
    'POST',
    { requestID: allowedRequest.ID },
  )
  const allowedRisk = await call(
    'REQUESTER_TEST_USER',
    '/evaluateRisk',
    'POST',
    { requestID: allowedRequest.ID },
  )
  const allowedControl = await call(
    'REQUESTER_TEST_USER',
    '/evaluateControl',
    'POST',
    { requestID: allowedRequest.ID },
  )
  await call('ADMINISTRATOR_TEST_USER', '/assignExecutionIssuer', 'POST', {
    requestID: allowedRequest.ID,
    issuerID: 'EXECUTION_ISSUER_TEST_USER',
  })
  if (
    allowedPolicy.decision !== 'ALLOW' ||
    allowedControl.decision !== 'ALLOW' ||
    allowedControl.approvalID
  ) {
    throw new Error('INR 50,000 should be allowed without creating a manager approval')
  }
  const approvalsAfterAllowedRequest = await call(
    'ADMINISTRATOR_TEST_USER',
    '/ApprovalRequests?$top=500',
  )
  if (approvalsAfterAllowedRequest.value.some(
    item => item.request_ID === allowedRequest.ID
  )) {
    throw new Error('INR 50,000 unexpectedly created a manager approval')
  }
  const issuerQueueForAllowedRequestResponse = await call(
    'EXECUTION_ISSUER_TEST_USER',
    '/getExecutionIssuerQueue',
    'POST',
    {},
  )
  const issuerQueueForAllowedRequest = JSON.parse(
    issuerQueueForAllowedRequestResponse.value,
  )
  const allowedQueueItem = issuerQueueForAllowedRequest.find(
    item => item.requestID === allowedRequest.ID,
  )
  if (
    !allowedQueueItem ||
    allowedQueueItem.approvalID !== null ||
    allowedQueueItem.authorizationType !== 'AUTOMATIC' ||
    allowedQueueItem.canAuthorize !== true
  ) {
    throw new Error('Allowed INR 50,000 request did not reach its assigned issuer without an approval')
  }
  const automaticAuthorization = await call(
    'EXECUTION_ISSUER_TEST_USER',
    '/authorizeRequestExecution',
    'POST',
    { requestID: allowedRequest.ID },
  )
  if (!automaticAuthorization.allowed || !automaticAuthorization.receipt) {
    throw new Error('Execution issuer could not authorize the policy-allowed INR 50,000 request')
  }
  const issuerQueueAfterAutomaticAuthorizationResponse = await call(
    'EXECUTION_ISSUER_TEST_USER',
    '/getExecutionIssuerQueue',
    'POST',
    {},
  )
  const issuerQueueAfterAutomaticAuthorization = JSON.parse(
    issuerQueueAfterAutomaticAuthorizationResponse.value,
  )
  if (issuerQueueAfterAutomaticAuthorization.some(
    item => item.requestID === allowedRequest.ID
  )) {
    throw new Error('Automatically authorized request remained in the pending issuer queue')
  }
  const allowedSimulation = await call(
    'EXECUTION_ISSUER_TEST_USER',
    '/executeAtSAP',
    'POST',
    { requestID: allowedRequest.ID, receipt: automaticAuthorization.receipt },
  )

  console.log(JSON.stringify({
    administratorAgentCatalogHTTP: 200,
    agentCatalogCount: agentCatalog.value.length,
    unauthorizedAgentCatalogHTTP,
    requesterAgentMutationHTTP,
    administratorRequestCreateHTTP,
    requesterIssuerAtCreateHTTP,
    requesterIDInjectionHTTP,
    requesterAssignmentMutationHTTP,
    requesterAssignmentActionHTTP,
    administratorApprovalHTTP,
    assignmentMutationHTTP,
    requestID,
    unauthorizedRequestCreateHTTP,
    unauthorizedRequestReadHTTP,
    unauthorizedApprovalReadHTTP,
    unauthorizedAuthorizationHTTP,
    unauthorizedExecutionQueueHTTP,
    unauthorizedExecutionHTTP,
    managerRequestReadHTTP,
    unauthorizedApprovalHTTP,
    unauthorizedAuthorizationReadHTTP,
    unauthorizedReceiptConsumptionHTTP,
    administratorReceiptConsumptionHTTP,
    unauthorizedReceiptInboxHTTP,
    unauthorizedReceiptInboxReadHTTP,
    unauthorizedReceiptReadHTTP,
    policy,
    risk,
    control,
    approvalID: approval.ID,
    approvalReview,
    approvedStatus: approved.status,
    authorizedStatus: authorized.status,
    sapExecution: sapExecution.status,
    sapReplay: sapReplay.status,
    consumedStatus: consumed.status,
    replay,
    allowedRequestID: allowedRequest.ID,
    allowedPolicyDecision: allowedPolicy.decision,
    allowedRiskLevel: allowedRisk.riskLevel,
    allowedControlDecision: allowedControl.decision,
    automaticAuthorizationStatus: automaticAuthorization.status,
    allowedSimulationStatus: allowedSimulation.status,
  }, null, 2))

  if (policy.decision !== 'APPROVAL_REQUIRED') process.exitCode = 1
  if (control.decision !== 'APPROVAL_REQUIRED') process.exitCode = 1
  if (unauthorizedApprovalReviewHTTP !== 403) process.exitCode = 1
  if (unauthorizedReceiptInboxHTTP !== 403) process.exitCode = 1
  if (unauthorizedReceiptInboxReadHTTP !== 403) process.exitCode = 1
  if (approved.status !== 'APPROVED') process.exitCode = 1
  if (authorized.status !== 'AUTHORIZED') process.exitCode = 1
  if (!sapExecution.accepted || sapExecution.status !== 'SIMULATED') process.exitCode = 1
  if (sapReplay.accepted || sapReplay.status !== 'REPLAY_DETECTED') process.exitCode = 1
  if (consumed.status !== 'CONSUMED') process.exitCode = 1
  if (!replay.rejected) process.exitCode = 1
  if (!allowedSimulation.accepted || allowedSimulation.status !== 'SIMULATED') {
    process.exitCode = 1
  }

  const differentlyAssignedRequest = await call('REQUESTER_TEST_USER', '/Requests', 'POST', {
    agent_ID: '2da7e5e0-60ca-485d-8b34-cf5c9829c607',
    actionType: 'PURCHASE',
    payload: JSON.stringify({ purpose: 'Issuer assignment enforcement test' }),
    amount: '60000.00',
    currency: 'INR',
  })
  await call('REQUESTER_TEST_USER', '/evaluateRequest', 'POST', { requestID: differentlyAssignedRequest.ID })
  await call('REQUESTER_TEST_USER', '/evaluateRisk', 'POST', { requestID: differentlyAssignedRequest.ID })
  await call('REQUESTER_TEST_USER', '/evaluateControl', 'POST', { requestID: differentlyAssignedRequest.ID })
  await call('ADMINISTRATOR_TEST_USER', '/assignExecutionIssuer', 'POST', {
    requestID: differentlyAssignedRequest.ID,
    issuerID: 'OTHER_EXECUTION_ISSUER',
  })
  const assignmentTestApprovals = await call(
    'PROCUREMENT_MANAGER_01',
    '/ApprovalRequests?$top=20&$orderby=requestedAt desc',
  )
  const differentlyAssignedApproval = assignmentTestApprovals.value.find(item =>
    item.request_ID === differentlyAssignedRequest.ID &&
    item.status === 'PENDING'
  )
  if (!differentlyAssignedApproval) {
    throw new Error('Issuer-assignment test did not create its approval')
  }
  await call('PROCUREMENT_MANAGER_01', '/approveApproval', 'POST', {
    approvalID: differentlyAssignedApproval.ID,
    approverID: 'PROCUREMENT_MANAGER_01',
    comments: 'Automated execution-issuer assignment test',
  })
  const differentlyAssignedIssuerQueueResponse = await call(
    'EXECUTION_ISSUER_TEST_USER',
    '/getExecutionIssuerQueue',
    'POST',
    {},
  )
  const differentlyAssignedIssuerQueue = JSON.parse(
    differentlyAssignedIssuerQueueResponse.value,
  )
  if (differentlyAssignedIssuerQueue.some(item =>
    item.requestID === differentlyAssignedRequest.ID
  )) {
    throw new Error('Execution issuer queue exposed a request assigned to another issuer')
  }
  const misassignedApprovalAuthorizationHTTP = await expectForbidden(
    'EXECUTION_ISSUER_TEST_USER',
    '/authorizeExecution',
    { approvalID: differentlyAssignedApproval.ID },
  )
  const misassignedAutomaticAuthorizationHTTP = await expectForbidden(
    'EXECUTION_ISSUER_TEST_USER',
    '/authorizeRequestExecution',
    { requestID: differentlyAssignedRequest.ID },
  )
  const administratorExecutionHTTP = await expectForbidden(
    'ADMINISTRATOR_TEST_USER',
    '/authorizeExecution',
    { approvalID: differentlyAssignedApproval.ID },
  )
  const misassignedSAPExecutionHTTP = await expectForbidden(
    'EXECUTION_ISSUER_TEST_USER',
    '/executeAtSAP',
    {
      requestID: differentlyAssignedRequest.ID,
      receipt: 'not-a-receipt',
    },
  )
  if (
    unauthorizedAgentCatalogHTTP !== 403 ||
    requesterAgentMutationHTTP !== 403 ||
    unauthorizedAdminOperationsHTTP !== 403 ||
    receiptConsumerSummaryAccessHTTP !== 403 ||
    administratorRequestCreateHTTP !== 403 ||
    requesterIssuerAtCreateHTTP !== 403 ||
    requesterIDInjectionHTTP !== 403 ||
    requesterAssignmentMutationHTTP !== 403 ||
    requesterAssignmentActionHTTP !== 403 ||
    administratorApprovalHTTP !== 403 ||
    administratorReceiptConsumptionHTTP !== 403 ||
    misassignedApprovalAuthorizationHTTP !== 403 ||
    misassignedAutomaticAuthorizationHTTP !== 403 ||
    administratorExecutionHTTP !== 403 ||
    misassignedSAPExecutionHTTP !== 403
  ) {
    process.exitCode = 1
  }

  console.log(JSON.stringify({
    unauthorizedAgentCatalogHTTP,
    requesterAgentMutationHTTP,
    administratorRequestCreateHTTP,
    requesterIssuerAtCreateHTTP,
    requesterIDInjectionHTTP,
    requesterAssignmentMutationHTTP,
    requesterAssignmentActionHTTP,
    misassignedApprovalAuthorizationHTTP,
    misassignedAutomaticAuthorizationHTTP,
    administratorExecutionHTTP,
    misassignedSAPExecutionHTTP,
  }, null, 2))
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
