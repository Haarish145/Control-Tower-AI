const AGENT_ID = 'e596c51b-7d79-4777-a998-4b54440980b5'
const PERMISSION_ID = '3ab91b88-bef5-4516-bac3-e16f62f9cb20'
const POLICY_ID = 'c91e8375-b2e1-4f66-97fc-82e00e86bcc5'

const AGENT_ENTITY = 'controltower.db.AgentRegistry'
const PERMISSION_ENTITY = 'controltower.db.AgentPermission'
const POLICY_ENTITY = 'controltower.db.ControlPolicy'

const DEMO_AGENT = {
  ID: AGENT_ID,
  agentName: 'ControlTower Demo Simulator',
  agentType: 'SIMULATOR',
  owner: 'CONTROLTOWER DEMO',
  status: 'ACTIVE',
  riskLevel: 'LOW',
}

const DEMO_PERMISSION = {
  ID: PERMISSION_ID,
  agent_ID: AGENT_ID,
  actionType: 'PURCHASE',
  maxAmount: '100000.00',
  currency: 'INR',
  scope: 'SIMULATOR_ONLY',
  validTo: '2099-12-31',
  status: 'ACTIVE',
}

const DEMO_POLICY = {
  ID: POLICY_ID,
  actionType: 'PURCHASE',
  policyVersion: 'DEMO-V1',
  status: 'ACTIVE',
  effectiveTo: '2099-12-31',
  currency: 'INR',
  minimumAmount: '0.01',
  maximumAmount: '100000.00',
  approvalAboveAmount: '50000.00',
  blocked: false,
  reason: 'Demo simulator only. INR purchases up to INR 50000 are allowed; amounts above INR 50000 through INR 100000 require approval; larger amounts are denied.',
}

export class DemoAgentProvisioningError extends Error {
  constructor(message) {
    super(message)
    this.name = 'DemoAgentProvisioningError'
  }
}

export async function provisionDemoAgent({
  findOne,
  findMany,
  insert,
  now = () => new Date(),
  actor = 'CONTROLTOWER_ADMIN',
} = {}) {
  if (
    typeof findOne !== 'function' ||
    typeof findMany !== 'function' ||
    typeof insert !== 'function'
  ) {
    throw new TypeError('Demo agent provisioning requires database find and insert functions.')
  }

  const timestamp = now().toISOString()
  const today = timestamp.slice(0, 10)
  const managed = values => ({
    ...values,
    createdAt: timestamp,
    createdBy: actor,
    modifiedAt: timestamp,
    modifiedBy: actor,
  })

  const existingAgent = await findOne(AGENT_ENTITY, { ID: AGENT_ID })
  if (existingAgent && existingAgent.agentName !== DEMO_AGENT.agentName) {
    throw new DemoAgentProvisioningError('The reserved demo agent ID is already in use by another agent.')
  }
  if (existingAgent && existingAgent.status !== 'ACTIVE') {
    throw new DemoAgentProvisioningError('The demo agent already exists but is not active; review its status before using it.')
  }
  const existingPermission = await findOne(PERMISSION_ENTITY, { ID: PERMISSION_ID })
  if (existingPermission && existingPermission.agent_ID !== AGENT_ID) {
    throw new DemoAgentProvisioningError('The reserved demo permission ID is already in use.')
  }
  if (existingPermission && existingPermission.status !== 'ACTIVE') {
    throw new DemoAgentProvisioningError('The demo permission already exists but is not active; review it before using the agent.')
  }

  const matchingPolicies = await findMany(POLICY_ENTITY, {
    actionType: DEMO_POLICY.actionType,
    currency: DEMO_POLICY.currency,
    status: 'ACTIVE',
  })
  const latestPolicy = matchingPolicies
    .slice()
    .sort((left, right) =>
      String(right.effectiveFrom || '').localeCompare(String(left.effectiveFrom || ''))
    )[0]
  let policy = latestPolicy
  let policyCreated = false

  if (latestPolicy && String(latestPolicy.effectiveFrom || '').slice(0, 10) > today) {
    throw new DemoAgentProvisioningError('A future active INR purchase policy takes precedence; review it before enabling the demo agent.')
  }

  let newPolicy = null
  if (!latestPolicy || (
    latestPolicy.effectiveTo &&
    String(latestPolicy.effectiveTo).slice(0, 10) < today
  )) {
    const existingDemoPolicy = await findOne(POLICY_ENTITY, { ID: POLICY_ID })
    if (existingDemoPolicy) {
      throw new DemoAgentProvisioningError('The reserved demo policy ID is already in use by an expired policy.')
    }

    newPolicy = {
      ...DEMO_POLICY,
      effectiveFrom: today,
    }
    policy = newPolicy
    policyCreated = true
  }

  if (!existingAgent) {
    await insert(AGENT_ENTITY, managed(DEMO_AGENT))
  }
  if (!existingPermission) {
    await insert(PERMISSION_ENTITY, managed({
      ...DEMO_PERMISSION,
      validFrom: today,
    }))
  }
  if (newPolicy) {
    await insert(POLICY_ENTITY, managed(newPolicy))
  }

  return {
    agentID: AGENT_ID,
    agentName: DEMO_AGENT.agentName,
    status: 'ACTIVE',
    actionType: DEMO_PERMISSION.actionType,
    currency: DEMO_PERMISSION.currency,
    maximumAmount: String(policy.maximumAmount),
    approvalAboveAmount: String(policy.approvalAboveAmount),
    policyVersion: policy.policyVersion,
    alreadyProvisioned: Boolean(existingAgent && existingPermission && !policyCreated),
    policyCreated,
  }
}
