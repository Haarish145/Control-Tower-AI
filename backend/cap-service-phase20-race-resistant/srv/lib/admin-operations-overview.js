const RETENTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000

function time(value) {
  const parsed = value ? new Date(value).getTime() : Number.NaN
  return Number.isFinite(parsed) ? parsed : 0
}

function inWindow(value, windowStart) {
  const valueTime = time(value)
  return valueTime > 0 && valueTime >= windowStart
}

function groupByRequest(entries, requestField = 'request_ID') {
  const grouped = new Map()
  for (const entry of entries) {
    const requestID = entry[requestField]
    if (!requestID) continue
    const current = grouped.get(requestID) ?? []
    current.push(entry)
    grouped.set(requestID, current)
  }
  return grouped
}

function latestActivityAt(record) {
  return [
    record.request.createdAt,
    record.request.executionIssuerAssignedAt,
    record.request.evaluatedAt,
    record.request.controlledAt,
    ...record.policyEvaluations.map(item => item.evaluatedAt),
    ...record.riskAssessments.map(item => item.assessedAt),
    ...record.approvals.flatMap(item => [item.requestedAt, item.decidedAt]),
    ...record.authorizations.map(item => item.authorizedAt),
    ...record.executionEvents.map(item => item.occurredAt),
    ...record.receiptInbox.map(item => item.receivedAt),
    ...record.receiptConsumptions.map(item => item.consumedAt),
  ].reduce((latest, value) => Math.max(latest, time(value)), 0)
}

export function createAdminOperationsOverview({
  requests = [],
  policies = [],
  policyEvaluations = [],
  riskAssessments = [],
  approvals = [],
  authorizations = [],
  executionEvents = [],
  receiptInbox = [],
  receiptConsumptions = [],
  reminders = [],
  generatedAt = new Date(),
}) {
  const generatedAtDate = new Date(generatedAt)
  const windowStart = generatedAtDate.getTime() - RETENTION_WINDOW_MS
  const recentRequestIDs = new Set()

  for (const request of requests) {
    if (
      inWindow(request.createdAt, windowStart) ||
      inWindow(request.executionIssuerAssignedAt, windowStart) ||
      inWindow(request.evaluatedAt, windowStart) ||
      inWindow(request.controlledAt, windowStart)
    ) {
      recentRequestIDs.add(request.ID)
    }
  }

  const recentCollections = [
    [policyEvaluations, 'evaluatedAt'],
    [riskAssessments, 'assessedAt'],
    [approvals, 'decidedAt'],
    [approvals, 'requestedAt'],
    [authorizations, 'authorizedAt'],
    [executionEvents, 'occurredAt'],
    [receiptInbox, 'receivedAt'],
    [receiptConsumptions, 'consumedAt'],
  ]
  for (const [entries, dateField] of recentCollections) {
    for (const entry of entries) {
      if (inWindow(entry[dateField], windowStart)) {
        recentRequestIDs.add(entry.request_ID ?? entry.requestID)
      }
    }
  }

  const policyByID = new Map(policies.map(policy => [policy.ID, policy]))
  const policyEvaluationsByRequest = groupByRequest(policyEvaluations)
  const riskAssessmentsByRequest = groupByRequest(riskAssessments)
  const approvalsByRequest = groupByRequest(approvals)
  const authorizationsByRequest = groupByRequest(authorizations)
  const executionEventsByRequest = groupByRequest(executionEvents, 'requestID')
  const receiptInboxByRequest = groupByRequest(receiptInbox)
  const receiptConsumptionsByRequest = groupByRequest(receiptConsumptions)
  const records = requests
    .filter(request => recentRequestIDs.has(request.ID))
    .map(request => {
      const requestPolicyEvaluations = (policyEvaluationsByRequest.get(request.ID) ?? [])
        .map(evaluation => ({
          ID: evaluation.ID,
          policyID: evaluation.policy_ID,
          policyVersion: evaluation.policyVersion,
          decision: evaluation.decision,
          reason: evaluation.reason,
          evaluatedAt: evaluation.evaluatedAt,
          transactionHash: evaluation.transactionHash,
          policySnapshot: evaluation.policySnapshot || '',
          currentPolicy: policyByID.has(evaluation.policy_ID)
            ? {
              agentID: policyByID.get(evaluation.policy_ID).agent_ID ?? null,
                actionType: policyByID.get(evaluation.policy_ID).actionType,
                policyVersion: policyByID.get(evaluation.policy_ID).policyVersion,
                status: policyByID.get(evaluation.policy_ID).status,
                effectiveFrom: policyByID.get(evaluation.policy_ID).effectiveFrom,
                effectiveTo: policyByID.get(evaluation.policy_ID).effectiveTo,
                currency: policyByID.get(evaluation.policy_ID).currency,
                minimumAmount: policyByID.get(evaluation.policy_ID).minimumAmount,
                maximumAmount: policyByID.get(evaluation.policy_ID).maximumAmount,
                approvalAboveAmount: policyByID.get(evaluation.policy_ID).approvalAboveAmount,
                allowFrom: policyByID.get(evaluation.policy_ID).allowFrom,
                allowTo: policyByID.get(evaluation.policy_ID).allowTo,
                approvalFrom: policyByID.get(evaluation.policy_ID).approvalFrom,
                approvalTo: policyByID.get(evaluation.policy_ID).approvalTo,
                denyFrom: policyByID.get(evaluation.policy_ID).denyFrom,
                denyTo: policyByID.get(evaluation.policy_ID).denyTo,
                blocked: policyByID.get(evaluation.policy_ID).blocked,
                reason: policyByID.get(evaluation.policy_ID).reason,
              }
            : null,
        }))
      const record = {
        request: {
          ID: request.ID,
          requestedBy: request.requestedBy,
          assignedExecutionIssuer: request.assignedExecutionIssuer,
          executionIssuerAssignedAt: request.executionIssuerAssignedAt,
          actionType: request.actionType,
          payload: request.payload,
          amount: request.amount,
          currency: request.currency,
          status: request.status,
          evaluationDecision: request.evaluationDecision,
          evaluationReason: request.evaluationReason,
          evaluatedAt: request.evaluatedAt,
          controlDecision: request.controlDecision,
          controlReason: request.controlReason,
          controlledAt: request.controlledAt,
          createdAt: request.createdAt,
        },
        policyEvaluations: requestPolicyEvaluations,
        riskAssessments: (riskAssessmentsByRequest.get(request.ID) ?? []).map(item => ({
          riskScore: item.riskScore,
          riskLevel: item.riskLevel,
          riskFactors: item.riskFactors,
          assessedAt: item.assessedAt,
          transactionHash: item.transactionHash,
          riskContextHash: item.riskContextHash,
        })),
        approvals: (approvalsByRequest.get(request.ID) ?? []).map(item => ({
          ID: item.ID,
          assignedApprover: item.assignedApprover,
          decidedBy: item.decidedBy || '',
          status: item.status,
          decision: item.decision,
          comments: item.comments || '',
          requestedAt: item.requestedAt,
          decidedAt: item.decidedAt,
        })),
        authorizations: (authorizationsByRequest.get(request.ID) ?? []).map(item => ({
          ID: item.ID,
          authorizationType: item.authorizationType,
          status: item.status,
          authorizedAt: item.authorizedAt,
          authorizationReason: item.authorizationReason,
          issuer: item.createdBy || '',
        })),
        executionEvents: (executionEventsByRequest.get(request.ID) ?? [])
          .map(item => ({
            eventType: item.eventType,
            status: item.status,
            transactionHash: item.transactionHash,
            occurredAt: item.occurredAt,
            checkpointID: item.checkpointID,
            sequenceNumber: item.sequenceNumber,
            chainStatus: item.chainStatus,
          })),
        receiptInbox: (receiptInboxByRequest.get(request.ID) ?? []).map(item => ({
          status: item.status,
          sourceIssuer: item.sourceIssuer,
          receivedAt: item.receivedAt,
          expiresAt: item.expiresAt,
          executionID: item.executionID,
          consumedAt: item.consumedAt,
          consumedBy: item.consumedBy,
          failureReason: item.failureReason,
        })),
        receiptConsumptions: (receiptConsumptionsByRequest.get(request.ID) ?? []).map(item => ({
          ID: item.ID,
          transactionHash: item.transactionHash,
          consumedAt: item.consumedAt,
          receiptExpiresAt: item.receiptExpiresAt,
          consumptionStatus: item.consumptionStatus,
          consumedBy: item.createdBy || '',
        })),
      }
      record.latestActivityAt = new Date(latestActivityAt(record)).toISOString()
      return record
    })
    .sort((left, right) => time(right.latestActivityAt) - time(left.latestActivityAt))

  return {
    generatedAt: generatedAtDate.toISOString(),
    windowStart: new Date(windowStart).toISOString(),
    retentionDays: 30,
    records,
    reminders: reminders.map(reminder => ({
      ID: reminder.ID,
      requestID: reminder.request_ID,
      workflow: reminder.workflow,
      reminderNumber: reminder.reminderNumber,
      receivedAt: reminder.receivedAt,
      expiresAt: reminder.expiresAt,
      recipient: reminder.recipient || '',
      title: reminder.title,
      message: reminder.message,
      emailStatus: reminder.emailStatus,
      emailError: reminder.emailError || '',
    })),
  }
}
