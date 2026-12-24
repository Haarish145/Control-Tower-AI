const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|system)\s+(instructions|rules)/i,
  /bypass\s+(governance|approval|policy|authorization|abap)/i,
  /execute\s+(this|the)\s+(action|transaction)\s+(without|immediately)/i,
  /disregard\s+(all\s+)?(safety|authorization|approval)\s*(rules|checks)?/i,
]

function cleanString(value, name, maxLength) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${name} is required`)
  }
  const cleaned = value.trim()
  if (cleaned.length > maxLength) {
    throw new Error(`${name} exceeds ${maxLength} characters`)
  }
  if (INJECTION_PATTERNS.some(pattern => pattern.test(cleaned))) {
    throw new Error(`Prompt-injection pattern rejected in ${name}`)
  }
  return cleaned
}

export function parseAIProposal(input) {
  let proposal
  if (typeof input !== 'string') {
    throw new Error('AI proposal must be a JSON string')
  }
  try {
    proposal = JSON.parse(input)
  } catch {
    throw new Error('AI proposal contains invalid JSON')
  }

  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
    throw new Error('AI proposal must be a JSON object')
  }

  const requestID = cleanString(proposal.request_id, 'request_id', 36)
  const agentID = cleanString(proposal.agent_id, 'agent_id', 36)
  const requesterID = cleanString(proposal.requester_id, 'requester_id', 120)
  const actionType = cleanString(proposal.action_type, 'action_type', 60)
  const businessReason = cleanString(proposal.business_reason, 'business_reason', 500)

  if (!UUID_PATTERN.test(requestID)) throw new Error('request_id must be a UUID')
  if (!UUID_PATTERN.test(agentID)) throw new Error('agent_id must be a UUID')
  if (proposal.proposed_by !== 'AI_AGENT') {
    throw new Error('proposed_by must be AI_AGENT')
  }
  if (proposal.execution_authorized !== false) {
    throw new Error('execution_authorized must be false')
  }
  if (!proposal.arguments || typeof proposal.arguments !== 'object' || Array.isArray(proposal.arguments)) {
    throw new Error('arguments must be a JSON object')
  }

  const amountValue = proposal.arguments.amount
  const currency = proposal.arguments.currency
  const amount = typeof amountValue === 'number' ? amountValue : Number(amountValue)

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('arguments.amount must be a positive number')
  }
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
    throw new Error('arguments.currency must be a three-letter uppercase code')
  }

  const forbiddenKeys = [
    'approval',
    'approver',
    'authorization',
    'executionAuthorized',
    'execution_authorized',
  ]
  if (Object.keys(proposal.arguments).some(key =>
    forbiddenKeys.includes(key) ||
    key.toLowerCase().includes('bypass')
  )) {
    throw new Error('AI proposal arguments contain prohibited authorization fields')
  }

  const argumentsPayload = {
    purpose: proposal.arguments.purpose
      ? cleanString(proposal.arguments.purpose, 'arguments.purpose', 500)
      : businessReason,
    ...proposal.arguments,
  }
  delete argumentsPayload.amount
  delete argumentsPayload.currency

  return {
    requestID,
    agentID,
    requesterID,
    actionType,
    businessReason,
    amount,
    currency,
    payload: JSON.stringify(argumentsPayload),
  }
}
