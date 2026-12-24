const LOCAL_DEMO_AGENT_ID = '8d318ee8-ff55-4cfa-9dd4-78cbcf8a4c10'
const LOCAL_DEMO_PERMISSION_ID = 'cf729d6e-7900-4dd1-9c2f-efadbd0f21b3'
const LOCAL_DEMO_POLICY_ID = '51978a85-15b2-4c84-a4a6-b1c2a5098d86'
const AGENT_ENTITY = 'controltower.db.AgentRegistry'
const PERMISSION_ENTITY = 'controltower.db.AgentPermission'
const POLICY_ENTITY = 'controltower.db.ControlPolicy'

export async function seedLocalDemoAgent({
  env = process.env,
  findOne,
  insert,
  update,
  now = () => new Date(),
} = {}) {
  const result = {
    agentAdded: false,
    permissionAdded: false,
    permissionUpdated: false,
    policyAdded: false,
    policyUpdated: false,
  }

  if (
    env.NODE_ENV !== 'development' ||
    env.CONTROLTOWER_ENABLE_LOCAL_DEMO_AGENT !== 'true'
  ) {
    return result
  }

  if (
    typeof findOne !== 'function' ||
    typeof insert !== 'function' ||
    typeof update !== 'function'
  ) {
    throw new TypeError('Local demo seeding requires database find, insert and update functions.')
  }

  const timestamp = now().toISOString()
  const managed = values => ({
    ...values,
    createdAt: timestamp,
    createdBy: 'CONTROLTOWER_LOCAL_DEMO',
    modifiedAt: timestamp,
    modifiedBy: 'CONTROLTOWER_LOCAL_DEMO',
  })

  const existingAgent = await findOne(AGENT_ENTITY, { ID: LOCAL_DEMO_AGENT_ID })
  if (!existingAgent) {
    await insert(AGENT_ENTITY, managed({
      ID: LOCAL_DEMO_AGENT_ID,
      agentName: 'Local Development Simulator',
      agentType: 'LOCAL_SIMULATOR',
      owner: 'LOCAL_DEVELOPMENT',
      status: 'ACTIVE',
      riskLevel: 'LOW',
    }))
    result.agentAdded = true
  }

  const existingPermission = await findOne(
    PERMISSION_ENTITY,
    { ID: LOCAL_DEMO_PERMISSION_ID }
  )
  const permissionValues = {
    maxAmount: '100000.00',
  }
  const sameDecimal = (actual, expected) =>
    Number.isFinite(Number(actual)) &&
    Number.isFinite(Number(expected)) &&
    Number(actual) === Number(expected)
  if (!existingPermission) {
    await insert(PERMISSION_ENTITY, managed({
      ID: LOCAL_DEMO_PERMISSION_ID,
      agent_ID: LOCAL_DEMO_AGENT_ID,
      actionType: 'PURCHASE',
      ...permissionValues,
      currency: 'INR',
      scope: 'LOCAL_SIMULATOR_ONLY',
      validFrom: '2000-01-01',
      validTo: '2099-12-31',
      status: 'ACTIVE',
    }))
    result.permissionAdded = true
  } else if (!sameDecimal(existingPermission.maxAmount, permissionValues.maxAmount)) {
    const updated = await update(PERMISSION_ENTITY, {
      ID: LOCAL_DEMO_PERMISSION_ID,
    }, {
      ...permissionValues,
      modifiedAt: timestamp,
      modifiedBy: 'CONTROLTOWER_LOCAL_DEMO',
    })
    if (updated !== 1) {
      throw new Error('Local demo permission could not be updated.')
    }
    result.permissionUpdated = true
  }

  const existingDemoPolicy = await findOne(POLICY_ENTITY, { ID: LOCAL_DEMO_POLICY_ID })
  const existingPurchasePolicy = await findOne(POLICY_ENTITY, {
    actionType: 'PURCHASE',
    currency: 'INR',
    status: 'ACTIVE',
  })
  const policyValues = {
    maximumAmount: '100000.00',
    approvalAboveAmount: '50000.00',
    reason: 'Local simulator only. INR purchases up to INR 50000 are allowed; amounts above INR 50000 through INR 100000 require approval; amounts above INR 100000 are denied.',
  }
  if (existingDemoPolicy) {
    const changed = Object.entries(policyValues)
      .some(([field, value]) => (
        ['maximumAmount', 'approvalAboveAmount'].includes(field)
          ? !sameDecimal(existingDemoPolicy[field], value)
          : existingDemoPolicy[field] !== value
      ))
    if (changed) {
      const updated = await update(POLICY_ENTITY, {
        ID: LOCAL_DEMO_POLICY_ID,
      }, {
        ...policyValues,
        modifiedAt: timestamp,
        modifiedBy: 'CONTROLTOWER_LOCAL_DEMO',
      })
      if (updated !== 1) {
        throw new Error('Local demo policy could not be updated.')
      }
      result.policyUpdated = true
    }
  } else if (!existingPurchasePolicy) {
    await insert(POLICY_ENTITY, managed({
      ID: LOCAL_DEMO_POLICY_ID,
      actionType: 'PURCHASE',
      policyVersion: 'LOCAL-DEMO-V1',
      status: 'ACTIVE',
      effectiveFrom: '2000-01-01',
      effectiveTo: '2099-12-31',
      currency: 'INR',
      minimumAmount: '0.01',
      ...policyValues,
      blocked: false,
    }))
    result.policyAdded = true
  }

  return result
}
