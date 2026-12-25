import { randomUUID } from 'node:crypto'

const SETUP_ENTITY = 'controltower.db.DemoAgentLimitSetup'
const AGENT_ENTITY = 'controltower.db.AgentRegistry'
const PERMISSION_ENTITY = 'controltower.db.AgentPermission'
const POLICY_ENTITY = 'controltower.db.ControlPolicy'
const ALLOWED_CURRENCIES = new Set(['INR', 'USD', 'AED'])
const MAX_AMOUNT_CENTS = 999999999999999n

export class DemoAgentLimitSetupError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'DemoAgentLimitSetupError'
    this.status = status
  }
}

function amountToCents(value, field, optional = false) {
  if (optional && (value === null || value === undefined || value === '')) {
    return null
  }

  const text = String(value ?? '').trim()
  const match = text.match(/^(\d+)(?:\.(\d{1,2}))?$/)
  if (!match) {
    throw new DemoAgentLimitSetupError(
      400,
      `${field} must be a non-negative amount with at most two decimal places.`
    )
  }

  const whole = BigInt(match[1])
  const fraction = BigInt((match[2] ?? '').padEnd(2, '0') || '0')
  const cents = whole * 100n + fraction
  if (cents > MAX_AMOUNT_CENTS) {
    throw new DemoAgentLimitSetupError(400, `${field} is too large.`)
  }
  return cents
}

function centsToAmount(cents) {
  const whole = cents / 100n
  const fraction = String(cents % 100n).padStart(2, '0')
  return `${whole}.${fraction}`
}

function rangesOverlap(first, second) {
  const firstBeforeSecond =
    first.to !== null && first.to < second.from
  const secondBeforeFirst =
    second.to !== null && second.to < first.from
  return !firstBeforeSecond && !secondBeforeFirst
}

function maximumAllowedCents(ranges) {
  return [
    amountToCents(ranges.allowTo, 'Allow through'),
    amountToCents(ranges.approvalTo, 'Approval through'),
  ].reduce((maximum, value) => value > maximum ? value : maximum, 0n)
}

function policyRangesMatch(policy, expectedRanges) {
  try {
    const policyRanges = normalizeDemoAgentLimitSetup(policy)
    return [
      'currency',
      'allowFrom',
      'allowTo',
      'approvalFrom',
      'approvalTo',
      'denyFrom',
      'denyTo',
    ].every(field => policyRanges[field] === expectedRanges[field])
  } catch (error) {
    if (error instanceof DemoAgentLimitSetupError) return false
    throw error
  }
}

function amountMatches(value, expectedCents) {
  try {
    return amountToCents(value, 'Stored permission maximum') === expectedCents
  } catch (error) {
    if (error instanceof DemoAgentLimitSetupError) return false
    throw error
  }
}

export function normalizeDemoAgentLimitSetup(data = {}) {
  const currency = typeof data.currency === 'string'
    ? data.currency.trim().toUpperCase()
    : ''
  if (!ALLOWED_CURRENCIES.has(currency)) {
    throw new DemoAgentLimitSetupError(400, 'Choose INR, USD, or AED.')
  }

  const ranges = {
    allow: {
      from: amountToCents(data.allowFrom, 'Allow from'),
      to: amountToCents(data.allowTo, 'Allow through'),
    },
    approval: {
      from: amountToCents(data.approvalFrom, 'Approval from'),
      to: amountToCents(data.approvalTo, 'Approval through'),
    },
    deny: {
      from: amountToCents(data.denyFrom, 'Deny from'),
      to: amountToCents(data.denyTo, 'Deny through', true),
    },
  }

  for (const [label, range] of Object.entries(ranges)) {
    if (range.to !== null && range.to < range.from) {
      throw new DemoAgentLimitSetupError(
        400,
        `${label} range must end at or above its start.`
      )
    }
  }

  const rangesByStart = Object.entries(ranges)
    .map(([label, range]) => ({ label, ...range }))
    .sort((left, right) => left.from < right.from ? -1 : left.from > right.from ? 1 : 0)
  for (let index = 1; index < rangesByStart.length; index += 1) {
    const previous = rangesByStart[index - 1]
    const current = rangesByStart[index]
    if (rangesOverlap(previous, current)) {
      throw new DemoAgentLimitSetupError(
        400,
        `${previous.label} and ${current.label} ranges overlap. Adjust the boundaries so no amount belongs to two decisions.`
      )
    }
  }

  return {
    currency,
    allowFrom: centsToAmount(ranges.allow.from),
    allowTo: centsToAmount(ranges.allow.to),
    approvalFrom: centsToAmount(ranges.approval.from),
    approvalTo: centsToAmount(ranges.approval.to),
    denyFrom: centsToAmount(ranges.deny.from),
    denyTo: ranges.deny.to === null ? null : centsToAmount(ranges.deny.to),
  }
}

function managed(values, timestamp, actor) {
  return {
    ...values,
    createdAt: timestamp,
    createdBy: actor,
    modifiedAt: timestamp,
    modifiedBy: actor,
  }
}

function setupResult(setup, agent = null, alreadyProvisioned = false) {
  return {
    setupID: setup.ID,
    currency: setup.currency,
    allowFrom: String(setup.allowFrom),
    allowTo: String(setup.allowTo),
    approvalFrom: String(setup.approvalFrom),
    approvalTo: String(setup.approvalTo),
    denyFrom: String(setup.denyFrom),
    denyTo: setup.denyTo == null ? null : String(setup.denyTo),
    status: setup.status,
    agentID: agent?.ID ?? setup.agent_ID ?? null,
    agentName: agent?.agentName ?? null,
    alreadyProvisioned,
  }
}

export async function createDemoAgentLimitSetup({
  data,
  insert,
  uuid = randomUUID,
  now = () => new Date(),
  actor = 'CONTROLTOWER_ADMIN',
} = {}) {
  if (typeof insert !== 'function') {
    throw new TypeError('Creating a demo limit setup requires a database insert function.')
  }

  const values = normalizeDemoAgentLimitSetup(data)
  const timestamp = now().toISOString()
  const setup = managed({
    ID: uuid(),
    ...values,
    status: 'DRAFT',
    agent_ID: null,
  }, timestamp, actor)
  await insert(SETUP_ENTITY, setup)
  return setupResult(setup)
}

export async function provisionDemoAgentLimitSetup({
  setupID,
  findOne,
  insert,
  update,
  uuid = randomUUID,
  now = () => new Date(),
  actor = 'CONTROLTOWER_ADMIN',
} = {}) {
  if (
    typeof findOne !== 'function' ||
    typeof insert !== 'function' ||
    typeof update !== 'function'
  ) {
    throw new TypeError('Provisioning a demo limit setup requires database find, insert and update functions.')
  }

  const setup = await findOne(SETUP_ENTITY, { ID: setupID })
  if (!setup) throw new DemoAgentLimitSetupError(404, 'Demo limit setup was not found.')
  const ranges = normalizeDemoAgentLimitSetup(setup)

  if (setup.status === 'PROVISIONED') {
    const agent = await findOne(AGENT_ENTITY, { ID: setup.agent_ID })
    if (
      !agent ||
      agent.status !== 'ACTIVE' ||
      agent.agentType !== 'SIMULATOR'
    ) {
      throw new DemoAgentLimitSetupError(
        409,
        'The setup is marked provisioned, but its simulator agent is missing or inactive. Review it before retrying.'
      )
    }
    const [permission, policy] = await Promise.all([
      findOne(PERMISSION_ENTITY, {
        agent_ID: agent.ID,
        actionType: 'PURCHASE',
        currency: setup.currency,
        status: 'ACTIVE',
      }),
      findOne(POLICY_ENTITY, {
        agent_ID: agent.ID,
        actionType: 'PURCHASE',
        currency: setup.currency,
        status: 'ACTIVE',
      }),
    ])
    const today = now().toISOString().slice(0, 10)
    const maximumCents = maximumAllowedCents(ranges)
    const permissionFrom = String(permission?.validFrom || '').slice(0, 10)
    const permissionTo = String(permission?.validTo || '').slice(0, 10)
    const policyFrom = String(policy?.effectiveFrom || '').slice(0, 10)
    const policyTo = String(policy?.effectiveTo || '').slice(0, 10)
    if (
      !permission ||
      permission.scope !== 'SIMULATOR_ONLY' ||
      !amountMatches(permission.maxAmount, maximumCents) ||
      !permissionFrom ||
      !permissionTo ||
      today < permissionFrom ||
      today > permissionTo ||
      !policy ||
      !policyRangesMatch(policy, ranges) ||
      !amountMatches(policy.maximumAmount, maximumCents) ||
      String(policy.minimumAmount) !== '0.01' ||
      policy.approvalAboveAmount != null ||
      !policyFrom ||
      today < policyFrom ||
      (policyTo && today > policyTo)
    ) {
      throw new DemoAgentLimitSetupError(
        409,
        'The provisioned agent permission or policy no longer matches the saved setup. Review it before retrying.'
      )
    }
    return setupResult(setup, agent, true)
  }

  if (setup.status === 'PROVISIONING') {
    throw new DemoAgentLimitSetupError(
      409,
      'This demo setup is already being provisioned. Refresh its status before retrying.'
    )
  }
  if (setup.status !== 'DRAFT') {
    throw new DemoAgentLimitSetupError(409, 'Only draft demo limit setups can be provisioned.')
  }

  const timestamp = now().toISOString()
  const today = timestamp.slice(0, 10)
  const claimed = await update(SETUP_ENTITY, {
    ID: setupID,
    status: 'DRAFT',
  }, {
    status: 'PROVISIONING',
    modifiedAt: timestamp,
    modifiedBy: actor,
  })
  if (claimed !== 1) {
    throw new DemoAgentLimitSetupError(
      409,
      'This demo setup is already being provisioned. Refresh its status before retrying.'
    )
  }

  const agentID = uuid()
  const policyVersion = `DEMO-${setup.ID.slice(0, 8).toUpperCase()}-V1`
  const maxAmount = maximumAllowedCents(ranges)
  const managedValues = values => managed(values, timestamp, actor)

  const agent = {
    ID: agentID,
    agentName: `ControlTower Demo Simulator - ${setup.currency} ${setup.ID.slice(0, 8)}`,
    agentType: 'SIMULATOR',
    owner: 'CONTROLTOWER DEMO',
    status: 'ACTIVE',
    riskLevel: 'LOW',
  }
  await insert(AGENT_ENTITY, managedValues(agent))
  await insert(PERMISSION_ENTITY, managedValues({
    ID: uuid(),
    agent_ID: agentID,
    actionType: 'PURCHASE',
    maxAmount: centsToAmount(maxAmount),
    currency: setup.currency,
    scope: 'SIMULATOR_ONLY',
    validFrom: today,
    validTo: '2099-12-31',
    status: 'ACTIVE',
  }))
  await insert(POLICY_ENTITY, managedValues({
    ID: uuid(),
    agent_ID: agentID,
    actionType: 'PURCHASE',
    policyVersion,
    status: 'ACTIVE',
    effectiveFrom: today,
    effectiveTo: '2099-12-31',
    currency: setup.currency,
    minimumAmount: '0.01',
    maximumAmount: centsToAmount(maxAmount),
    approvalAboveAmount: null,
    allowFrom: setup.allowFrom,
    allowTo: setup.allowTo,
    approvalFrom: setup.approvalFrom,
    approvalTo: setup.approvalTo,
    denyFrom: setup.denyFrom,
    denyTo: setup.denyTo,
    blocked: false,
    reason: `Demo simulator only. Amounts not matched by an explicit allow or approval range are denied. Policy ${policyVersion}.`,
  }))

  const updated = await update(SETUP_ENTITY, {
    ID: setupID,
    status: 'PROVISIONING',
  }, {
    status: 'PROVISIONED',
    agent_ID: agentID,
    modifiedAt: timestamp,
    modifiedBy: actor,
  })
  if (updated !== 1) {
    throw new Error('Demo limit setup could not be marked as provisioned.')
  }

  return setupResult({
    ...setup,
    status: 'PROVISIONED',
    agent_ID: agentID,
  }, agent)
}
