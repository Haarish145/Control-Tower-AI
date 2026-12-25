import test from 'node:test'
import assert from 'node:assert/strict'
import cds from '@sap/cds'
import { provisionDemoAgent } from '../srv/lib/demo-agent-provisioning.js'

const timestamp = '2026-12-25T12:00:00.000Z'

function createStore() {
  const entities = new Map()
  const inserts = []
  const keyFor = (entity, id) => `${entity}:${id}`
  return {
    entities,
    inserts,
    findOne: async (entity, where) => {
      if (where.ID) return entities.get(keyFor(entity, where.ID)) ?? null
      return [...entities.entries()]
        .find(([key, value]) =>
          key.startsWith(`${entity}:`) &&
          Object.entries(where).every(([field, expected]) => value[field] === expected)
        )?.[1] ?? null
    },
    findMany: async (entity, where) => [...entities.entries()]
      .filter(([key, value]) =>
        key.startsWith(`${entity}:`) &&
        Object.entries(where).every(([field, expected]) => value[field] === expected)
      )
      .map(([, value]) => value),
    insert: async (entity, values) => {
      entities.set(keyFor(entity, values.ID), values)
      inserts.push({ entity, values })
    },
  }
}

function provision(store) {
  return provisionDemoAgent({
    ...store,
    now: () => new Date(timestamp),
    actor: 'admin@example.test',
  })
}

test('provisions an active simulator, bounded permission and approval policy', async () => {
  const store = createStore()

  const result = await provision(store)

  assert.equal(result.agentName, 'ControlTower Demo Simulator')
  assert.equal(result.status, 'ACTIVE')
  assert.equal(result.maximumAmount, '100000.00')
  assert.equal(result.approvalAboveAmount, '50000.00')
  assert.equal(result.policyCreated, true)
  assert.equal(store.inserts.length, 3)
  assert.equal(store.inserts[0].values.createdBy, 'admin@example.test')
})

test('is idempotent and preserves an existing active policy', async () => {
  const store = createStore()

  await provision(store)
  const firstInsertCount = store.inserts.length
  const result = await provision(store)

  assert.equal(result.alreadyProvisioned, true)
  assert.equal(result.policyCreated, false)
  assert.equal(store.inserts.length, firstInsertCount)
})

test('does not provision when a future active policy would override the demo policy', async () => {
  const store = createStore()
  store.entities.set('controltower.db.ControlPolicy:future', {
    ID: 'future',
    actionType: 'PURCHASE',
    currency: 'INR',
    status: 'ACTIVE',
    effectiveFrom: '2027-01-01',
    effectiveTo: '2099-12-31',
  })

  await assert.rejects(
    provision(store),
    /future active INR purchase policy takes precedence/
  )
})

test('preserves an existing applicable INR purchase policy', async () => {
  const store = createStore()
  store.entities.set('controltower.db.ControlPolicy:existing', {
    ID: 'existing',
    actionType: 'PURCHASE',
    currency: 'INR',
    status: 'ACTIVE',
    effectiveFrom: '2026-01-01',
    effectiveTo: '2027-01-01',
    policyVersion: 'ORG-V2',
    maximumAmount: '25000.00',
    approvalAboveAmount: '10000.00',
  })

  const result = await provision(store)

  assert.equal(result.policyVersion, 'ORG-V2')
  assert.equal(result.maximumAmount, '25000.00')
  assert.equal(result.policyCreated, false)
  assert.equal(store.inserts.length, 2)
})

test('refuses to report an inactive existing demo agent as provisioned', async () => {
  const store = createStore()
  store.entities.set('controltower.db.AgentRegistry:e596c51b-7d79-4777-a998-4b54440980b5', {
    ID: 'e596c51b-7d79-4777-a998-4b54440980b5',
    agentName: 'ControlTower Demo Simulator',
    status: 'SUSPENDED',
  })

  await assert.rejects(provision(store), /already exists but is not active/)
})

test('limits agent writes and demo provisioning to Administrators', async () => {
  const model = await cds.load(['db/schema.cds', 'srv/controltower-service.cds'])

  assert.deepEqual(JSON.parse(JSON.stringify(
    model.definitions['ControlTowerService.Agents']['@restrict']
  )), [
    { grant: 'READ', to: ['Administrator', 'Requester'] },
    { grant: ['CREATE', 'UPDATE', 'DELETE'], to: 'Administrator' },
  ])
  assert.equal(
    model.definitions['ControlTowerService.provisionDemoAgent']['@requires'],
    'Administrator'
  )
  assert.equal(
    model.definitions['ControlTowerService.DemoAgentSetups']['@requires'],
    'Administrator'
  )
  assert.equal(
    model.definitions['ControlTowerService.createDemoAgentLimitSetup']['@requires'],
    'Administrator'
  )
  assert.equal(
    model.definitions['ControlTowerService.provisionDemoAgentLimitSetup']['@requires'],
    'Administrator'
  )
})
