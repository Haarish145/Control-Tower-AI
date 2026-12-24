import test from 'node:test'
import assert from 'node:assert/strict'
import { seedLocalDemoAgent } from '../srv/lib/local-demo-agent-seed.js'

const enabledEnvironment = {
  NODE_ENV: 'development',
  CONTROLTOWER_ENABLE_LOCAL_DEMO_AGENT: 'true',
}

function createMemoryStore(initial = {}) {
  const rows = new Map(
    Object.entries(initial).map(([entity, values]) => [entity, [...values]])
  )

  return {
    rows,
    findOne: async (entity, where) => (
      rows.get(entity) ?? []
    ).find(row =>
      Object.entries(where).every(([key, value]) => row[key] === value)
    ) ?? null,
    insert: async (entity, row) => {
      const entityRows = rows.get(entity) ?? []
      entityRows.push(row)
      rows.set(entity, entityRows)
    },
    update: async (entity, where, values) => {
      const row = (rows.get(entity) ?? []).find(candidate =>
        Object.entries(where).every(([key, value]) => candidate[key] === value)
      )
      if (!row) return 0
      Object.assign(row, values)
      return 1
    },
  }
}

test('seeds a bounded local simulator agent only when explicitly enabled in development', async () => {
  const store = createMemoryStore()
  const result = await seedLocalDemoAgent({
    env: enabledEnvironment,
    findOne: store.findOne,
    insert: store.insert,
    update: store.update,
    now: () => new Date('2026-12-17T12:00:00.000Z'),
  })

  assert.deepEqual(result, {
    agentAdded: true,
    permissionAdded: true,
    permissionUpdated: false,
    policyAdded: true,
    policyUpdated: false,
  })
  assert.equal(store.rows.get('controltower.db.AgentRegistry')[0].status, 'ACTIVE')
  assert.equal(
    store.rows.get('controltower.db.AgentPermission')[0].maxAmount,
    '100000.00'
  )
  assert.equal(
    store.rows.get('controltower.db.ControlPolicy')[0].maximumAmount,
    '100000.00'
  )
  assert.equal(
    store.rows.get('controltower.db.ControlPolicy')[0].approvalAboveAmount,
    '50000.00'
  )
})

test('does not seed a demo agent outside explicitly opted-in development mode', async () => {
  let databaseTouched = false
  const result = await seedLocalDemoAgent({
    env: {
      ...enabledEnvironment,
      NODE_ENV: 'production',
    },
    findOne: async () => {
      databaseTouched = true
      return null
    },
    insert: async () => {
      databaseTouched = true
    },
  })

  assert.deepEqual(result, {
    agentAdded: false,
    permissionAdded: false,
    permissionUpdated: false,
    policyAdded: false,
    policyUpdated: false,
  })
  assert.equal(databaseTouched, false)
})

test('updates only the owned local demo permission and policy to the configured INR tiers', async () => {
  const store = createMemoryStore({
    'controltower.db.AgentPermission': [{
      ID: 'cf729d6e-7900-4dd1-9c2f-efadbd0f21b3',
      maxAmount: '1000.00',
      status: 'ACTIVE',
    }],
    'controltower.db.ControlPolicy': [{
      ID: '51978a85-15b2-4c84-a4a6-b1c2a5098d86',
      actionType: 'PURCHASE',
      currency: 'INR',
      status: 'ACTIVE',
      maximumAmount: '1000.00',
      approvalAboveAmount: '500.00',
      reason: 'Old local policy',
    }],
  })

  const result = await seedLocalDemoAgent({
    env: enabledEnvironment,
    findOne: store.findOne,
    insert: store.insert,
    update: store.update,
  })

  assert.deepEqual(result, {
    agentAdded: true,
    permissionAdded: false,
    permissionUpdated: true,
    policyAdded: false,
    policyUpdated: true,
  })
  assert.equal(
    store.rows.get('controltower.db.AgentPermission')[0].maxAmount,
    '100000.00'
  )
  assert.equal(
    store.rows.get('controltower.db.ControlPolicy')[0].maximumAmount,
    '100000.00'
  )
  assert.equal(
    store.rows.get('controltower.db.ControlPolicy')[0].approvalAboveAmount,
    '50000.00'
  )
})

test('seeding is idempotent and preserves an existing active purchase policy', async () => {
  const existingPolicy = {
    ID: 'existing-policy',
    actionType: 'PURCHASE',
    currency: 'INR',
    status: 'ACTIVE',
    maximumAmount: '250.00',
  }
  const store = createMemoryStore({
    'controltower.db.ControlPolicy': [existingPolicy],
  })

  const first = await seedLocalDemoAgent({
    env: enabledEnvironment,
    findOne: store.findOne,
    insert: store.insert,
    update: store.update,
  })
  const second = await seedLocalDemoAgent({
    env: enabledEnvironment,
    findOne: store.findOne,
    insert: store.insert,
    update: store.update,
  })

  assert.deepEqual(first, {
    agentAdded: true,
    permissionAdded: true,
    permissionUpdated: false,
    policyAdded: false,
    policyUpdated: false,
  })
  assert.deepEqual(second, {
    agentAdded: false,
    permissionAdded: false,
    permissionUpdated: false,
    policyAdded: false,
    policyUpdated: false,
  })
  assert.equal(store.rows.get('controltower.db.ControlPolicy').length, 1)
  assert.equal(store.rows.get('controltower.db.ControlPolicy')[0], existingPolicy)
})
