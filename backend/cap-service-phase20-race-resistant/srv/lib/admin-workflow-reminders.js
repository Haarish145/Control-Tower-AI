const DAY_MS = 24 * 60 * 60 * 1000

function timestamp(value) {
  const parsed = value ? new Date(value).getTime() : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

function makeCandidate({ workflow, sourceID, requestID, recipient, startedAt, now, status }) {
  const startedAtMs = timestamp(startedAt)
  if (startedAtMs === null) return null

  const reminderNumber = Math.floor((now - startedAtMs) / DAY_MS)
  if (reminderNumber < 1) return null

  const subject = workflow === 'APPROVAL'
    ? 'Approval Manager action'
    : workflow === 'EXECUTION_ISSUER'
      ? 'Execution Issuer action'
      : 'Receipt Consumer action'
  const extra = workflow === 'RECEIPT_CONSUMER' && status === 'EXPIRED'
    ? ' The receipt has expired and may need issuer follow-up.'
    : ''

  return {
    reminderKey: `${workflow}:${sourceID}:${reminderNumber}`,
    requestID,
    workflow,
    reminderNumber,
    recipient: recipient || '',
    title: `${subject} overdue`,
    message: `Request ${requestID} is still awaiting ${subject.toLowerCase()} after ${reminderNumber * 24} hours.${extra}`,
    startedAt: new Date(startedAtMs).toISOString(),
  }
}

function latestByRequest(entries, dateField) {
  const result = new Map()
  for (const entry of entries) {
    const current = result.get(entry.request_ID)
    if (!current || (timestamp(entry[dateField]) ?? 0) > (timestamp(current[dateField]) ?? 0)) {
      result.set(entry.request_ID, entry)
    }
  }
  return result
}

export function collectOverdueWorkflowReminders({
  requests = [],
  approvals = [],
  executionEvents = [],
  receiptInbox = [],
  consumptions = [],
  now = Date.now(),
}) {
  const latestApprovals = latestByRequest(approvals, 'requestedAt')
  const consumedJTIs = new Set(consumptions.map(item => item.jti).filter(Boolean))
  const latestInbox = latestByRequest(receiptInbox, 'receivedAt')
  const handedOffRequestIDs = new Set([
    ...receiptInbox.map(item => item.request_ID),
    ...executionEvents
      .filter(event => event.eventType === 'SIMULATOR_EXECUTED')
      .map(event => event.requestID),
  ])
  const candidates = []

  for (const approval of approvals) {
    if (approval.status !== 'PENDING') continue
    const candidate = makeCandidate({
      workflow: 'APPROVAL',
      sourceID: approval.ID,
      requestID: approval.request_ID,
      recipient: approval.assignedApprover,
      startedAt: approval.requestedAt,
      now,
    })
    if (candidate) candidates.push(candidate)
  }

  for (const request of requests) {
    if (
      !request.assignedExecutionIssuer ||
      !['ALLOW', 'APPROVAL_REQUIRED'].includes(request.controlDecision) ||
      handedOffRequestIDs.has(request.ID)
    ) {
      continue
    }

    const approval = latestApprovals.get(request.ID)
    if (request.controlDecision === 'APPROVAL_REQUIRED' && approval?.status !== 'APPROVED') {
      continue
    }

    const assignedAt = timestamp(
      request.executionIssuerAssignedAt || request.createdAt
    )
    const approvedAt = request.controlDecision === 'APPROVAL_REQUIRED'
      ? timestamp(approval?.decidedAt)
      : null
    const startTimes = [assignedAt, approvedAt].filter(value => value !== null)
    if (!startTimes.length) continue
    const candidate = makeCandidate({
      workflow: 'EXECUTION_ISSUER',
      sourceID: request.ID,
      requestID: request.ID,
      recipient: request.assignedExecutionIssuer,
      startedAt: new Date(Math.max(...startTimes)).toISOString(),
      now,
    })
    if (candidate) candidates.push(candidate)
  }

  for (const inboxEntry of latestInbox.values()) {
    if (
      !['PENDING', 'EXPIRED'].includes(inboxEntry.status) ||
      consumedJTIs.has(inboxEntry.jti)
    ) {
      continue
    }

    const expiresAt = timestamp(inboxEntry.expiresAt)
    const receiptStatus = expiresAt !== null && expiresAt <= now
      ? 'EXPIRED'
      : inboxEntry.status
    const candidate = makeCandidate({
      workflow: 'RECEIPT_CONSUMER',
      sourceID: inboxEntry.ID,
      requestID: inboxEntry.request_ID,
      recipient: 'ReceiptConsumer',
      startedAt: inboxEntry.receivedAt,
      now,
      status: receiptStatus,
    })
    if (candidate) candidates.push(candidate)
  }

  return candidates
}

export function getAdminEmailConfiguration(env = process.env) {
  const host = String(env.CONTROLTOWER_SMTP_HOST || '').trim()
  const port = Number(env.CONTROLTOWER_SMTP_PORT)
  const from = String(env.CONTROLTOWER_SMTP_FROM || '').trim()
  const recipients = String(env.CONTROLTOWER_ADMIN_EMAILS || '')
    .split(',')
    .map(address => address.trim())
    .filter(Boolean)
  const user = String(env.CONTROLTOWER_SMTP_USER || '').trim()
  const password = String(env.CONTROLTOWER_SMTP_PASSWORD || '')
  const secureValue = String(env.CONTROLTOWER_SMTP_SECURE || '').trim().toLowerCase()
  const secure = secureValue ? secureValue === 'true' : port === 465

  const invalidAddress = address => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)
  const errors = []
  if (!host) errors.push('SMTP host is not configured')
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('SMTP port is invalid')
  if (!from || invalidAddress(from)) errors.push('SMTP sender address is invalid')
  if (!recipients.length || recipients.some(invalidAddress)) errors.push('Administrator email recipients are invalid')
  if (Boolean(user) !== Boolean(password)) errors.push('SMTP username and password must be configured together')
  if (secureValue && !['true', 'false'].includes(secureValue)) errors.push('SMTP secure setting must be true or false')

  if (errors.length) return { configured: false, error: errors.join('; ') }

  return {
    configured: true,
    host,
    port,
    secure,
    from,
    recipients,
    ...(user ? { auth: { user, pass: password } } : {}),
  }
}
